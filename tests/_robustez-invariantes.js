'use strict';
// @ts-check
/* global window, document, CustomEvent, Event */
/**
 * _robustez-invariantes.js — as regras gerais. Cada uma recebe a página e
 * `open` (aba nova, sem cache) e chama `report` quando a regra quebra. O texto
 * reportado não carrega números da fixture: é a chave das exceções.
 */
const h = require('./_robustez.js');

const BROKEN = /\b(undefined|NaN|Invalid Date)\b|\[object |\{\{|(^|\s)null(\s|$)/;
const MINUTES = 60000;
/** Rotas de dados da página, na ordem em que foram pedidas. */
const dataRoutes = s => [...new Set(s.log.filter(r => r.method === 'GET' && !h.SHELL.test(r.path))
  .map(r => r.path))];
const count = list => list.reduce((map, item) => map.set(item, (map.get(item) || 0) + 1), new Map());

/** Erros de JavaScript e lixo na tela, comuns a toda perturbação. */
function health(s, screen, report, label) {
  for (const error of new Set(s.errors)) report(`${label}: erro de JavaScript: ${error.slice(0, 90)}`);
  const bad = screen.lines.find(line => BROKEN.test(line));
  if (bad) report(`${label}: valor quebrado na tela: ${bad.match(BROKEN)?.[0].trim()}`);
}

/** Uma carga não repete pedido; cada tela boa serve de base para as demais. */
async function baseline({ key, open, report }) {
  const s = await open();
  await h.load(s, key);
  const first = s.log.filter(r => r.method === 'GET');
  for (const [url, times] of count(first.map(r => r.url))) {
    if (times > 1) report(`mesma requisição ${times}x numa carga: ${url.split('?')[0]}`);
  }
  for (const r of s.log.filter(r => r.method !== 'GET')) report(`carga grava sem ação: ${r.method} ${r.path}`);
  health(s, await h.screen(s), report, 'carga');
}

/** Tela assentada: sob carga, um desenho atrasado não é defeito. */
async function rested(s) {
  await s.page.clock.fastForward(2000);
  await h.settle(s, 400);
  return h.screen(s);
}

/** Falha, sem resposta, corpo que não termina e resposta parcial em cada rota, sem cópia no aparelho. */
async function faults({ key, open, report }) {
  const good = await open();
  await h.load(good, key);
  const base = await rested(good);
  for (const route of dataRoutes(good)) {
    for (const fault of [500, 'invalid', 'hang', 'stall', 'incomplete']) {
      const s = await open();
      s.plan.act = path => (path === route ? fault : null);
      await h.load(s, key);
      if (fault === 'hang' || fault === 'stall') await h.elapse(s, 5 * MINUTES);
      const screen = await rested(s);
      const label = `${fault} em ${route}`;
      health(s, screen, report, label);
      if (screen.loading.length && !base.loading.length) report(`${label}: carregando sem fim: ${screen.loading[0]}`);
      if (fault === 'incomplete') { await s.context.close(); continue; }
      if (fault === 'stall' && Object.keys(await h.cached(s)).some(url => url.split('?')[0] === route)) {
        report(`${label}: grava no aparelho resposta que não terminou`);
      }
      const lost = base.lines.filter(line => !screen.lines.includes(line));
      const fresh = screen.lines.filter(line => !base.lines.includes(line));
      if (lost.length && !fresh.some(line => h.ERROR_WORDS.test(line))) report(`${label}: conteúdo some sem aviso`);
      else if (lost.length > base.lines.length / 3 && !screen.actions.some(a => h.RETRY_WORDS.test(a))) {
        report(`${label}: falha sem caminho de volta`);
      }
      await s.context.close();
    }
  }
}

/** Com cópia boa no aparelho, falha ou parcial não a substitui nem esvazia a tela. */
async function keepsGoodCopy({ key, open, report }) {
  for (const fault of [500, 'invalid', 'incomplete']) {
    const s = await open();
    await h.load(s, key);
    const before = await h.cached(s);
    const base = await h.screen(s);
    s.plan.act = (path, method) => (method === 'GET' && !h.SHELL.test(path) ? fault : null);
    await h.load(s, key);
    const after = await h.cached(s);
    for (const [url, data] of Object.entries(before)) {
      if (after[url] !== data && !url.startsWith('/api/page/')) {
        report(`${fault} troca a cópia boa guardada: ${url.split('?')[0]}`);
      }
    }
    const screen = await h.screen(s);
    health(s, screen, report, `revalidação ${fault}`);
    const lost = base.lines.filter(line => !screen.lines.includes(line));
    if (lost.length > base.lines.length / 2 && !screen.lines.some(line => h.ERROR_WORDS.test(line))) {
      report(`revalidação ${fault} apaga a tela sem aviso`);
    }
    await s.context.close();
  }
}

/** Sessão vencida em qualquer rota leva ao login e apaga os dados do aparelho. */
async function expired({ key, open, report }) {
  const good = await open();
  await h.load(good, key);
  for (const route of dataRoutes(good)) {
    const s = await open();
    s.plan.act = path => (path === route ? 401 : null);
    await h.load(s, key);
    await s.page.waitForURL(url => url.pathname === '/login', { timeout: 1500 }).catch(() => {});
    if (new URL(s.page.url()).pathname !== '/login') report(`401 em ${route}: não vai ao login`);
    await s.context.close();
  }
}

async function goTo(s, key) {
  // Configuração carrega o próprio documento (CSP): espera o roteador dele.
  await s.page.waitForFunction(() => typeof /** @type {any} */ (window)._navigate === 'function');
  await s.page.evaluate(k => /** @type {any} */ (window)._navigate(k, k === 'dashboard' ? '/' : '/' + k, true), key);
  await h.settle(s);
  await s.page.clock.fastForward(1500);
  await h.settle(s);
}

/** Sair com pedidos pendentes: a resposta atrasada não mexe na tela nova. */
async function leave({ key, open, report }) {
  const away = key === 'mais' ? 'sobre' : 'mais';
  const reference = await open();
  await h.load(reference, away);
  const expected = await h.screen(reference);
  const s = await open();
  await h.load(s, away);
  s.plan.act = (path, method) => (method === 'GET' && !h.SHELL.test(path) ? 'hold' : null);
  await goTo(s, key);
  const pending = s.held.splice(0);
  s.plan.act = () => null;
  await goTo(s, away);
  const before = await h.screen(s);
  for (const request of pending) await request.go();
  await h.settle(s);
  await s.page.clock.fastForward(1500);
  await h.settle(s);
  const after = await h.screen(s);
  health(s, after, report, 'resposta depois de sair');
  if (after.lines.join() !== before.lines.join() && after.lines.join() !== expected.lines.join()) {
    report('resposta atrasada altera a página seguinte');
  }
}

/** Ir e voltar não deixa ouvinte, intervalo nem pedido periódico para trás. */
async function leftovers({ key, open, report }) {
  const away = key === 'mais' ? 'sobre' : 'mais';
  const s = await open();
  await h.load(s, away);
  const cycle = async () => {
    await goTo(s, key);
    await goTo(s, away);
    return s.page.evaluate(() => /** @type {any} */ (window).__alive());
  };
  await cycle();
  const first = await cycle();
  await cycle();
  const third = await cycle();
  if (third.listeners > first.listeners) report('ouvintes acumulam a cada visita');
  if (third.intervals > first.intervals) report('intervalos acumulam a cada visita');
  const periodic = async target => {
    const from = target.log.length;
    await h.elapse(target, 3 * MINUTES);
    return new Set(target.log.slice(from).map(r => r.path));
  };
  const reference = await open();
  await h.load(reference, away);
  const usual = await periodic(reference);
  for (const path of await periodic(s)) {
    if (!usual.has(path)) report(`continua pedindo depois de sair: ${path}`);
  }
}

/** Valores de dinheiro distintos por mês, para a resposta trocada aparecer. */
function byMonth(month) {
  const shift = Number(month.replace('-', '')) % 1000 * 100;
  const walk = value => {
    if (Array.isArray(value)) return value.map(walk);
    if (typeof value === 'number' && Math.abs(value) >= 1000) return value + Math.sign(value) * shift;
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
  };
  return walk;
}
const monthly = url => (url.searchParams.get('month') ? byMonth(url.searchParams.get('month') || '') : null);
const PREVIOUS = '#page-content button.month-btn[aria-label="Mês anterior"]';

/** Leituras do primeiro mês pedido em `log`, o que a troca de mês abriu. */
function monthReads(log) {
  const reads = log.filter(r => r.method === 'GET' && r.url.includes('month='));
  const monthOf = url => new URL(url, 'http://local').searchParams.get('month');
  return [...new Set(reads.map(r => r.url))].filter(url => monthOf(url) === monthOf(reads[0].url));
}

/** Duas trocas de mês com respostas fora de ordem, e falha na troca. */
async function months({ key, open, report }) {
  const reference = await open();
  reference.plan.act = (_path, _method, url) => monthly(url);
  await h.load(reference, key);
  if (!await reference.page.locator(PREVIOUS).count()) return;
  const before = reference.log.length;
  await reference.page.click(PREVIOUS);
  await h.settle(reference);
  const previous = monthReads(reference.log.slice(before));
  await reference.page.click(PREVIOUS);
  await h.settle(reference);
  await reference.page.clock.fastForward(1500);
  await h.settle(reference);
  const expected = await h.screen(reference);
  const s = await open();
  s.plan.act = (_path, _method, url) => monthly(url);
  await h.load(s, key);
  // Sem a cópia do mês anterior a tela fica carregando e sem ‹ para o segundo
  // clique; o aquecimento dos vizinhos não tem hora para terminar.
  for (const url of previous) await s.page.evaluate(`ensureCached(${JSON.stringify(url)})`);
  s.plan.act = (_path, method, url) => (method === 'GET' && url.searchParams.get('month') ? 'hold' : null);
  for (let i = 0; i < 2; i++) {
    await s.page.click(PREVIOUS);
    await h.settle(s);
  }
  const pending = s.held.splice(0).reverse();
  s.plan.act = (_path, _method, url) => monthly(url);
  for (const request of pending) {
    await request.go(monthly(request.url));
    await h.settle(s, 60);
  }
  await s.page.clock.fastForward(1500);
  await h.settle(s);
  const screen = await h.screen(s);
  health(s, screen, report, 'troca de mês fora de ordem');
  if (screen.lines.join('\n') !== expected.lines.join('\n')) report('resposta de mês anterior repinta a tela');
  // O mês pedido agora só pode vir do servidor: sem leitura da cópia, que o
  // aquecimento dos meses vizinhos repõe em tempo imprevisível.
  s.plan.act = (path, method) => (method === 'GET' && !h.SHELL.test(path) ? 500 : null);
  await s.page.evaluate('_get = () => Promise.resolve(null)');
  const from = s.log.length;
  await s.page.click(PREVIOUS);
  await h.settle(s);
  const failed = await rested(s);
  health(s, failed, report, 'falha ao trocar de mês');
  if (s.log.length === from) return;
  if (!failed.lines.some(line => h.ERROR_WORDS.test(line))) report('falha ao trocar de mês sem aviso');
  if (!await s.page.locator(PREVIOUS).isVisible() && !failed.actions.some(a => h.RETRY_WORDS.test(a))) {
    report('falha ao trocar de mês deixa sem caminho de volta');
  }
}

const BUTTONS = '#page-content button:visible:enabled, dialog[open] button:visible:enabled';
const writes = s => s.log.filter(r => r.method !== 'GET');

/** Clica no botão de posição `index` e espera a tela assentar. */
async function press(s, index, times) {
  const button = s.page.locator(BUTTONS).nth(index);
  await button.click({ clickCount: times, timeout: 500 });
  await h.settle(s, 80, 800);
}

/** Todo botão que grava: um duplo clique, uma escrita; falha não vira sucesso. */
async function actions({ key, open, report }) {
  const scout = await open();
  await h.load(scout, key);
  const total = Math.min(await scout.page.locator(BUTTONS).count(), 24);
  const writers = [];
  let s = scout;
  for (let i = 0; i < total; i++) {
    const from = writes(s).length;
    s.plan.act = (_path, method) => (method === 'GET' ? null : 'hang');
    const name = await s.page.locator(BUTTONS).nth(i).textContent({ timeout: 300 }).catch(() => null);
    if (name === null) continue;
    await press(s, i, 1).catch(() => {});
    const wrote = writes(s).length > from;
    if (wrote) writers.push({ i, name: name.trim().replace(/[\d.,]+/g, '#').slice(0, 40) });
    const dirty = wrote || await s.page.locator('dialog[open]').count() > 0
      || (await h.screen(s)).path !== '/' + key;
    if (dirty && i + 1 < total) {
      s = await open();
      await h.load(s, key);
    }
  }
  for (const { i, name } of writers.slice(0, 6)) {
    const double = await open();
    await h.load(double, key);
    double.plan.act = (_path, method) => (method === 'GET' ? null : 'hold');
    await press(double, i, 2).catch(() => {});
    const paths = writes(double).map(r => r.method + ' ' + r.path);
    if (paths.length > new Set(paths).size) report(`duplo clique grava duas vezes: ${name}`);
    const toasts = () => double.page.evaluate(() => /** @type {any} */ (window).__toasts);
    const early = (await toasts()).length;
    for (const request of double.held.splice(0)) await request.go(500);
    await h.settle(double);
    await h.elapse(double, MINUTES);
    const screen = await h.screen(double);
    health(double, screen, report, `falha ao gravar em ${name}`);
    const shown = (await toasts()).slice(early);
    if (shown.some(toast => /\bok\b/.test(toast.type))) report(`falha ao gravar mostra sucesso: ${name}`);
    if (!shown.some(toast => /error|warn/.test(toast.type)) && !screen.lines.some(line => h.ERROR_WORDS.test(line))) {
      report(`falha ao gravar passa calada: ${name}`);
    }
    if (screen.loading.length) report(`falha ao gravar deixa carregando: ${name}`);
    const hung = await open();
    await h.load(hung, key);
    hung.plan.act = (_path, method) => (method === 'GET' ? null : 'hang');
    await press(hung, i, 1).catch(() => {});
    await h.elapse(hung, 20 * MINUTES);
    const stuck = await h.screen(hung);
    if (stuck.loading.length) report(`gravação sem resposta trava para sempre: ${name}`);
  }
}

/** O que o usuário mexeu: campos, seções abertas, abas marcadas e foco. */
function userState() {
  const id = (/** @type {Element} */ el, /** @type {number} */ i) => el.id || el.getAttribute('name') || el.tagName + i;
  const root = document.getElementById('page-content');
  if (!root) return {};
  const fields = [...root.querySelectorAll('input, textarea, select')].map((el, i) => {
    const field = /** @type {HTMLInputElement} */ (el);
    return [id(el, i), ['checkbox', 'radio'].includes(field.type) ? String(field.checked) : field.value];
  });
  const open = [...root.querySelectorAll('details, [aria-selected], [aria-pressed]')].map((el, i) => [
    'estado ' + id(el, i), String(el.hasAttribute('open')) + el.getAttribute('aria-selected') + el.getAttribute('aria-pressed'),
  ]);
  return Object.fromEntries([...fields, ...open]);
}

/** Mexe nos controles sem salvar. */
async function touchPage(s) {
  await s.page.evaluate(() => {
    const root = document.getElementById('page-content');
    if (!root) return;
    const shown = el => el.getClientRects().length > 0 && !el.disabled && !el.readOnly;
    for (const details of [...root.querySelectorAll('details:not([open]) > summary')].slice(0, 4)) {
      /** @type {HTMLElement} */ (details).click();
    }
    const tab = [...root.querySelectorAll('[role="tab"][aria-selected="false"]')].filter(shown)[0];
    /** @type {HTMLElement|undefined} */ (tab)?.click();
    const fields = [...root.querySelectorAll('input, textarea')].filter(shown).slice(0, 4);
    for (const field of /** @type {HTMLInputElement[]} */ (fields)) {
      if (field.type === 'checkbox') { field.click(); continue; }
      if (!['text', 'number', 'search', 'textarea', ''].includes(field.type)) continue;
      field.focus();
      field.value = field.type === 'number' ? '7' : 'rascunho';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await h.settle(s);
}

/** Voltar ao app e o fim de uma sincronização releem sem apagar o rascunho. */
async function revalidation({ key, open, report }) {
  const s = await open();
  await h.load(s, key);
  await touchPage(s);
  const before = await s.page.evaluate(userState);
  if (!Object.keys(before).length) return;
  s.plan.act = (path, method) => (method === 'GET' && !h.SHELL.test(path) && !/config/.test(path)
    ? body => ({ ...body, robustezRevisao: 2 }) : null);
  await s.page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.refreshVisiblePage();
    w.dispatchEvent(new CustomEvent('app:sync-complete'));
    w.dispatchEvent(new CustomEvent('app:server', { detail: { state: 'online' } }));
    return w.refreshCurrentPage();
  });
  await h.settle(s);
  await s.page.clock.fastForward(1500);
  await h.settle(s);
  health(s, await h.screen(s), report, 'revalidação');
  const after = await s.page.evaluate(userState);
  const lost = Object.keys(before).filter(name => after[name] !== before[name]);
  for (const name of lost.slice(0, 3)) report(`revalidação perde o que estava em edição: ${name.replace(/\d+/g, '#')}`);
}

/** Sem a biblioteca de gráficos a página ainda diz o que tem. */
async function noChart({ key, open, report }) {
  const good = await open();
  await h.load(good, key);
  if (!await good.page.locator('#page-content canvas').count()) return;
  const base = await h.screen(good);
  const s = await open({ noChart: true });
  await h.load(s, key);
  const screen = await h.screen(s);
  health(s, screen, report, 'sem Chart.js');
  if (screen.loading.length) report('sem Chart.js: carregando sem fim');
  const blank = await s.page.evaluate(() => [...document.querySelectorAll('#page-content canvas')]
    .filter(c => c.getClientRects().length > 0 && getComputedStyle(c).visibility === 'visible')
    .map(c => c.id));
  for (const id of blank) report(`sem Chart.js: gráfico em branco à vista: ${id}`);
  const lost = base.lines.filter(line => !screen.lines.includes(line));
  if (lost.length > base.lines.length / 3 && !screen.lines.some(line => h.ERROR_WORDS.test(line))) {
    report('sem Chart.js: conteúdo some sem aviso');
  }
}

module.exports = {
  all: [baseline, faults, keepsGoodCopy, expired, leave, leftovers, months, actions, revalidation, noChart],
};
