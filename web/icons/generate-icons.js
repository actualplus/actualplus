// Rasterises the PWA/apple-touch/favicon PNGs and the iOS splash screens from
// the outlined brand SVGs (web/icons/generate-logos.js writes those). No font is
// loaded here any more — the glyphs are already vector paths in the sources.
//
// Run generate-logos.js first, then this:
//   node web/icons/generate-logos.js && node web/icons/generate-icons.js
'use strict';
const { chromium } = require('playwright');
const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const { IOS_SPLASH } = require('./splash-devices.js');

const ICONS_DIR = __dirname;
const SITE_IMG_DIR = path.join(ICONS_DIR, '..', '..', 'site', 'img');
const SITE_DIR = path.join(ICONS_DIR, '..', '..', 'site');

const FAVICON_SVG = fs.readFileSync(path.join(ICONS_DIR, 'favicon.svg'), 'utf8');
// Full-bleed square with no rx: the OS masks it. Any transparent pixel in an app
// icon turns into a light rim on the iOS home screen, so these are all opaque.
const ICON_SVG = fs.readFileSync(path.join(ICONS_DIR, 'icon-master.svg'), 'utf8');
const WORDMARK_SVG = fs.readFileSync(path.join(ICONS_DIR, 'logo.svg'), 'utf8');

// size -> [source svg, opaque?]. Only the favicons keep transparent corners
// (browser tabs draw them as-is).
const SIZES = {
  16:  [FAVICON_SVG, false],
  32:  [FAVICON_SVG, false],
  180: [ICON_SVG, true],
  192: [ICON_SVG, true],
  512: [ICON_SVG, true],
};

/**
 * Render an SVG at an exact pixel size and screenshot it.
 * @param {import('playwright').Page} page
 * @param {string} svg
 * @param {number} size
 * @param {boolean} opaque
 * @returns {Promise<Buffer>}
 */
async function renderIcon(page, svg, size, opaque) {
  const scaled = svg
    .replace('width="64" height="64"', `width="${size}" height="${size}"`)
    .replace('width="512" height="512"', `width="${size}" height="${size}"`);
  const html = `<!DOCTYPE html><html><head><style>*{margin:0;padding:0;background:transparent}</style></head>` +
    `<body><div style="width:${size}px;height:${size}px">${scaled}</div></body></html>`;
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(html, { waitUntil: 'domcontentloaded' });
  return page.screenshot({ clip: { x: 0, y: 0, width: size, height: size }, omitBackground: !opaque });
}

async function generate() {
  const browser = await chromium.launch();
  const page = await browser.newPage();

  for (const [size, [svg, opaque]] of Object.entries(SIZES)) {
    const n = Number(size);
    const screenshot = await renderIcon(page, svg, n, opaque);
    fs.writeFileSync(path.join(ICONS_DIR, `icon-${n}.png`), screenshot);
    console.log(`icon-${n}.png generated (${screenshot.length} bytes)`);
  }

  // iOS launch splash — the wordmark centred on the brand ground.
  for (const device of IOS_SPLASH) {
    const physW = device.width * device.ratio;
    const physH = device.height * device.ratio;
    const html = `<!DOCTYPE html>
<html><head><style>
*{margin:0;padding:0;}
html,body{width:${physW}px;height:${physH}px;background:#0f1420;overflow:hidden;}
body{display:flex;align-items:center;justify-content:center;}
img{width:${Math.round(physW * 0.6)}px;height:auto;}
</style></head>
<body><img src="data:image/svg+xml;base64,${Buffer.from(WORDMARK_SVG).toString('base64')}"></body></html>`;
    await page.setViewportSize({ width: physW, height: physH });
    await page.setContent(html, { waitUntil: 'domcontentloaded' });
    const screenshot = await page.screenshot({ clip: { x: 0, y: 0, width: physW, height: physH } });
    fs.writeFileSync(path.join(ICONS_DIR, `splash-${device.name}.png`), screenshot);
    console.log(`splash-${device.name}.png generated (${physW}x${physH}, ${screenshot.length} bytes)`);
  }

  await browser.close();

  // Site mirrors (site/ is served from its own origin).
  fs.copyFileSync(path.join(ICONS_DIR, 'icon-180.png'), path.join(SITE_IMG_DIR, 'icon-180.png'));
  const ico = spawnSync('magick', [
    '-background', 'none', path.join(ICONS_DIR, 'favicon.svg'),
    '-define', 'icon:auto-resize=48,32,16', path.join(SITE_DIR, 'favicon.ico'),
  ]);
  if (ico.status === 0) {
    console.log('site/favicon.ico rebuilt');
  } else {
    console.warn('site/favicon.ico NOT rebuilt — ImageMagick `magick` unavailable; regenerate it manually');
  }
  console.log('All icons and splashes generated.');
}

generate().catch(err => { console.error(err); process.exit(1); });
