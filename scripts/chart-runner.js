'use strict';
// @ts-check
// Worker de renderização de gráficos — executa Playwright em processo isolado.
// Entrada (stdin): JSON {file, viewport, deviceScaleFactor?, ready?, errorExpr?, timeout?, selectors[]}
// Saída  (stdout): JSON {[selector]: base64string}
// Deleta o arquivo HTML temporário ao finalizar.

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const spec = JSON.parse(Buffer.concat(chunks).toString('utf8'));

  const fs = require('fs');
  const { chromium } = require('playwright');

  const bundled = chromium.executablePath();
  const system = ['/usr/bin/google-chrome', '/usr/bin/chromium']
    .find(candidate => fs.existsSync(candidate));
  const launchOptions = process.env.CHROMIUM_PATH
    ? { headless: true, executablePath: process.env.CHROMIUM_PATH }
    : fs.existsSync(bundled)
      ? { headless: true }
      : system
        ? { headless: true, executablePath: system }
        : { headless: true };

  let browser = null;
  const images  = {};
  try {
    browser = await chromium.launch(launchOptions);
    const page = await browser.newPage({ deviceScaleFactor: spec.deviceScaleFactor ?? 1 });
    await page.setViewportSize(spec.viewport);
    await page.goto('file://' + spec.file, { waitUntil: 'networkidle' });

    if (spec.ready) {
      await page.waitForFunction(spec.ready, { timeout: spec.timeout ?? 20000 });
    }

    if (spec.errorExpr) {
      const err = await page.evaluate(spec.errorExpr);
      if (err) throw new Error(String(err));
    }

    for (const sel of spec.selectors) {
      const buf = await page.locator(sel).screenshot({ type: 'png' });
      images[sel] = buf.toString('base64');
    }
  } finally {
    try {
      if (browser) await browser.close();
    } finally {
      try { fs.unlinkSync(spec.file); } catch {}
    }
  }

  process.stdout.write(JSON.stringify(images));
}

main().catch(e => {
  process.stderr.write(e.message + '\n');
  process.exit(1);
});
