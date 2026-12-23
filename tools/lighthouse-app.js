'use strict';
// Auditoria Lighthouse das páginas do app, servidas pelo fake server do
// gerador de screenshots (dados 100% sintéticos — sem daemon, sem dados reais).
// Usa o Chromium do Playwright e o Lighthouse via npx (sem dependência nova).
//
// Rodar: node tools/lighthouse-app.js [--desktop] [pagina ...]
//   ex.: node tools/lighthouse-app.js
//        node tools/lighthouse-app.js --desktop dashboard forecast

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const { createFakeServer } = require('./screenshots/generate.js');

const PAGES = ['dashboard', 'contas', 'transacoes', 'plano', 'relatorios', 'insights', 'forecast', 'sobre'];

function _score(category) {
  return category ? Math.round(category.score * 100) : '—';
}

/** spawn assíncrono — spawnSync bloquearia o event loop e, com ele, o fake
 * server deste mesmo processo (deadlock: o Lighthouse esperaria respostas
 * que o servidor nunca conseguiria enviar). */
function _run(cmd, args, env, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env, stdio: 'ignore' });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code) => { clearTimeout(timer); resolve(code); });
    child.on('error', () => { clearTimeout(timer); resolve(-1); });
  });
}

async function main() {
  const args    = process.argv.slice(2);
  const desktop = args.includes('--desktop');
  const asked   = args.filter((a) => !a.startsWith('--'));
  const targets = asked.length > 0 ? asked : PAGES;

  const server = createFakeServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base   = `http://127.0.0.1:${server.address().port}`;
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-app-'));

  console.log(`Lighthouse ${desktop ? 'desktop' : 'mobile'} · ${targets.length} página(s) · relatórios em ${outDir}\n`);
  console.log('página       perf  a11y  bp  seo   LCP      CLS');

  let failures = 0;
  for (const page of targets) {
    const outPath = path.join(outDir, `${page}.json`);
    const lhArgs = [
      '--yes', 'lighthouse@13.5.0', `${base}/${page}`,
      '--output=json', `--output-path=${outPath}`,
      '--chrome-flags=--headless=new --no-sandbox', '--quiet',
    ];
    if (desktop) lhArgs.push('--preset=desktop');
    const code = await _run('npx', lhArgs, { ...process.env, CHROME_PATH: chromium.executablePath() }, 180000);
    if (code !== 0 || !fs.existsSync(outPath)) {
      failures++;
      console.log(`${page.padEnd(12)} FALHOU (lighthouse exit ${code})`);
      continue;
    }
    const r = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    const c = r.categories;
    const lcp = r.audits['largest-contentful-paint']?.displayValue ?? '—';
    const cls = r.audits['cumulative-layout-shift']?.displayValue ?? '—';
    console.log(
      `${page.padEnd(12)} ${String(_score(c.performance)).padEnd(5)}` +
      `${String(_score(c.accessibility)).padEnd(6)}${String(_score(c['best-practices'])).padEnd(4)}` +
      `${String(_score(c.seo)).padEnd(5)} ${lcp.padEnd(8)} ${cls}`,
    );
  }

  server.close();
  if (failures > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error('Erro:', e);
  process.exit(1);
});
