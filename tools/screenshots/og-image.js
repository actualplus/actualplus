'use strict';
// Gera as imagens Open Graph do site (site/img/og*.jpg, 1200×630).
// Template inline com os tokens da marca (site/site.css) + recorte do
// dashboard sintético — nenhum dado real. Fontes e imagem entram como data URIs
// (setContent roda em about:blank, que bloqueia subresources file://).
// Rodar: node tools/screenshots/og-image.js

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const SITE_DIR = path.join(__dirname, '..', '..', 'site');
const LOCALES = [
  { lang: 'pt-BR', file: 'og.jpg', shot: ['dashboard.jpg'], title: 'Seu Actual Budget, com mais respostas.' },
  { lang: 'en', file: 'og-en.jpg', shot: ['en', 'dashboard.jpg'], title: 'Your Actual Budget, with more answers.' },
];

function dataUri(mime, ...segments) {
  const buf = fs.readFileSync(path.join(SITE_DIR, ...segments));
  return `data:${mime};base64,${buf.toString('base64')}`;
}

const font600 = dataUri('font/woff2', 'fonts', 'plus-jakarta-sans-600.woff2');
const font700 = dataUri('font/woff2', 'fonts', 'plus-jakarta-sans-700.woff2');
const font800 = dataUri('font/woff2', 'fonts', 'plus-jakarta-sans-800.woff2');
function renderHtml({ lang, shot, title }) {
  const shotUri = dataUri('image/jpeg', 'assets', 'shots', ...shot);
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="UTF-8">
<style>
@font-face { font-family: 'Plus Jakarta Sans'; src: url('${font600}') format('woff2'); font-weight: 600; }
@font-face { font-family: 'Plus Jakarta Sans'; src: url('${font700}') format('woff2'); font-weight: 700; }
@font-face { font-family: 'Plus Jakarta Sans'; src: url('${font800}') format('woff2'); font-weight: 800; }
* { margin: 0; box-sizing: border-box; }
body {
  width: 1200px;
  height: 630px;
  background: #0f1420;
  font-family: 'Plus Jakarta Sans', sans-serif;
  color: #dde6f2;
  position: relative;
  overflow: hidden;
}
.glow {
  position: absolute;
  inset: -30% -20% auto -20%;
  height: 640px;
  background: radial-gradient(55% 60% at 62% 10%, rgba(111, 139, 250, .22), transparent 70%);
}
.brand {
  position: absolute;
  top: 56px;
  left: 64px;
  font-size: 36px;
  font-weight: 800;
  letter-spacing: -.01em;
}
.brand span { color: #6f8bfa; }
h1 {
  position: absolute;
  top: 170px;
  left: 64px;
  width: 560px;
  font-size: 56px;
  line-height: 1.06;
  font-weight: 800;
  letter-spacing: -.02em;
}
.url {
  position: absolute;
  bottom: 52px;
  left: 64px;
  font-size: 20px;
  font-weight: 600;
  color: #7392b8;
}
.frame {
  position: absolute;
  top: 170px;
  left: 664px;
  width: 720px;
  border-radius: 16px;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, .10);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .28), 0 30px 80px rgba(0, 0, 0, .55);
  background: #161d2e;
}
.chrome {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 12px 16px;
  background: #1a2338;
  border-bottom: 1px solid #1e293e;
}
.chrome span { width: 11px; height: 11px; border-radius: 50%; background: #314060; }
.frame img { width: 100%; display: block; }
</style>
</head>
<body>
<div class="glow"></div>
<div class="brand">Actual<span>+</span></div>
<h1>${title}</h1>
<div class="url">actualpl.us</div>
<div class="frame">
  <div class="chrome"><span></span><span></span><span></span></div>
  <img src="${shotUri}" alt="">
</div>
</body>
</html>`;
}

async function main() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
    for (const locale of LOCALES) {
      await page.setContent(renderHtml(locale), { waitUntil: 'networkidle' });
      await page.evaluate(() => document.fonts.ready);
      const buf = await page.screenshot({ type: 'jpeg', quality: 85 });
      fs.writeFileSync(path.join(SITE_DIR, 'img', locale.file), buf);
      console.log(`  ✅ img/${locale.file} (${(buf.length / 1024).toFixed(1)} KB)`);
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
