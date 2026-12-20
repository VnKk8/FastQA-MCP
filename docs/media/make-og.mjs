// Writes site/og.png, the 1200×630 picture a link to the website is shown with (og:image), from the page's own
// styles, brush strokes and headline, so the card looks like the page. Run: node docs/media/make-og.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const html = readFileSync(path.join(root, 'site/index.html'), 'utf8').replace(/\r\n/g, '\n');
const pick = (re, what) => { const m = re.exec(html); if (!m) throw new Error(`site/index.html: no ${what}`); return m[0]; };
const style = pick(/<style>[\s\S]*?<\/style>/, 'style');
const art = pick(/<svg class="paint hero-art[\s\S]*?<\/svg>/, 'hero art');
const h1 = pick(/<h1 class="rv">[\s\S]*?<\/h1>/, 'headline');
const logo = `data:image/svg+xml;base64,${readFileSync(path.join(root, 'plugin/logo.svg')).toString('base64')}`;
const card = `<!doctype html><html lang="en"><head><meta charset="utf-8">${style}<style>
html, body { width: 1200px; height: 630px; margin: 0; overflow: hidden; background: #000; }
.og { position: relative; width: 1200px; height: 630px; padding: 56px 64px; display: grid; grid-template-rows: auto 1fr auto; }
.og .brand { font-size: 30px; gap: 14px; } .og .brand img { width: 46px; height: 46px; }
.og h1 { font-size: 70px; line-height: 0.98; letter-spacing: -0.045em; font-weight: 900; margin: 0; align-self: center; max-width: 640px; text-wrap: balance; position: relative; z-index: 1; }
.og h1 .mark { position: relative; white-space: nowrap; z-index: 0; }
.og h1 .mark svg { position: absolute; left: -0.06em; bottom: -0.1em; width: calc(100% + 0.16em); height: 0.34em; z-index: -1; }
.og .hero-art { position: absolute; right: -60px; top: 176px; width: 560px; height: auto; margin: 0; max-height: none; }
.og p { margin: 0; font-size: 25px; color: #a6a6a6; } .og p b { color: #19a88f; font-weight: 750; }
</style></head><body><div class="og"><span class="brand"><img src="${logo}" alt="">FastQA</span>${art}${h1}<p><b>fastqa-mcp.com</b> · open source, MIT · built on Playwright</p></div></body></html>`;
const b = await chromium.launch();
const page = await b.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.setContent(card); await page.waitForTimeout(200);
writeFileSync(path.join(root, 'site/og.png'), await page.screenshot({ type: 'png' }));
await b.close();
console.log('site/og.png written');
