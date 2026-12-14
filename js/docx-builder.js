/*
 * SMC Event Report – DOCX builder
 * Builds a Word document on top of the official template (letterhead, watermark
 * and footer are preserved) using plain WordprocessingML + JSZip.
 * Everything runs in the browser; nothing is uploaded or stored.
 */
(function () {
  'use strict';

  // ---------- units ----------
  const EMU_PER_INCH = 914400;
  const TWIP_PER_INCH = 1440;
  // Usable page area of the template (A4, margins 1304 twips L/R, 1694 top, 1134 bottom)
  const PAGE_W_IN = (11901 - 1304 * 2) / TWIP_PER_INCH; // ≈ 6.45in
  const PAGE_H_IN = (16817 - 1694 - 1134) / TWIP_PER_INCH; // ≈ 9.71in

  const BULLET_NUM_ID = 901;

  // ---------- XML helpers ----------
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      // strip characters illegal in XML 1.0
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  }

  // Font, size, spacing and alignment come from the Word styles added in addStyles(), so that text
  // typed or pasted later in Word matches automatically. Runs only carry bold / italic / underline.
  function rPr(o) {
    o = o || {};
    const x = (o.b ? '<w:b/><w:bCs/>' : '') + (o.i ? '<w:i/><w:iCs/>' : '') + (o.u ? '<w:u w:val="single"/>' : '');
    return x ? '<w:rPr>' + x + '</w:rPr>' : '';
  }

  function run(text, o) {
    return '<w:r>' + rPr(o) + '<w:t xml:space="preserve">' + esc(text) + '</w:t></w:r>';
  }

  /**
   * Very small inline-markup parser: **bold**, *italic*, ***bold italic***.
   * Returns runs XML. `base` formatting is merged in.
   */
  function richRuns(text, base) {
    base = base || {};
    const out = [];
    const re = /(\*\*\*[^*]+\*\*\*|\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g;
    let last = 0, m;
    text = String(text || '');
    while ((m = re.exec(text))) {
      if (m.index > last) out.push(run(text.slice(last, m.index), base));
      const tok = m[0];
      if (tok.startsWith('***')) out.push(run(tok.slice(3, -3), Object.assign({}, base, { b: true, i: true })));
      else if (tok.startsWith('**')) out.push(run(tok.slice(2, -2), Object.assign({}, base, { b: true })));
      else out.push(run(tok.slice(1, -1), Object.assign({}, base, { i: true })));
      last = m.index + tok.length;
    }
    if (last < text.length) out.push(run(text.slice(last), base));
    return out.join('');
  }

  /**
   * Paragraph properties: a style (default Normal) plus only the settings that differ from it.
   * o: { style, keepNext (true/false), numId, before, after, line, jc }
   */
  function pPr(o) {
    o = o || {};
    let x = '';
    if (o.style) x += '<w:pStyle w:val="' + o.style + '"/>';
    if (o.keepNext === true) x += '<w:keepNext/>';
    if (o.keepNext === false) x += '<w:keepNext w:val="0"/>';
    if (o.numId) x += '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="' + o.numId + '"/></w:numPr>';
    if (o.before != null || o.after != null || o.line != null) {
      x += '<w:spacing' + (o.before != null ? ' w:before="' + o.before + '"' : '') + (o.after != null ? ' w:after="' + o.after + '"' : '') +
        (o.line != null ? ' w:line="' + o.line + '" w:lineRule="auto"' : '') + '/>';
    }
    if (o.jc) x += '<w:jc w:val="' + o.jc + '"/>';
    return x ? '<w:pPr>' + x + '</w:pPr>' : '';
  }

  function para(runsXml, o) {
    return '<w:p>' + pPr(o) + (runsXml || '') + '</w:p>';
  }

  // Section heading: "Report Heading" (bold, centred, capitals, keep with next, shown in the Navigation Pane).
  // A section that starts on a new page uses "Report Heading – New Page" instead. The new-page setting lives
  // in the style (not hidden in the paragraph), so pressing Enter after a heading gives a normal paragraph,
  // and choosing "Report Heading" in Word's Styles removes the page break. A separate page-break paragraph
  // is not used because Word moves it to the next page when the page before is full, leaving a blank page.
  function heading(text, o) {
    o = o || {};
    return para(run(String(text)), { style: o.pageBreakBefore ? 'SMCHeadingNewPage' : 'SMCHeading' });
  }

  function emptyPara(after) {
    return '<w:p><w:pPr><w:spacing w:before="0" w:after="' + (after || 0) + '" w:line="240" w:lineRule="auto"/></w:pPr></w:p>';
  }

  // ---------- Word styles ----------
  const TNR = '<w:rFonts w:ascii="Times New Roman" w:eastAsia="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>';
  function styleXml(id, name, pPrXml, rPrXml, extra) {
    return '<w:style w:type="paragraph" w:customStyle="1" w:styleId="' + id + '"><w:name w:val="' + name + '"/>' +
      (extra != null ? extra : '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/>') + '<w:qFormat/>' +
      (pPrXml ? '<w:pPr>' + pPrXml + '</w:pPr>' : '') + (rPrXml ? '<w:rPr>' + rPrXml + '</w:rPr>' : '') + '</w:style>';
  }
  /**
   * Normal = the report's body text (Times New Roman 12 pt, 1.5 lines, justified, 12 pt after).
   * The letterhead's paragraphs get their own "SMC Letterhead" style, a copy of the template's
   * old Normal, so the header, footer and watermark look exactly as before.
   */
  function addStyles(styles) {
    const NORMAL = '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/>' +
      '<w:pPr><w:spacing w:before="0" w:after="240" w:line="360" w:lineRule="auto"/><w:jc w:val="both"/></w:pPr>' +
      '<w:rPr>' + TNR + '<w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="en-GB"/></w:rPr></w:style>';
    styles = styles.replace(/<w:style w:type="paragraph" w:default="1" w:styleId="Normal">[\s\S]*?<\/w:style>/, NORMAL);
    // the template's Header / Footer styles follow the letterhead style, not the new Normal
    styles = styles.replace(/(<w:style [^>]*w:styleId="(?:Header|Footer)"[^>]*>[\s\S]*?)<w:basedOn w:val="Normal"\/>/g, '$1<w:basedOn w:val="SMCLetterhead"/>');
    const add =
      styleXml('SMCLetterhead', 'SMC Letterhead', '', '', '') +   // no base style: same as the template's old Normal
      styleXml('SMCTitle', 'Report Title', '<w:keepNext/><w:jc w:val="center"/>', '<w:b/><w:bCs/><w:caps/>') +
      styleXml('SMCHeading', 'Report Heading', '<w:keepNext/><w:keepLines/><w:spacing w:before="0" w:after="240"/><w:jc w:val="center"/><w:outlineLvl w:val="0"/>', '<w:b/><w:bCs/><w:caps/>') +
      styleXml('SMCHeadingNewPage', 'Report Heading \u2013 New Page', '<w:pageBreakBefore/>', '', '<w:basedOn w:val="SMCHeading"/><w:next w:val="Normal"/>') +
      styleXml('SMCPicture', 'Report Picture', '<w:keepNext/><w:spacing w:after="240" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/>', '',
        '<w:basedOn w:val="Normal"/><w:next w:val="SMCCaption"/>') +
      styleXml('SMCPictureNewPage', 'Report Picture \u2013 New Page', '<w:pageBreakBefore/>', '', '<w:basedOn w:val="SMCPicture"/><w:next w:val="SMCCaption"/>') +
      styleXml('SMCCaption', 'Report Caption', '<w:spacing w:after="240" w:line="276" w:lineRule="auto"/><w:jc w:val="center"/>', '') +
      // bullets sit close together (contextual spacing) with 12 pt after the last one
      styleXml('SMCBullet', 'Report Bullet', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="' + BULLET_NUM_ID + '"/></w:numPr><w:spacing w:after="240"/><w:contextualSpacing/>', '',
        '<w:basedOn w:val="Normal"/>') +
      styleXml('SMCTableText', 'Report Table Text', '<w:spacing w:after="0" w:line="276" w:lineRule="auto"/><w:jc w:val="left"/>', '') +
      styleXml('SMCSignature', 'Report Signature', '<w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="left"/>', '');
    return styles.replace('</w:styles>', add + '</w:styles>');
  }

  /** Give every letterhead paragraph (header / footer, including text boxes) the "SMC Letterhead" style. */
  function pinLetterhead(xml) {
    return xml.replace(/<w:p(\s[^>]*)?>(?!<w:pPr>)/g, function (m) { return m + '<w:pPr><w:pStyle w:val="SMCLetterhead"/></w:pPr>'; })
      .replace(/(<w:p(?:\s[^>]*)?>)<w:pPr>(?!<w:pStyle)/g, '$1<w:pPr><w:pStyle w:val="SMCLetterhead"/>');
  }

  // ---------- images ----------
  let docPrId = 1000;

  function drawing(rid, wIn, hIn, name) {
    const cx = Math.round(wIn * EMU_PER_INCH), cy = Math.round(hIn * EMU_PER_INCH);
    const id = ++docPrId;
    return '<w:r><w:rPr><w:noProof/></w:rPr><w:drawing>' +
      '<wp:inline distT="0" distB="0" distL="0" distR="0">' +
      '<wp:extent cx="' + cx + '" cy="' + cy + '"/>' +
      '<wp:effectExtent l="0" t="0" r="0" b="0"/>' +
      '<wp:docPr id="' + id + '" name="' + esc(name || ('Picture ' + id)) + '"/>' +
      '<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
      '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
      '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      '<pic:nvPicPr><pic:cNvPr id="' + id + '" name="' + esc(name || ('Picture ' + id)) + '"/><pic:cNvPicPr><a:picLocks noChangeAspect="1" noChangeArrowheads="1"/></pic:cNvPicPr></pic:nvPicPr>' +
      '<pic:blipFill><a:blip r:embed="' + rid + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
      '<pic:spPr bwMode="auto"><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
      '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
  }

  /** Fit (w,h) pixels into a box (inches) keeping aspect ratio. */
  function fit(img, maxW, maxH) {
    const r = Math.min(maxW / img.width, maxH / img.height);
    return { w: img.width * r, h: img.height * r };
  }

  // ---------- main builder ----------
  /**
   * data: {
   *   academicYear, eventName, organisedBy (string, multi-line), date, participants,
   *   invites: [img], inviteCaption,
   *   course: {title, code, outcomes}, objectivesIntro, objectives: [str], objectivesStyle: 'bullets'|'paragraph',
   *   descIntro: str (paragraphs separated by blank lines), sessions: [{label,title,speaker,text}], descClosing,
   *   outcomesIntro, outcomes: [str], outcomesStyle: 'bullets'|'paragraph',
   *   geoPhotos: [{img, caption}], photos: [{img, caption}],
   *   participantPages: [img], participantNote,
   *   certificates: [img],
   *   feedbackPages: [img], feedbackText,
   *   signatories: [{img, name, designation, institution}], signatureLabel
   * }
   * img = { bytes: Uint8Array, ext: 'png'|'jpeg', width, height }
   */
  async function buildDocx(data) {
    if (!window.JSZip) throw new Error('JSZip library failed to load.');
    const zip = await JSZip.loadAsync(window.SMC_TEMPLATE_B64, { base64: true });

    const relsPath = 'word/_rels/document.xml.rels';
    let rels = await zip.file(relsPath).async('string');
    let ct = await zip.file('[Content_Types].xml').async('string');
    let numbering = await zip.file('word/numbering.xml').async('string');
    let docXml = await zip.file('word/document.xml').async('string');
    zip.file('word/styles.xml', addStyles(await zip.file('word/styles.xml').async('string')));
    for (const name of Object.keys(zip.files)) {
      if (/^word\/(header|footer)\d*\.xml$/.test(name)) zip.file(name, pinLetterhead(await zip.file(name).async('string')));
    }

    // --- ensure jpeg content type ---
    if (!/Extension="jpeg"/i.test(ct)) ct = ct.replace('<Default ', '<Default Extension="jpeg" ContentType="image/jpeg"/><Default ');
    if (!/Extension="png"/i.test(ct)) ct = ct.replace('<Default ', '<Default Extension="png" ContentType="image/png"/><Default ');

    // --- add a clean bullet list definition ---
    const absId = 901;
    const abstractNum =
      '<w:abstractNum w:abstractNumId="' + absId + '"><w:multiLevelType w:val="hybridMultilevel"/>' +
      '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val=""/><w:lvlJc w:val="left"/>' +
      '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol" w:hint="default"/></w:rPr></w:lvl>' +
      '</w:abstractNum>';
    // abstractNum elements must precede num elements
    numbering = numbering.replace(/(<w:num )/, abstractNum + '$1');
    // new <w:num> goes right after the last existing <w:num> (before numIdMacAtCleanup, if any)
    const numXml = '<w:num w:numId="' + BULLET_NUM_ID + '"><w:abstractNumId w:val="' + absId + '"/></w:num>';
    const lastNum = numbering.lastIndexOf('</w:num>');
    if (lastNum >= 0) numbering = numbering.slice(0, lastNum + 8) + numXml + numbering.slice(lastNum + 8);
    else numbering = numbering.replace('</w:numbering>', numXml + '</w:numbering>');

    // --- image registration ---
    let imgCounter = 0;
    function addImage(img) {
      imgCounter++;
      const rid = 'rIdEvt' + imgCounter;
      const fname = 'evt_img' + imgCounter + '.' + img.ext;
      zip.file('word/media/' + fname, img.bytes);
      rels = rels.replace('</Relationships>',
        '<Relationship Id="' + rid + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/' + fname + '"/></Relationships>');
      return rid;
    }

    const B = []; // body parts

    // ===== Title =====
    B.push(para(run('Event Report'), { style: 'SMCTitle' }));

    // ===== Details table =====
    const rows = [
      ['Academic Year', data.academicYear],
      ['Name of the Event', data.eventName],
      ['Organised By', data.organisedBy],
      ['Date', data.date],
      ['Number of Participants', data.participants]
    ];
    if (data.extraDetails) data.extraDetails.forEach(function (d) { if (d.label) rows.push([d.label, d.value]); });

    const cellMar = '<w:tcMar><w:top w:w="100" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tcMar>';
    const noBorders = '<w:tblBorders><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders>';
    let tbl = '<w:tbl><w:tblPr><w:tblW w:w="9225" w:type="dxa"/><w:jc w:val="center"/>' + noBorders +
      '<w:tblLayout w:type="fixed"/><w:tblLook w:val="0600" w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="2535"/><w:gridCol w:w="240"/><w:gridCol w:w="6450"/></w:tblGrid>';
    rows.forEach(function (r) {
      const values = String(r[1] || '').split(/\n/).map(function (s) { return s.trim(); }).filter(Boolean);
      if (!values.length) values.push('');
      const cellP = function (xml, bold, line) {
        return para(xml, { style: 'SMCTableText', line: line });
      };
      tbl += '<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="518"/><w:jc w:val="center"/></w:trPr>' +
        '<w:tc><w:tcPr><w:tcW w:w="2535" w:type="dxa"/>' + cellMar + '</w:tcPr>' + cellP(run(r[0])) + '</w:tc>' +
        '<w:tc><w:tcPr><w:tcW w:w="240" w:type="dxa"/>' + cellMar + '</w:tcPr>' + cellP(run(':')) + '</w:tc>' +
        '<w:tc><w:tcPr><w:tcW w:w="6450" w:type="dxa"/>' + cellMar + '</w:tcPr>' +
        values.map(function (v) { return cellP(run(v, { b: true }), true, 360); }).join('') +
        '</w:tc></w:tr>';
    });
    tbl += '</w:tbl>';
    B.push(tbl);
    B.push(emptyPara(120));

    // ===== Invite =====
    const invites = (data.invites || []);
    if (invites.length) {
      const n = invites.length;
      let maxW, maxH;
      if (n === 1) { maxW = 5.6; maxH = 5.9; }
      else if (n === 2) { maxW = (PAGE_W_IN - 0.25) / 2; maxH = 5.9; }
      else { maxW = (PAGE_W_IN - 0.4) / 3; maxH = 4.2; }
      let runs = '';
      invites.forEach(function (img, i) {
        const s = fit(img, maxW, maxH);
        if (i > 0) runs += run('  ');
        runs += drawing(addImage(img), s.w, s.h, 'Invite ' + (i + 1));
      });
      B.push(para(runs, { style: 'SMCPicture' }));
      B.push(para(richRuns(data.inviteCaption || 'Invite of the Event'), { style: 'SMCCaption', after: 120 }));
    }

    // ===== Objectives (new page) =====
    const hasCourse = data.course && (data.course.title || data.course.code || data.course.outcomes);
    const objectives = (data.objectives || []).filter(Boolean);
    if (hasCourse || objectives.length || data.objectivesIntro) {
      B.push(heading('Objectives of the Event', { pageBreakBefore: true }));
      if (hasCourse) {
        const courseRows = [['Course Title', data.course.title], ['Course Code', data.course.code], ['PO / PSO / CO', data.course.outcomes]];
        let ctbl = '<w:tbl><w:tblPr><w:tblW w:w="9225" w:type="dxa"/>' + noBorders +
          '<w:tblLayout w:type="fixed"/><w:tblLook w:val="0600" w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1"/></w:tblPr>' +
          '<w:tblGrid><w:gridCol w:w="1985"/><w:gridCol w:w="284"/><w:gridCol w:w="6956"/></w:tblGrid>';
        courseRows.forEach(function (r) {
          if (!r[1]) return;
          const lines = String(r[1]).split(/\n/).map(function (s) { return s.trim(); }).filter(Boolean);
          const cm = '<w:tcMar><w:top w:w="40" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tcMar>';
          ctbl += '<w:tr><w:trPr><w:cantSplit/></w:trPr>' +
            '<w:tc><w:tcPr><w:tcW w:w="1985" w:type="dxa"/>' + cm + '</w:tcPr>' + para(run(r[0], { b: true }), { style: 'SMCTableText', line: 360 }) + '</w:tc>' +
            '<w:tc><w:tcPr><w:tcW w:w="284" w:type="dxa"/>' + cm + '</w:tcPr>' + para(run(':', { b: true }), { style: 'SMCTableText', line: 360 }) + '</w:tc>' +
            '<w:tc><w:tcPr><w:tcW w:w="6956" w:type="dxa"/>' + cm + '</w:tcPr>' +
            lines.map(function (l) { return para(richRuns(l), { after: 0 }); }).join('') + '</w:tc></w:tr>';
        });
        ctbl += '</w:tbl>';
        B.push(ctbl);
        B.push(emptyPara(120));
      }
      if (data.objectivesIntro) B.push(para(richRuns(data.objectivesIntro), { after: 60 }));
      if (data.objectivesStyle === 'paragraph') objectives.forEach(function (o) { B.push(para(richRuns(o))); });
      else objectives.forEach(function (o) { B.push(para(richRuns(o), { style: 'SMCBullet' })); });
    }

    // ===== Description =====
    const descParas = splitParas(data.descIntro);
    const sessions = (data.sessions || []).filter(function (s) { return s.title || s.speaker || s.text; });
    const closing = splitParas(data.descClosing);
    if (descParas.length || sessions.length || closing.length) {
      B.push(heading('Description of the Event'));
      descParas.forEach(function (p) { B.push(para(richRuns(p))); });
      sessions.forEach(function (s, i) {
        let head = '';
        const label = (s.label || ('Session ' + (i + 1))).trim();
        head += run(label + (s.title ? ': ' : ''), { b: true });
        if (s.title) head += run(s.title, { b: true, i: true });
        if (s.speaker) head += run(' – ' + s.speaker);
        B.push(para(head, { after: 120, keepNext: !!s.text }));
        splitParas(s.text).forEach(function (p) { B.push(para(richRuns(p))); });
      });
      closing.forEach(function (p) { B.push(para(richRuns(p))); });
    }

    // ===== Outcomes =====
    const outcomes = (data.outcomes || []).filter(Boolean);
    if (outcomes.length || data.outcomesIntro) {
      B.push(heading('Outcomes of the Event'));
      if (data.outcomesIntro) B.push(para(richRuns(data.outcomesIntro), { after: 60 }));
      if (data.outcomesStyle === 'paragraph') outcomes.forEach(function (o) { B.push(para(richRuns(o))); });
      else outcomes.forEach(function (o) { B.push(para(richRuns(o), { style: 'SMCBullet' })); });
    }

    // ===== Photographs – two per page, one below the other, as large as the page allows =====
    // Two sections: Geotagged Photographs, then Photographs. Either may be empty.
    // Each photograph uses the full text width unless that would make the pair too tall for one
    // page; then it is narrowed just enough (portrait photographs are limited by height).
    // Photographs are never cropped.
    let photoNo = 0;
    function photoSection(title, list) {
      const photos = (list || []).filter(function (p) { return p.img; });
      if (!photos.length) return;
      B.push(heading(title, { pageBreakBefore: true }));
      const PHOTO_USABLE_H = PAGE_H_IN - 0.4;              // safety margin so Word keeps each pair on one page
      const captionH = function (c) { return Math.max(1, Math.ceil(String(c || ' ').length / 85)) * 0.21; };
      for (let start = 0; start < photos.length; start += 2) {
        const pair = photos.slice(start, start + 2);
        const firstPage = start === 0;
        // fixed heights on this page: heading, 12pt gap under each photo, 30pt gap after the first caption, captions
        let fixed = (firstPage ? 0.45 : 0) + 0.17 * 2 + 0.42;
        pair.forEach(function (p) { fixed += captionH(p.caption); });
        if (pair.length === 1) fixed += 0.21;              // a lone last photo is sized like the others
        const maxH = Math.max(2.2, (PHOTO_USABLE_H - fixed) / 2);
        pair.forEach(function (p, k) {
          const s = fit(p.img, PAGE_W_IN, maxH);
          // "Report Picture" keeps each photograph on the same page as its own caption;
          // the first photograph of each later pair starts a new page
          B.push(para(drawing(addImage(p.img), s.w, s.h, 'Photograph ' + (++photoNo)),
            { style: (k === 0 && !firstPage) ? 'SMCPictureNewPage' : 'SMCPicture' }));
          B.push(para(richRuns(p.caption || ''), { style: 'SMCCaption', after: k === 0 ? 600 : 0 }));
        });
      }
    }
    photoSection('Geotagged Photographs', data.geoPhotos);
    photoSection('Photographs', data.photos);

    // ===== Layout estimates (inches) =====
    // Conservative numbers so the result also fits in Word, which lays out slightly differently from other viewers.
    const USABLE_H = PAGE_H_IN - 0.35;
    const HEADING_H = 0.45;                         // heading at top of page (1.5 spacing + 8pt after)
    function textBlockH(text) {                     // justified 12pt TNR, 1.5 spacing, ~95 characters per line
      return splitParas(text).reduce(function (h, p) { return h + Math.ceil(p.length / 95) * 0.29 + 0.17; }, 0);
    }

    // ===== Participant list / certificate: first sheet shares the page with the heading, the rest get a page each =====
    function fullPageSection(title, pages, noteTop) {
      pages = (pages || []).filter(Boolean);
      if (!pages.length && !noteTop) return;
      B.push(heading(title, { pageBreakBefore: true }));
      if (noteTop) splitParas(noteTop).forEach(function (p) { B.push(para(richRuns(p))); });
      const firstMax = USABLE_H - HEADING_H - textBlockH(noteTop);
      pages.forEach(function (img, i) {
        const s = fit(img, PAGE_W_IN, i === 0 ? firstMax : USABLE_H - 0.05);
        B.push(para(drawing(addImage(img), s.w, s.h, title + ' ' + (i + 1)),
          { style: i > 0 ? 'SMCPictureNewPage' : 'SMCPicture', after: 0, keepNext: false }));
      });
    }

    fullPageSection('Participant List', data.participantPages, data.participantNote);
    fullPageSection('Sample Certificate', data.certificates);

    // ===== Signatories: 1–3 side by side, 4 as 2 + 2, 5–6 three per row =====
    const sigs = (data.signatories || []).filter(function (s) { return s.img || s.name || s.designation; });
    const nSig = sigs.length;
    const perRow = nSig <= 3 ? nSig : (nSig === 4 ? 2 : 3);
    const sigRows = perRow ? Math.ceil(nSig / perRow) : 0;
    // about 13 characters of 12pt Times New Roman per inch of column width
    const charsPerLine = Math.max(12, Math.floor((PAGE_W_IN / Math.max(1, nSig === 1 ? 1 : perRow)) * 13) - 2);
    function sigRowH(rowSigs) {
      return rowSigs.reduce(function (m, s) {
        const lines = [s.name, s.designation, s.institution].reduce(function (n, l) {
          return n + String(l || '').split(/\n/).filter(function (x) { return x.trim(); })
            .reduce(function (k, x) { return k + Math.ceil(x.trim().length / charsPerLine); }, 0);
        }, 0);
        return Math.max(m, (s.img ? 0.88 : 0.4) + lines * 0.2);
      }, 0) + 0.15;
    }
    let SIG_H = 0;
    if (nSig) {
      SIG_H = 0.4; // spacer above the block
      for (let r = 0; r < sigRows; r++) SIG_H += sigRowH(sigs.slice(r * perRow, r * perRow + perRow));
    }

    // ===== Feedback: pack charts into pages, then shrink the last page's charts so the signature fits beneath them =====
    const fb = (data.feedbackPages || []).filter(Boolean);
    if (fb.length || data.feedbackText) {
      B.push(heading('Feedback on the Event', { pageBreakBefore: true }));
      splitParas(data.feedbackText).forEach(function (p) { B.push(para(richRuns(p))); });
      const IMG_GAP = 0.13;                                 // paragraph spacing under each chart
      const firstAvail = USABLE_H - HEADING_H - textBlockH(data.feedbackText);
      const pagesFb = [{ avail: firstAvail, used: 0, items: [] }];
      fb.forEach(function (img) {
        let pg = pagesFb[pagesFb.length - 1];
        const s = fit(img, PAGE_W_IN, pg.items.length ? USABLE_H - IMG_GAP : Math.min(pg.avail, USABLE_H) - IMG_GAP);
        if (pg.items.length && pg.used + s.h + IMG_GAP > pg.avail) {
          pg = { avail: USABLE_H, used: 0, items: [] };
          pagesFb.push(pg);
        }
        pg.items.push({ img: img, w: s.w, h: s.h });
        pg.used += s.h + IMG_GAP;
      });
      // make room for the signature on the last page
      const last = pagesFb[pagesFb.length - 1];
      if (nSig && last.items.length) {
        const room = last.avail - last.used;
        if (room < SIG_H) {
          const imgsH = last.items.reduce(function (h, it) { return h + it.h; }, 0);
          const f = Math.max(0.4, (imgsH - (SIG_H - room)) / imgsH);
          last.items.forEach(function (it) { it.w *= f; it.h *= f; });
        }
      }
      let k = 0;
      pagesFb.forEach(function (pg, pi) {
        pg.items.forEach(function (it, ii) {
          k++;
          B.push(para(drawing(addImage(it.img), it.w, it.h, 'Feedback ' + k),
            { style: (pi > 0 && ii === 0) ? 'SMCPictureNewPage' : 'SMCPicture', after: 90, keepNext: false }));
        });
      });
    }

    // ===== Signature block =====
    if (nSig) {
      B.push(emptyPara(240));
      const total = 9293;
      const cols = nSig === 1 ? 1 : perRow;
      const colW = Math.floor(total / cols);
      const jcFor = function (c) {
        if (cols === 1) return data.signatureAlign === 'right' ? 'right' : 'left';
        if (cols === 2) return c === 0 ? 'left' : 'right';
        return c === 0 ? 'left' : (c === cols - 1 ? 'right' : 'center');
      };
      let st = '<w:tbl><w:tblPr><w:tblW w:w="' + (colW * cols) + '" w:type="dxa"/>' + noBorders +
        '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar>' +
        '<w:tblLook w:val="0000" w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1"/></w:tblPr><w:tblGrid>';
      for (let c = 0; c < cols; c++) st += '<w:gridCol w:w="' + colW + '"/>';
      st += '</w:tblGrid>';
      for (let r = 0; r < sigRows; r++) {
        st += '<w:tr><w:trPr><w:cantSplit/></w:trPr>';
        for (let c = 0; c < cols; c++) {
          const s = sigs[r * cols + c];
          const jc = jcFor(c);
          let cell = '';
          if (!s) {
            cell = para('', { style: 'SMCSignature', jc: jc });
          } else {
            if (s.img) {
              const sz = fit(s.img, 1.9, 0.85);
              cell += para(drawing(addImage(s.img), sz.w, sz.h, 'Signature ' + (r * cols + c + 1)),
                { style: 'SMCSignature', jc: jc, before: r > 0 ? 200 : 0, after: 40 });
            } else {
              cell += para('', { style: 'SMCSignature', jc: jc, before: r > 0 ? 200 : 0 }) +
                para('', { style: 'SMCSignature', jc: jc });
            }
            const textLines = [];
            [s.name, s.designation, s.institution].forEach(function (line, k) {
              String(line || '').split(/\n/).map(function (x) { return x.trim(); }).filter(Boolean).forEach(function (l) {
                textLines.push(run(l, { b: k === 0 && !!data.boldSignName }));
              });
            });
            textLines.forEach(function (x) {
              cell += para(x, { style: 'SMCSignature', jc: jc });
            });
          }
          st += '<w:tc><w:tcPr><w:tcW w:w="' + colW + '" w:type="dxa"/></w:tcPr>' + cell + '</w:tc>';
        }
        st += '</w:tr>';
      }
      st += '</w:tbl>';
      B.push(st);
      // Word needs a paragraph after a table; keep it 1pt high so it can never spill onto a new page
      B.push('<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr></w:pPr></w:p>');
    }

    // ---- write parts ----
    docXml = docXml.replace('<!--BODY-->', B.join(''));
    zip.file('word/document.xml', docXml);
    zip.file(relsPath, rels);
    zip.file('[Content_Types].xml', ct);
    zip.file('word/numbering.xml', numbering);

    // update core properties (title / modified)
    try {
      let core = await zip.file('docProps/core.xml').async('string');
      const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
      core = core.replace(/<dc:title>[\s\S]*?<\/dc:title>|<dc:title\/>/, '');
      core = core.replace('</cp:coreProperties>', '<dc:title>' + esc('Event Report – ' + (data.eventName || '')) + '</dc:title></cp:coreProperties>');
      core = core.replace(/<dcterms:modified([^>]*)>[^<]*<\/dcterms:modified>/, '<dcterms:modified$1>' + now + '</dcterms:modified>');
      zip.file('docProps/core.xml', core);
    } catch (e) { /* non-fatal */ }

    return zip.generateAsync({
      type: 'blob',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 }
    });
  }

  function splitParas(text) {
    return String(text || '').split(/\n\s*\n/).map(function (p) { return p.replace(/\s*\n\s*/g, ' ').trim(); }).filter(Boolean);
  }

  window.SMCDocx = { buildDocx: buildDocx, PAGE_W_IN: PAGE_W_IN, PAGE_H_IN: PAGE_H_IN };
})();
