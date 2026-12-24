#!/usr/bin/env node
'use strict';
// @ts-check
// Sobe o Actual+ com dados fictícios, sem Docker e sem servidor do Actual Budget:
// o livro do demo é semeado num orçamento local (SDK offline) e o daemon HTTP
// real lê esse db.sqlite. Tudo mora num diretório temporário apagado na saída.
//
// Uso:
//   node tools/demo/servir.js [--vazio] [--tela=/plano]... [--rota=/api/plano]... [-- comando]
//
//   --vazio        contas e categorias sem nenhum lançamento nem orçamento
//   --tela=/x      captura a tela em 390 e 1440 px; sai com 1 se detectar falha
//                  (console, HTTP, exceção lançada, aviso de erro, carregamento preso)
//   --rota=/api/x  imprime status e corpo do GET autenticado
//   -- comando     roda o comando com VERIFY_URL, VERIFY_SENHA, VERIFY_COOKIE,
//                  VERIFY_DB e VERIFY_OUT no ambiente
//   --max=SEG      teto de vida do servidor (padrão 600)
//
// Sem --tela, --rota e comando, fica no ar até Ctrl-C, TERM ou o teto.
// VERIFY_OUT (padrão: pasta temporária nova) guarda as capturas e só é apagada se vazia.
// ACTUALPLUS_DIR aponta outro checkout quando o script roda fora de tools/demo/.
//
// Não cobre: nada que dependa do servidor do Actual Budget (login, download,
// sync entre aparelhos, conflito); sync bancário, IA, e-mail e push respondem
// "indisponível" (modo demonstração).

const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createRequire } = require('node:module');

const ROOT = path.resolve(process.env.ACTUALPLUS_DIR || path.join(__dirname, '..', '..'));
const rootRequire = createRequire(path.join(ROOT, 'package.json'));
const PASSWORD = 'actualplus';
const VIEWPORTS = [{ width: 390, height: 844 }, { width: 1440, height: 900 }];
// Classes dos blocos de carregamento; tela nova fora delas é acusada pelo teste.
const LOADING_CLASSES = ['skel', 'ir-tab-loading'];

/** @param {string[]} argv */
function parseArgs(argv) {
  const cut = argv.indexOf('--');
  const args = {
    vazio: false, max: 600, telas: /** @type {string[]} */ ([]), rotas: /** @type {string[]} */ ([]),
    command: cut >= 0 ? argv.slice(cut + 1) : [],
  };
  for (const arg of cut >= 0 ? argv.slice(0, cut) : argv) {
    if (arg === '--vazio') args.vazio = true;
    else if (arg.startsWith('--tela=/')) args.telas.push(arg.slice('--tela='.length));
    else if (arg.startsWith('--rota=/')) args.rotas.push(arg.slice('--rota='.length));
    else if (/^--max=[1-9]\d*$/.test(arg)) args.max = Number(arg.slice('--max='.length));
    else throw new Error(`argumento desconhecido: ${arg}`);
  }
  return args;
}

/** @returns {Promise<number>} */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {import('node:net').AddressInfo} */ (probe.address());
      probe.close(() => resolve(port));
    });
  });
}

/**
 * Fixa o ambiente ANTES do primeiro require do app: config.js lê uma vez só.
 * Todas as variáveis de bootstrap são definidas para que nem o ambiente de quem
 * chamou nem um `.env` do checkout apontem o servidor para dados reais.
 * @param {string} tmp @param {number} port
 */
function isolate(tmp, port) {
  const crypto = require('node:crypto');
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(PASSWORD, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  Object.assign(process.env, {
    TZ: 'America/Sao_Paulo',
    ACTUALPLUS_DEMO: '1',
    ACTUALPLUS_CACHE_DIR: path.join(tmp, 'cache'),
    AB_DATA_DIR: path.join(tmp, 'orcamento'),
    AB_DIRECT_DB_PATH: path.join(tmp, 'inexistente'),
    FRONTEND_ENABLE: '1',
    FRONTEND_HOST: '127.0.0.1',
    FRONTEND_PORT: String(port),
    FRONTEND_PASSWORD_HASH: `scrypt$16384$8$1$${salt}$${hash}`,
    FRONTEND_TRUST_PROXY: '0',
  });
  fs.mkdirSync(process.env.ACTUALPLUS_CACHE_DIR ?? '', { recursive: true });
  fs.mkdirSync(process.env.AB_DATA_DIR ?? '', { recursive: true });
}

/**
 * O app abre o orçamento por `init` + `downloadBudget` + `sync` num servidor.
 * Aqui não há servidor: os três passam a usar o orçamento local, e o resto do
 * SDK (leituras, regras, agendamentos, escrita) roda de verdade sobre ele.
 * @param {string} localId
 */
function openBudgetLocally(localId) {
  const api = rootRequire('@actual-app/api');
  const init = api.init.bind(api);
  api.init = options => init({ dataDir: options.dataDir, verbose: options.verbose });
  api.getBudgets = async () => [
    { id: localId, groupId: 'demo-local', cloudFileId: 'demo-local', name: 'Demonstração' },
  ];
  api.downloadBudget = async () => { await api.loadBudget(localId); };
  api.sync = async () => {};
}

/** Cria o orçamento local e os stores a partir do livro do demo. @param {boolean} vazio */
async function seed(vazio) {
  const api = rootRequire('@actual-app/api');
  const semear = rootRequire('./tools/demo/semear.js');
  const full = rootRequire('./tools/demo/livro.js').buildBook();
  const book = vazio ? { ...full, entries: [], schedules: [], budgets: {} } : full;
  const dataDir = process.env.AB_DATA_DIR;
  await api.init({ dataDir, verbose: false });
  try {
    let ids;
    await api.runImport('Demonstração', async () => {
      await api.setPreference('budgetType', 'tracking');
      ids = await semear.seedCatalog(book);
      const scheduleIds = await semear.seedSchedules(book.schedules, ids);
      await semear.seedTransactions(book.entries, ids, scheduleIds);
      await semear.seedBudgets(book.budgets, ids.categoryIds);
    });
    const local = {
      url: 'http://127.0.0.1:1', password: PASSWORD,
      accountIds: /** @type {any} */ (ids).accountIds,
    };
    if (vazio) {
      // Sem lançamentos não há contrato, holerite nem histórico: só a configuração.
      const { demoParameters } = rootRequire('./tools/demo/parametros.js');
      rootRequire('./lib/parameters.js').saveParameters(demoParameters({
        serverUrl: local.url, password: PASSWORD, budgetId: 'demo-local',
        budgetName: 'Demonstração', accountIds: local.accountIds,
      }));
      rootRequire('./config/config.js').reloadParameters();
    } else {
      semear.seedLocalState({
        ...local, book, budget: { groupId: 'demo-local', name: 'Demonstração' },
      });
    }
  } finally {
    await api.shutdown();
  }
  const dir = fs.readdirSync(dataDir ?? '')
    .find(name => fs.existsSync(path.join(dataDir ?? '', name, 'db.sqlite')));
  if (!dir) throw new Error('a semeadura não gerou db.sqlite');
  process.env.AB_DIRECT_DB_PATH = path.join(dataDir ?? '', dir, 'db.sqlite');
  rootRequire('./config/config.js').actualBudget.directDbPath = process.env.AB_DIRECT_DB_PATH;
  openBudgetLocally(dir);
}

/** @param {string} base @returns {Promise<string>} cookie de sessão */
async function login(base) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const res = await fetch(`${base}/login`, {
      method: 'POST', redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ password: PASSWORD }).toString(),
    }).catch(() => null);
    const cookie = res?.headers.get('set-cookie')?.split(';')[0];
    if (cookie) return cookie;
    if (res) throw new Error(`login recusado (HTTP ${res.status})`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`o servidor não respondeu em ${base}`);
}

/**
 * A página captura a própria falha e cada uma a mostra (ou não) do seu jeito.
 * O que todas têm em comum é a exceção lançada: o depurador para em cada uma,
 * capturada ou não. Duas são esperadas: chave de tradução opcional, que o
 * chamador troca por texto, e integração desligada no modo demonstração.
 * @param {import('playwright').CDPSession} session @param {string} base @param {string[]} found
 */
async function watchExceptions(session, base, found) {
  // O `url` do quadro vem vazio; o endereço do script chega ao ser lido.
  const scripts = new Map();
  session.on('Debugger.scriptParsed', script => scripts.set(script.scriptId, script.url));
  session.on('Debugger.paused', event => {
    const [top] = event.callFrames;
    const message = String(/** @type {any} */ (event.data)?.description).split('\n')[0] ?? '';
    const expected = message === 'Error: demo_unavailable'
      || (message.startsWith('Error: Missing translation:')
        && event.callFrames.some(frame => ['optional', 'tSafe'].includes(frame.functionName)));
    const url = String(scripts.get(top?.location.scriptId) ?? '');
    // Fora da origem do app é código do próprio Playwright.
    if (top && url.startsWith(base) && !expected) {
      const where = `${path.basename(new URL(url).pathname)}:${top.location.lineNumber + 1}`;
      found.push(`exceção na tela (${where}): ${message}`);
    }
    session.send('Debugger.resume').catch(() => {});
  });
  await session.send('Debugger.enable');
  await session.send('Debugger.setPauseOnExceptions', { state: 'all' });
}

/** Liga a coleta de falhas antes do carregamento. @param {import('playwright').Page} page @param {string} base */
async function watchPage(page, base) {
  const found = /** @type {string[]} */ ([]);
  // "Failed to load resource" repete, sem a URL, o que `response` já registra.
  page.on('console', msg => {
    if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) {
      found.push(msg.text());
    }
  });
  page.on('pageerror', error => found.push(error.message));
  page.on('response', r => {
    // Integração desligada pelo modo demonstração não é defeito.
    const demoOff = r.status() === 503 && new URL(r.url()).pathname.startsWith('/api/integrations/');
    if (r.status() >= 400 && !demoOff) found.push(`${r.status()} ${r.url()}`);
  });
  await watchExceptions(await page.context().newCDPSession(page), base, found);
  return found;
}

/** Falhas que só o desenho da tela mostra. @param {import('playwright').Page} page */
async function visibleFailures(page) {
  const found = /** @type {string[]} */ ([]);
  // Resposta `ok: false` não lança exceção: só o aviso aparece.
  for (const retry of await page.locator('[data-retry]:visible').all()) {
    found.push(`aviso de erro na tela: ${await retry.locator('..').innerText()}`);
  }
  const loading = LOADING_CLASSES.map(name => `.${name}:visible`).join(', ');
  if (await page.locator(loading).count()) found.push('a tela continua carregando');
  return found;
}

/** @param {string} base @param {string} cookie @param {string[]} telas @param {string} out */
async function captureScreens(base, cookie, telas, out) {
  const browser = await rootRequire('playwright').chromium.launch();
  let errors = 0;
  try {
    for (const tela of telas) {
      for (const viewport of VIEWPORTS) {
        const context = await browser.newContext({ viewport, colorScheme: 'dark' });
        const [name, value] = cookie.split('=');
        await context.addCookies([{ name, value, url: base }]);
        const page = await context.newPage();
        const found = await watchPage(page, base);
        const response = await page.goto(base + tela, { waitUntil: 'networkidle' });
        await page.waitForTimeout(1000);
        found.push(...await visibleFailures(page));
        const slug = tela.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'inicio';
        const file = path.join(out, `${slug}-${viewport.width}.png`);
        await page.screenshot({ path: file });
        console.log(`TELA ${tela} @${viewport.width}: HTTP ${response?.status()}, `
          + `${found.length} falha(s) detectada(s), ${file}`);
        for (const message of found) console.log(`  erro: ${message.slice(0, 300)}`);
        errors += found.length;
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
  console.log('Só se detecta exceção, erro de console ou HTTP, aviso com "tentar de novo" e '
    + 'carregamento preso. Aviso sem exceção, valor errado e layout quebrado escapam: '
    + 'abra as capturas antes de dar por certo.');
  return errors;
}

/** @param {string} base @param {string} cookie @param {string[]} rotas */
async function printRoutes(base, cookie, rotas) {
  let failures = 0;
  for (const rota of rotas) {
    const res = await fetch(base + rota, { headers: { cookie } });
    console.log(`ROTA ${rota}: HTTP ${res.status}\n${await res.text()}`);
    if (!res.ok) failures += 1;
  }
  return failures;
}

/** O comando pode ter apagado a pasta ou posto algo nela. @param {string} dir */
function removeIfEmpty(dir) {
  try {
    fs.rmdirSync(dir);
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code !== 'ENOENT' && code !== 'ENOTEMPTY') console.error(`servir: ${dir} ficou (${code})`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-verify-'));
  /** @type {import('node:child_process').ChildProcess | null} */
  let child = null;
  // Pasta de saída criada aqui e que ficou sem nada dentro também sai.
  let ownOut = '';
  const cleanup = () => {
    // Grupo próprio: leva junto o que o comando tiver deixado em segundo plano.
    if (child?.pid) try { process.kill(-child.pid, 'SIGKILL'); } catch { /* já terminou */ }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
    if (ownOut) removeIfEmpty(ownOut);
  };
  process.on('exit', cleanup);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(130));
  setTimeout(() => {
    console.error(`servir: teto de ${args.max}s atingido, derrubando`);
    process.exit(124);
  }, args.max * 1000);

  const port = await freePort();
  isolate(tmp, port);
  await seed(args.vazio);
  rootRequire('./daemon/http.js').startHttpServer({ port, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${port}`;
  const cookie = await login(base);
  console.log(`PRONTO ${base} senha=${PASSWORD} cenário=${args.vazio ? 'vazio' : 'cheio'} `
    + `pid=${process.pid}`);

  let out = process.env.VERIFY_OUT ?? '';
  if (!out && (args.telas.length || args.command.length)) {
    out = ownOut = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-saida-'));
  }
  if (out) fs.mkdirSync(out, { recursive: true });
  let problems = await printRoutes(base, cookie, args.rotas);
  if (args.telas.length) problems += await captureScreens(base, cookie, args.telas, out);
  if (args.command.length) {
    const [program, ...rest] = args.command;
    child = spawn(program ?? '', rest, {
      stdio: 'inherit', detached: true,
      env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules'), VERIFY_URL: base,
        VERIFY_SENHA: PASSWORD, VERIFY_COOKIE: cookie, VERIFY_DB: process.env.AB_DIRECT_DB_PATH,
        VERIFY_OUT: out },
    });
    const code = await new Promise((resolve, reject) => {
      child?.on('error', reject);
      child?.on('exit', status => resolve(status ?? 1));
    });
    process.exit(code ? /** @type {number} */ (code) : (problems ? 1 : 0));
  }
  if (args.telas.length || args.rotas.length) process.exit(problems ? 1 : 0);
}

if (require.main === module) {
  main().catch(error => {
    console.error(`servir: não subiu ou falhou: ${error?.stack || error}`);
    process.exit(1);
  });
}

module.exports = { parseArgs, captureScreens, LOADING_CLASSES };
