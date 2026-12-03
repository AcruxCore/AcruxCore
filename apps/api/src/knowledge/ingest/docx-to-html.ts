import { convertToHtml, images } from 'mammoth';

/**
 * Mammoth maps Word's built-in "Heading 1-6" styles on its own; these add the two it would
 * otherwise flatten into body text, so a document's title survives as a top-level heading.
 */
const DOCX_STYLE_MAP = ["p[style-name='Title'] => h1:fresh", "p[style-name='Subtitle'] => h2:fresh"];

/**
 * Emits each image as an `<img>` with an empty `src` and never reads the image's bytes. The
 * default converter base64-encodes every image into the HTML, which for a photo-heavy document
 * costs memory, and {@link import('./docx-html-to-text').docxHtmlToText} drops `<img>` anyway.
 */
const SKIP_IMAGE_DATA = images.imgElement(() => Promise.resolve({ src: '' }));

/**
 * A Word document as HTML, for {@link import('./docx-html-to-text').docxHtmlToText}.
 *
 * @param buf - The `.docx` bytes.
 * @returns Mammoth's HTML, with Title and Subtitle as `h1`/`h2` and images as empty `<img>` tags.
 * @throws {Error} When the bytes are not a Word document mammoth can read.
 */
export async function docxToHtml(buf: Buffer): Promise<string> {
  return (await convertToHtml({ buffer: buf }, { styleMap: DOCX_STYLE_MAP, convertImage: SKIP_IMAGE_DATA })).value;
}
