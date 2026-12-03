import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { craftXlsx } from './__fixtures__/craft-xlsx';
import { shutdownSqlPool } from './index';
import { xlsxToCsvs } from './xlsx-to-csv';

/** The team every conversion in this file runs for. */
const TEAM = 'xlsx-test-team';

afterAll(async () => {
  await shutdownSqlPool();
});

async function workbook(build: (wb: ExcelJS.Workbook) => void): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  build(wb);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('xlsxToCsvs', () => {
  it('turns each non-empty sheet into a CSV: dates as ISO, formulas as cached values, merged cells once', async () => {
    const buf = await workbook((wb) => {
      const a = wb.addWorksheet('Orders');
      a.addRow(['id', 'placed_on', 'note', 'total']);
      a.addRow([1, new Date(Date.UTC(2024, 0, 2)), 'plain', { formula: 'A2*10', result: 10 }]);
      a.addRow([2, new Date(Date.UTC(2024, 0, 3, 14, 30, 0)), 'has, comma "quote"\nnewline', 5.5]);
      a.addRow([3, null, 'merged', true]);
      a.mergeCells('C4:C5');
      a.addRow([4, null, null, 'x']);
      wb.addWorksheet('Empty');
      const b = wb.addWorksheet('Q1 Stats');
      b.addRow(['region', 'units']);
      b.addRow(['North', 7]);
    });
    const sheets = await xlsxToCsvs(TEAM, buf);
    expect(sheets.map((s) => s.sheet)).toEqual(['Orders', 'Q1 Stats']);
    expect(sheets[0].csv).toBe(
      'id,placed_on,note,total\r\n' +
        '1,2024-01-02,plain,10\r\n' +
        '2,2024-01-03T14:30:00.000Z,"has, comma ""quote""\nnewline",5.5\r\n' +
        '3,,merged,true\r\n' +
        '4,,,x\r\n',
    );
    expect(sheets[1].csv).toBe('region,units\r\nNorth,7\r\n');
  });

  it('rejects a file that is not a workbook', async () => {
    await expect(xlsxToCsvs(TEAM, Buffer.from('not a zip'))).rejects.toMatchObject({ code: 'CSV_UNREADABLE' });
  });

  it('pads ragged rows to the widest column so every line has the same field count', async () => {
    const stray = await workbook((wb) => {
      const s = wb.addWorksheet('Notes');
      s.addRow(['id', 'name']);
      s.addRow([1, 'a']);
      s.getCell('E3').value = 'stray note';
      s.addRow([3, 'c']);
    });
    expect((await xlsxToCsvs(TEAM, stray))[0].csv).toBe('id,name,,,\r\n1,a,,,\r\n,,,,stray note\r\n3,c,,,\r\n');
    const gaps = await workbook((wb) => {
      const s = wb.addWorksheet('Gaps');
      s.addRow(['id', null, 'total']);
      s.addRow([1, null, 10]);
      s.addRow([2]);
    });
    expect((await xlsxToCsvs(TEAM, gaps))[0].csv).toBe('id,,total\r\n1,,10\r\n2,,\r\n');
  });

  it('keeps sheet names with XML characters, rich text and many sheets (any zip layout) intact', async () => {
    const buf = await workbook((wb) => {
      for (let i = 0; i < 12; i++) {
        const s = wb.addWorksheet(i === 3 ? 'R&D <1>' : `S${i}`);
        s.addRow(['label', 'n']);
        s.addRow([{ richText: [{ text: 'bold ' }, { text: 'plain' }] }, i]);
      }
    });
    const sheets = await xlsxToCsvs(TEAM, buf);
    expect(sheets.map((s) => s.sheet)).toEqual(['S0', 'S1', 'S2', 'R&D <1>', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10', 'S11']);
    expect(sheets[3].csv).toBe('label,n\r\nbold plain,3\r\n');
  });

  it('keeps multi-byte text intact across chunk boundaries', async () => {
    const rows = [['label', 'n']];
    for (let i = 0; i < 20_000; i++) rows.push([`Zürich 漢字 لاہور ${i}`, String(i)]);
    const [sheet] = await xlsxToCsvs(TEAM, await craftXlsx(rows));
    expect(sheet.csv).not.toContain('\uFFFD');
    const lines = sheet.csv.split('\r\n');
    expect(lines[1]).toBe('Zürich 漢字 لاہور 0,0');
    expect(lines[20_000]).toBe('Zürich 漢字 لاہور 19999,19999');
  });

  it('reads SpreadsheetML written with a namespace prefix', async () => {
    const [sheet] = await xlsxToCsvs(TEAM, await craftXlsx([['a', 'b'], ['1', 'x & y']], 'x'));
    expect(sheet).toEqual({ sheet: 'Data', csv: 'a,b\r\n1,x & y\r\n' });
  });

  it('keeps every digit of a long number', async () => {
    const buf = await workbook((wb) => {
      const s = wb.addWorksheet('N');
      s.addRow(['big', 'small']);
      s.addRow([1, 0.1]);
    });
    // Excel stores a 21-digit value as written; a JS number cannot, so patch the sheet XML.
    const zip = await JSZip.loadAsync(buf);
    const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    zip.file('xl/worksheets/sheet1.xml', xml.replace(/(<c r="A2"[^>]*>)<v>1<\/v>/, '$1<v>123456789012345678901</v>'));
    const csv = (await xlsxToCsvs(TEAM, await zip.generateAsync({ type: 'nodebuffer' })))[0].csv;
    expect(csv).toBe('big,small\r\n123456789012345678901,0.1\r\n');
  });

  it('reads a workbook close to the 10 MB limit', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'acx-bigxlsx-'));
    try {
      const file = join(dir, 'big.xlsx');
      const writer = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: file, useSharedStrings: false, useStyles: false });
      const sheet = writer.addWorksheet('Data');
      sheet.addRow(['id', 'a', 'b', 'c', 'd']).commit();
      let rows = 0;
      // Random hex does not compress, so 135 000 rows zip to about 9 MB, near the 10 MB upload limit.
      while (rows < 135_000) {
        sheet.addRow([rows, randomBytes(8).toString('hex'), randomBytes(8).toString('hex'), randomBytes(8).toString('hex'), randomBytes(6).toString('hex')]).commit();
        rows++;
      }
      await sheet.commit();
      await writer.commit();
      const buffer = await readFile(file);
      expect(buffer.length).toBeGreaterThan(8 * 1024 * 1024);
      expect(buffer.length).toBeLessThanOrEqual(10 * 1024 * 1024);
      const [first] = await xlsxToCsvs(TEAM, buffer);
      expect(first.sheet).toBe('Data');
      expect(first.csv.startsWith('id,a,b,c,d\r\n0,')).toBe(true);
      expect(first.csv.split('\r\n')).toHaveLength(rows + 2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 180_000);
});
