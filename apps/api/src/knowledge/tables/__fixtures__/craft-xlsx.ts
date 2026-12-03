import JSZip from 'jszip';

/**
 * Builds a minimal one-sheet workbook from raw sheet XML, for tests that need cell shapes the
 * exceljs writer cannot produce (inline strings) or another XML prefix.
 *
 * @param rows - Each row's cells as text; written as inline strings.
 * @param prefix - Optional SpreadsheetML namespace prefix (`x` writes `<x:row>` etc.).
 * @returns The `.xlsx` bytes.
 */
export async function craftXlsx(rows: string[][], prefix = ''): Promise<Buffer> {
  const p = prefix ? `${prefix}:` : '';
  const ns = prefix ? `xmlns:${prefix}="http://schemas.openxmlformats.org/spreadsheetml/2006/main"` : 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const cols = 'ABCDEFGHIJ';
  const body = rows
    .map(
      (cells, r) =>
        `<${p}row r="${r + 1}">${cells.map((t, c) => `<${p}c r="${cols[c]}${r + 1}" t="inlineStr"><${p}is><${p}t>${esc(t)}</${p}t></${p}is></${p}c>`).join('')}</${p}row>`,
    )
    .join('');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>');
  zip.file('xl/workbook.xml', `<?xml version="1.0"?><${p}workbook ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><${p}sheets><${p}sheet name="Data" sheetId="1" r:id="rId1"/></${p}sheets></${p}workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>');
  zip.file('xl/worksheets/sheet1.xml', `<?xml version="1.0"?><${p}worksheet ${ns}><${p}sheetData>${body}</${p}sheetData></${p}worksheet>`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
