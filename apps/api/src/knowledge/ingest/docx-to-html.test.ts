import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { docxToHtml } from './docx-to-html';

describe('docxToHtml', () => {
  it('keeps the text around an image and builds no image data', async () => {
    const html = await docxToHtml(readFileSync(join(__dirname, '__fixtures__/chart-with-image.docx')));
    expect(html).toContain('Before the chart.');
    expect(html).toContain('After the chart.');
    // The text never uses images, so encoding each one as base64 is memory spent for nothing.
    expect(html).not.toContain('base64');
  });
});
