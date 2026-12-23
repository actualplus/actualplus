'use strict';
// Gera os ícones de banco/bandeira usados nos e-mails (assets/banks e
// assets/cards): badge arredondado na cor oficial da marca + marca
// monocromática centrada, com cantos TRANSPARENTES (PNG RGBA @2x, 80×64,
// exibido a 40×32). O canal alpha é o ponto: os ícones antigos tinham fundo
// branco e viravam retângulos brancos em e-mail dark.
//
// As marcas vivem vendorizadas em scripts/bank-icon-marks.json — fontes:
// @edusites/bancos-brasil e @edusites/icons (MIT, Eduardo Sites), simple-icons
// (CC0). O amex é exceção: assets/banks/amex.png é um binário RGBA vendorizado
// a partir do icon-logo (caixa azul quadrada com AMEX em branco como espaço
// negativo) cuja fonte SVG está em scripts/amex-icon.svg. Renderizado em alta
// resolução, redimensionado para 64px de altura (preservando aspect) e
// centralizado num badge 80×64 com cantos arredondados (raio 9 @2x),
// matchando o formato dos demais badges. Por isso o amex não tem entrada
// em bank-icon-marks.json — regenerar este script não o toca.
//
// Regerar o amex (após atualizar scripts/amex-icon.svg):
//   convert -density 600 -background none scripts/amex-icon.svg \
//     -trim -depth 8 -resize 'x64' -gravity center -background none \
//     -extent 80x64 -alpha set \
//     \( -size 80x64 xc:none -draw 'roundrectangle 0,0 79,63 9,9' \) \
//     -compose DstIn -composite -define png:color-type=6 -depth 8 \
//     assets/banks/amex.png
//
// Regerar os demais badges: node scripts/generate-bank-icons.js
const { chromium } = require('playwright');
const path = require('path');
const fs   = require('fs');

const MARKS = require('./bank-icon-marks.json');
const ASSETS_DIR = path.join(__dirname, '..', 'assets');

// Badge lógico 40×32 (raio 4.5); render a 2x para telas retina.
const W = 40, H = 32, RADIUS = 4.5, SCALE = 2;
// Caixa máxima da marca dentro do badge (deixa respiro nas bordas).
const MARK_MAX_W = 27, MARK_MAX_H = 20;

function iconHtml(icon) {
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>
*{margin:0;padding:0}body{width:${W}px;height:${H}px;overflow:hidden}
</style></head><body>
<svg id="icon" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${W}" height="${H}" rx="${RADIUS}" fill="${icon.bg}"/>
  <svg width="${W}" height="${H}" viewBox="${icon.viewBox}" style="visibility:hidden"><g id="measure">${icon.markup}</g></svg>
  <g id="mark"${icon.fg ? ` fill="${icon.fg}"` : ''}></g>
</svg>
<script>
  // IIFE: page.setContent (document.write) mantém o escopo global entre
  // navegações — const top-level colidiria a partir do segundo ícone.
  (() => {
  // Centraliza pelo bounding box real da marca (viewBoxes têm margens
  // irregulares entre as fontes) e escala para caber em MARK_MAX_W×MARK_MAX_H.
  const bb   = document.getElementById('measure').getBBox();
  const mark = document.getElementById('mark');
  mark.innerHTML = document.getElementById('measure').innerHTML;
  const s  = Math.min(${MARK_MAX_W} / bb.width, ${MARK_MAX_H} / bb.height);
  const tx = ${W / 2} - s * (bb.x + bb.width / 2);
  const ty = ${H / 2} - s * (bb.y + bb.height / 2);
  mark.setAttribute('transform', 'translate(' + tx + ' ' + ty + ') scale(' + s + ')');
  })();
</script>
</body></html>`;
}

// Ícones com noFit já vêm desenhados no espaço 40×32 (ex.: mastercard).
function noFitHtml(icon) {
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>
*{margin:0;padding:0}body{width:${W}px;height:${H}px;overflow:hidden}
</style></head><body>
<svg id="icon" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${W}" height="${H}" rx="${RADIUS}" fill="${icon.bg}"/>
  ${icon.markup}
</svg>
</body></html>`;
}

async function main() {
  // CHROMIUM_PATH: override para ambientes com browser fora do registry do
  // Playwright (ex.: sandbox de CI). Sem a var, comportamento padrão.
  const browser = await chromium.launch(
    process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
  );
  try {
    const page = await browser.newPage({
      viewport: { width: W, height: H },
      deviceScaleFactor: SCALE,
    });
    for (const icon of MARKS) {
      const outDir = path.join(ASSETS_DIR, icon.dir);
      fs.mkdirSync(outDir, { recursive: true });
      await page.setContent(icon.noFit ? noFitHtml(icon) : iconHtml(icon), { waitUntil: 'domcontentloaded' });
      const el = page.locator('#icon');
      const outPath = path.join(outDir, `${icon.file}.png`);
      await el.screenshot({ path: outPath, omitBackground: true });
      const kb = (fs.statSync(outPath).size / 1024).toFixed(1);
      console.log(`ok ${icon.dir}/${icon.file}.png (${kb} KB)`);
    }
  } finally {
    await browser.close();
  }
  console.log('Done.');
}

main().catch(err => { console.error(err); process.exit(1); });
