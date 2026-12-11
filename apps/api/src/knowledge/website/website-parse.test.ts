import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { parseSitemap, sameSite } from './sitemap';
import { decodeCloudflareEmails, extractPage, MIN_PAGE_WORDS } from './extract-page';

/** Milliseconds `fn` takes, run once. */
async function elapsed(fn: () => unknown): Promise<number> {
  const start = process.hrtime.bigint();
  await fn();
  return Number(process.hrtime.bigint() - start) / 1e6;
}

// A crawled page is up to 10 MB of HTML from a site the team names, and it is parsed in the
// shared worker. These inputs made a backtracking regex quadratic: 120 KB of '<a ' took 2.8 s
// in decodeCloudflareEmails, so a 10 MB page would block the worker for hours.
describe('page extraction on crafted HTML stays linear', () => {
  it('decodes Cloudflare emails quickly when the page has many unclosed tags', async () => {
    expect(await elapsed(() => decodeCloudflareEmails('<a '.repeat(200_000)))).toBeLessThan(300);
    expect(await elapsed(() => decodeCloudflareEmails('<span data-cfemail="ab"'.repeat(50_000)))).toBeLessThan(300);
    expect(await elapsed(() => decodeCloudflareEmails('<a data-cfemail="ab">x'.repeat(50_000)))).toBeLessThan(300);
  });

  it('measures the link share quickly when the text has many unclosed brackets', async () => {
    const brackets = `<html><body><p>${'['.repeat(200_000)}</p></body></html>`;
    const parens = `<html><body><p>${'[x]('.repeat(50_000)}</p></body></html>`;
    expect(await elapsed(() => extractPage(brackets, 'https://x.test/'))).toBeLessThan(3000);
    expect(await elapsed(() => extractPage(parens, 'https://x.test/'))).toBeLessThan(3000);
  });

  it('still decodes a real Cloudflare-protected address, in a link and in text', () => {
    // "help@shop.example" XOR-encoded with key 0x42, as Cloudflare writes it.
    const hex = '42' + Buffer.from(Buffer.from('help@shop.example').map((b) => b ^ 0x42)).toString('hex');
    const html = `<p>Mail <a href="/cdn-cgi/l/email-protection" class="__cf_email__" data-cfemail="${hex}">[email&#160;protected]</a> or <a href="/cdn-cgi/l/email-protection#${hex}">us</a>.</p>`;
    expect(decodeCloudflareEmails(html)).toBe('<p>Mail help@shop.example or <a href="mailto:help@shop.example">us</a>.</p>');
  });
});

describe('parseSitemap', () => {
  it('reads a urlset with lastmod dates', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://shop.example/returns</loc><lastmod>2026-11-02</lastmod></url>
  <url><loc> https://shop.example/shipping </loc></url>
</urlset>`;
    expect(parseSitemap(Buffer.from(xml))).toEqual({
      kind: 'urls',
      urls: [
        { loc: 'https://shop.example/returns', lastmod: new Date('2026-11-02T00:00:00Z') },
        { loc: 'https://shop.example/shipping', lastmod: null },
      ],
    });
  });

  it('reads a sitemap index, gzipped or not', () => {
    const xml = `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>https://shop.example/sitemap-pages.xml</loc></sitemap>
  <sitemap><loc>https://shop.example/sitemap-products.xml.gz</loc></sitemap>
</sitemapindex>`;
    const expected = { kind: 'index', sitemaps: ['https://shop.example/sitemap-pages.xml', 'https://shop.example/sitemap-products.xml.gz'] };
    expect(parseSitemap(Buffer.from(xml))).toEqual(expected);
    expect(parseSitemap(gzipSync(Buffer.from(xml)))).toEqual(expected);
  });

  it('keeps an unreadable lastmod as no date', () => {
    const xml = '<urlset><url><loc>https://a.example/x</loc><lastmod>yesterday</lastmod></url></urlset>';
    expect(parseSitemap(Buffer.from(xml))).toEqual({ kind: 'urls', urls: [{ loc: 'https://a.example/x', lastmod: null }] });
  });

  it('refuses something that is not a sitemap', () => {
    expect(() => parseSitemap(Buffer.from('<html><body>Not found</body></html>'))).toThrow(/not a sitemap/i);
  });
});

describe('sameSite', () => {
  it('treats www and the bare domain as one site, and nothing else', () => {
    expect(sameSite('https://www.shop.example/a', 'https://shop.example/sitemap.xml')).toBe(true);
    expect(sameSite('http://shop.example/a', 'https://shop.example/sitemap.xml')).toBe(true);
    expect(sameSite('https://blog.shop.example/a', 'https://shop.example/sitemap.xml')).toBe(false);
    expect(sameSite('https://evil.example/a', 'https://shop.example/sitemap.xml')).toBe(false);
    expect(sameSite('ftp://shop.example/a', 'https://shop.example/sitemap.xml')).toBe(false);
    expect(sameSite('not a url', 'https://shop.example/sitemap.xml')).toBe(false);
  });
});

const ARTICLE = `<!doctype html><html><head><title>Returns policy | Gear Shop</title></head><body>
<nav><a href="/">Home</a> <a href="/tents">Tents</a> <a href="/bags">Sleeping bags</a> <a href="/help">Help</a></nav>
<main><article><h1>Returns policy</h1>
<p>You can return any item within 30 days of delivery. Used tents are accepted if they are clean, dry and undamaged, and are refunded at 80% of the price paid.</p>
<p>Start a return from your order page. We email a prepaid label, and the refund reaches your card within 5 working days of the item arriving at our warehouse.</p>
<table><tr><th>Item</th><th>Refund</th></tr><tr><td>Unused</td><td>100%</td></tr><tr><td>Used once</td><td>80%</td></tr></table>
<pre><code>Return code: RET-2026</code></pre>
<img src="/img/box.png" alt="A box">
</article></main>
<footer><a href="/privacy">Privacy</a> <a href="/terms">Terms</a> Copyright Gear Shop</footer>
</body></html>`;

describe('extractPage', () => {
  it('keeps the main text as Markdown, with tables and code, without menus, footer or images', async () => {
    const page = await extractPage(ARTICLE, 'https://shop.example/returns');
    expect(page.title).toBe('Returns policy | Gear Shop');
    expect(page.markdown).toContain('Used tents are accepted if they are clean, dry and undamaged');
    expect(page.markdown).toMatch(/\| Used once \| 80% \|/);
    expect(page.markdown).toContain('```');
    expect(page.markdown).not.toContain('Sleeping bags');
    expect(page.markdown).not.toContain('Copyright Gear Shop');
    expect(page.markdown).not.toContain('box.png');
    expect(page.words).toBeGreaterThanOrEqual(MIN_PAGE_WORDS);
  });

  it('counts a short page of plain HTML as read: a contact page is short, not unread', async () => {
    const html = `<!doctype html><html><head><title>Contact us | Bike Shop</title></head><body>
<nav><a href="/">Home</a> <a href="/repairs">Repairs</a> <a href="/contact">Contact</a></nav>
<main><h1>Contact us</h1><p>We are at 214 Alder Street, Millbrook. Call (503) 555-0142 or email hello@shop.example.</p>
<p>We are open Tuesday to Saturday.</p></main><footer>Bike Shop</footer></body></html>`;
    const page = await extractPage(html, 'https://shop.example/contact');
    expect(page.markdown).toContain('214 Alder Street');
    expect(page.words).toBeLessThan(25);
    expect(page.words).toBeGreaterThanOrEqual(MIN_PAGE_WORDS);
  });

  it.each([
    ['Create React App', '<!doctype html><html><head><title>React App</title></head><body><noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div><script src="/static/js/main.js"></script></body></html>'],
    ['Vue CLI', '<!DOCTYPE html><html><head><title>Shop</title></head><body><noscript><strong>We\'re sorry but shop doesn\'t work properly without JavaScript enabled. Please enable it to continue.</strong></noscript><div id="app"></div></body></html>'],
    ['a loading spinner', '<html><head><title>Store</title></head><body><header><nav><a href="/">Home</a><a href="/shop">Shop</a><a href="/cart">Cart</a></nav></header><main><div class="spinner">Loading...</div></main><footer>© 2026 Store. All rights reserved.</footer><script src="/app.js"></script></body></html>'],
  ])('still counts a %s shell as unread', async (_name, html) => {
    const page = await extractPage(html, 'https://shop.example/app');
    expect(page.words).toBeLessThan(MIN_PAGE_WORDS);
  });

  it('finds almost no words on a page that builds its text with JavaScript', async () => {
    const html = '<!doctype html><html><head><title>Shop</title></head><body><div id="root"></div><script src="/app.js"></script></body></html>';
    const page = await extractPage(html, 'https://shop.example/app');
    expect(page.words).toBeLessThan(MIN_PAGE_WORDS);
  });

  it('keeps the real content of a page that is mostly a list of links, not the site menu', async () => {
    const links = Array.from({ length: 30 }, (_, i) => `<li><a href="/browse/${i}">Browse section number ${i}</a></li>`).join('');
    const html = `<html><head><title>Manual contents</title></head><body>
<header><ul>${links}</ul></header>
<main><h1>Manual contents</h1><p><a href="/manual/vcp11231">VCP11231 Legal definition of an unauthorised person</a></p></main>
<footer><ul>${links}</ul></footer></body></html>`;
    const page = await extractPage(html, 'https://gov.example/manual/vcp11230');
    expect(page.markdown).toContain('Legal definition of an unauthorised person');
    expect(page.markdown).not.toContain('Browse section number 7');
  });

  it("drops the site's menus on a short index page, where Defuddle keeps the whole page", async () => {
    // A real GOV.UK manual contents page (Open Government Licence v3.0), saved 2026-12-03.
    const html = readFileSync(join(__dirname, '__fixtures__', 'govuk-manual-contents.html'), 'utf8');
    const page = await extractPage(html, 'https://www.gov.uk/hmrc-internal-manuals/vat-civil-penalties/vcp11230');
    expect(page.markdown).toContain('Legal definition of an Unauthorised Person');
    expect(page.markdown).not.toContain('Births, death');
    // The fallback path keeps the page's links absolute too, so an agent can quote them.
    expect(page.markdown).toContain('](https://www.gov.uk/hmrc-internal-manuals/vat-civil-penalties/');
    expect(page.markdown).not.toMatch(/\]\(\//);
  });

  it("decodes Cloudflare's protected email addresses, so the same page always gives the same text", async () => {
    // Cloudflare re-encodes each address with a random key on every request.
    const encode = (email: string, key: number) =>
      key.toString(16).padStart(2, '0') + [...email].map((c) => (c.charCodeAt(0) ^ key).toString(16).padStart(2, '0')).join('');
    const html = (key: number) => `<html><head><title>Contact</title></head><body><main><article><h1>Contact</h1>
<p>${filler()}</p>
<p>Write to <a href="/cdn-cgi/l/email-protection#${encode('support@shop.example', key)}"><span class="__cf_email__" data-cfemail="${encode('support@shop.example', key)}">[email&#160;protected]</span></a> for help.</p>
<p>Sales: <a href="https://shop.example/cdn-cgi/l/email-protection#${encode('sales@shop.example', key)}">Contact sales</a></p>
</article></main></body></html>`;
    const a = await extractPage(html(0x31), 'https://shop.example/contact');
    const b = await extractPage(html(0xa4), 'https://shop.example/contact');
    expect(a.markdown).toBe(b.markdown);
    expect(a.markdown).toContain('support@shop.example');
    expect(a.markdown).toContain('mailto:sales@shop.example');
    expect(a.markdown).not.toContain('email-protection');
    expect(a.markdown).not.toContain('[email protected]');
  });

  it("makes the page's relative links absolute, so an agent that quotes one links the right page", async () => {
    const html = `<html><head><title>Contact</title></head><body><main><article><h1>Contact</h1>
<p>${filler()}</p>
<p>Read our <a href="/security">security page</a>, the <a href="../legal/terms?v=2">terms</a>,
the <a href="https://other.example/x">partner site</a>, write to <a href="mailto:hi@shop.example">us</a>,
or jump to <a href="#hours">opening hours</a>.</p>
</article></main></body></html>`;
    const page = await extractPage(html, 'https://shop.example/help/contact');
    expect(page.markdown).toContain('[security page](https://shop.example/security)');
    expect(page.markdown).toContain('[terms](https://shop.example/legal/terms?v=2)');
    expect(page.markdown).toContain('[partner site](https://other.example/x)');
    expect(page.markdown).toContain('[us](mailto:hi@shop.example)');
    expect(page.markdown).not.toContain('](/security)');
  });
});

function filler(): string {
  return Array.from({ length: 10 }, (_, i) => `Line ${i} of the contact page says how and when the team answers messages.`).join(' ');
}
