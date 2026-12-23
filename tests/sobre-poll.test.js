'use strict';
// @ts-check
require('./_setup');

/**
 * Página Sobre (web/sobre.js) sem navegador: o poll de /api/diagnostics, que
 * não pode sobreviver ao teardown, e o que ele escreve nas linhas de e-mail.
 * Relógio falso: o intervalo do poll é 30 s e `tick` avança sem esperar.
 * A faixa de estado e o menu ⋯ (cliques, Esc, visibilidade) ficam em
 * sobre-poll-browser.test.js.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadPage } = require('./_page-vm-harness.js');

const DIAG = {
  ok: true, version: '2.135.5', uptime: 3600,
  abServerUrl: 'http://localhost:5006', syncWindows: [7, 13, 19, 22],
};

/**
 * Roda o boot.js real numa rota de entrada, sem DOM/layout: só o que ele usa
 * para publicar (ou não) a resposta do diagnóstico.
 * @param {string} rota
 */
function bootNumaRota(rota) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'boot.js'), 'utf8');
  const requests = [];
  const browser = vm.createContext({
    requests,
    URL,
    document: { querySelector: () => null, documentElement: { classList: { add() {} } } },
    location: {
      href: 'https://test.local' + rota, pathname: rota,
      replace() {}, reload() {},
    },
    history: { state: null, replaceState() {} },
    matchMedia: () => ({ matches: false }),
    localStorage: { getItem: () => null, setItem() {} },
    fetch: async url => { requests.push(url); return { status: 200, json: async () => ({}) }; },
  });
  browser.window = browser;
  vm.runInContext(src, browser);
  return browser;
}

/**
 * Sobre montável, com o PRIMEIRO /api/diagnostics preso num portão: é o que
 * deixa um poll EM VOO no momento do teardown. Os demais respondem na hora.
 * Janela abaixo de 1024px (matchMedia falso): os registros não montam.
 * @param {import('node:test').TestContext} t
 * @param {Record<string, unknown>} [diagExtra]
 * @param {number} [statusPreso] status da resposta que fica presa no portão
 * @param {{status?: number, body?: unknown, pendura?: boolean}} [ping]
 */
function montaSobre(t, diagExtra = {}, statusPreso = 200, ping = { status: 200 }) {
  const page = loadPage(t, {
    shared: true,
    html: 'web/partials/sobre.html',
    scripts: ['web/sobre-model.js', 'web/sobre.js'],
    now: '2026-08-01T12:00:00-03:00',
    globals: { initPullToRefresh: () => {} },
  });
  /** @type {(() => void) | null} */
  let soltar = null;
  let preso = false;
  page.route(async (req) => {
    if (req.url === '/api/ping') {
      if (ping.pendura) return new Promise(() => {});
      return { status: ping.status, body: ping.body ?? { ok: true } };
    }
    if (req.url === '/api/diagnostics' && !preso) {
      preso = true;
      await new Promise((resolve) => { soltar = () => resolve(undefined); });
      return { status: statusPreso, body: { ...DIAG, ...diagExtra } };
    }
    return { status: 200, body: { ...DIAG, ...diagExtra } };
  });
  const sobre = page.window.Pages.sobre;
  return {
    page,
    /** init sem esperar: o promise do poll só resolve quando o portão solta. */
    init: () => { sobre.init(page.document.body); },
    teardown: () => sobre.teardown(),
    soltar: async () => { if (soltar) soltar(); await page.settle(); },
    /** Abre os Detalhes técnicos pelo item do menu ⋯. */
    abre: async () => {
      const item = page.document.createElement('button');
      item.dataset.menu = 'detalhes';
      page.el('sb-menu').dispatch('click', { target: item });
      await page.settle();
    },
    /** @param {string} url */
    chamadas: (url) => page.requests.filter(r => r.url === url).length,
  };
}

// Diagnóstico mudo deixava a página em "—" para sempre na primeira carga, e
// nas seguintes mantinha os números velhos como se fossem atuais. O aviso
// precisa aparecer e dizer desde quando o que está na tela é válido.
test('Sobre: falha no diagnóstico fica visível, com a hora da última leitura', async (t) => {
  await t.test('primeira carga com erro diz que não conseguiu ler', async (st) => {
    const sobre = montaSobre(st, {}, 503);
    sobre.init();
    await sobre.soltar();

    const aviso = sobre.page.el('sb-diag-status');
    assert.equal(aviso.hidden, false);
    assert.match(aviso.textContent, /Não foi possível ler o estado do sistema/);
    assert.doesNotMatch(aviso.textContent, /última atualização/i,
      'sem leitura válida não há data para citar');
    assert.notEqual(sobre.page.el('sb-h-version').textContent, 'v2.135.5',
      'a resposta com erro não pode desenhar dados');
    sobre.teardown();
  });

  await t.test('depois de uma leitura válida, o erro cita quando ela foi', async (st) => {
    const sobre = montaSobre(st);
    sobre.init();
    await sobre.soltar();
    assert.equal(sobre.page.el('sb-h-version').textContent, 'v2.135.5');
    assert.equal(sobre.page.el('sb-diag-status').hidden, true);

    sobre.page.route(() => ({ status: 503, body: { ok: false } }));
    await sobre.page.tick(31000);

    const aviso = sobre.page.el('sb-diag-status');
    assert.equal(aviso.hidden, false);
    assert.match(aviso.textContent, /Não foi possível atualizar o estado do sistema/);
    assert.match(aviso.textContent, /Última atualização válida: agora mesmo/);
    assert.equal(sobre.page.el('sb-h-version').textContent, 'v2.135.5',
      'o estado antigo continua na tela, mas agora acompanhado do aviso');
    sobre.teardown();
  });
});

test('poll da página Sobre não vaza passado o teardown', async (t) => {
  await t.test('poll em voo quando a página desmonta não re-agenda', async (st) => {
    const sobre = montaSobre(st);
    sobre.init();
    sobre.teardown();
    await sobre.soltar();
    await sobre.page.tick(31000);
    assert.equal(sobre.page.requests.length, 1,
      `poll da geração morta re-agendou: ${JSON.stringify(sobre.page.requests.map(r => r.url))}`);
    assert.equal(sobre.page.el('sb-h-version').textContent, '', 'resposta da geração morta não desenha');
  });

  await t.test('erro em voo quando a página desmonta também não re-agenda', async (st) => {
    const sobre = montaSobre(st, {}, 500);
    sobre.init();
    sobre.teardown();
    await sobre.soltar();
    await sobre.page.tick(31000);
    assert.equal(sobre.page.requests.length, 1,
      `o caminho de erro re-agendou: ${JSON.stringify(sobre.page.requests.map(r => r.url))}`);
  });

  await t.test('ciclo legítimo continua: a cada 30s sai um poll', async (st) => {
    const sobre = montaSobre(st);
    sobre.init();
    await sobre.soltar();
    assert.equal(sobre.page.el('sb-h-version').textContent, 'v2.135.5', 'o poll #1 tem que ter renderizado');
    await sobre.page.tick(31000);
    const urls = JSON.stringify(sobre.page.requests.map(r => r.url));
    assert.equal(sobre.chamadas('/api/diagnostics'), 2, `o poll legítimo parou de re-agendar: ${urls}`);
    // A latência só é medida ao abrir os Detalhes técnicos, não a cada poll.
    assert.equal(sobre.chamadas('/api/ping'), 0, `a vista Início mediu sem ninguém ver: ${urls}`);
    assert.equal(sobre.chamadas('/api/health'), 0, urls);
    sobre.teardown();
  });
});

test('Sobre: medição de latência sob demanda nos Detalhes, com prazo por chamada', async (t) => {
  await t.test('abrir os Detalhes mede com /api/ping; resposta 503 ainda conta o tempo', async (st) => {
    const sobre = montaSobre(st, {}, 200, { status: 503, body: { ok: false } });
    sobre.init();
    await sobre.soltar();
    await sobre.abre();
    await sobre.page.settle();

    assert.equal(sobre.chamadas('/api/ping'), 3, 'três medidas para a mediana');
    assert.notEqual(sobre.page.el('sb-rtt').textContent, '—',
      'um servidor que respondeu com 503 continua tendo latência');
    assert.match(sobre.page.el('sb-rtt').textContent, /ms$/);
    sobre.teardown();
  });

  await t.test('chamada pendurada é abortada no prazo e não trava a página', async (st) => {
    const sobre = montaSobre(st, {}, 200, { pendura: true });
    sobre.init();
    await sobre.soltar();
    await sobre.abre();
    // Um prazo por chamada: três tentativas de 3 s.
    for (let i = 0; i < 3; i++) await sobre.page.tick(3000);
    assert.equal(sobre.chamadas('/api/ping'), 3);
    assert.equal(sobre.page.el('sb-rtt').textContent, '—');
    sobre.teardown();
  });
});

test('Sobre: primeiro render reusa o diagnóstico já pedido pelo boot', async (t) => {
  const page = loadPage(t, {
    shared: true,
    html: 'web/partials/sobre.html',
    scripts: ['web/sobre-model.js', 'web/sobre.js'],
    now: '2026-08-01T12:00:00-03:00',
    globals: { initPullToRefresh: () => {} },
  });
  // O boot.js deixou a resposta em voo antes de a página montar.
  /** @type {any} */ (page.window).ActualDiagnosticsRequest =
    Promise.resolve({ status: 200, data: DIAG });
  page.route((req) => {
    if (req.url === '/api/diagnostics') {
      return { status: 200, body: { ...DIAG, version: '9.9.9' } };
    }
    return { status: 200, body: { ok: true } };
  });
  page.window.Pages.sobre.init(page.document.body);
  await page.settle();

  assert.equal(page.el('sb-h-version').textContent, 'v2.135.5', 'usou a resposta compartilhada');
  assert.equal(page.requests.filter(r => r.url === '/api/diagnostics').length, 0,
    'pediu o mesmo diagnóstico de novo');

  // As sondagens seguintes são independentes: a resposta compartilhada já foi usada.
  await page.tick(31000);
  assert.equal(page.requests.filter(r => r.url === '/api/diagnostics').length, 1);
  assert.equal(page.el('sb-h-version').textContent, 'v9.9.9');

  page.window.Pages.sobre.teardown();
});

test('Sobre: entrar por outra rota e navegar até Sobre pede diagnóstico novo', async (t) => {
  // boot.js roda no <head> de toda página. Em outra rota ele NÃO pode deixar a
  // resposta pronta para uma navegação SPA que pode acontecer horas depois.
  const boot = bootNumaRota('/dashboard');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(boot.requests, ['/api/bootstrap']);
  assert.equal(boot.ActualDiagnosticsRequest, undefined,
    'fora da entrada /sobre o boot não compartilha o diagnóstico');

  const direto = bootNumaRota('/sobre');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(direto.requests, ['/api/diagnostics']);
  assert.ok(direto.ActualDiagnosticsRequest,
    'entrada direta em /sobre continua compartilhando a resposta do boot');

  // O roteador troca só o conteúdo e não roda o boot de novo: a página Sobre
  // monta sem resposta compartilhada e precisa buscar o diagnóstico atual.
  const page = loadPage(t, {
    shared: true,
    path: '/dashboard',
    html: 'web/partials/sobre.html',
    scripts: ['web/sobre-model.js', 'web/sobre.js'],
    now: '2026-08-01T12:00:00-03:00',
    globals: { initPullToRefresh: () => {} },
  });
  page.route((req) => {
    if (req.url === '/api/diagnostics') {
      return { status: 200, body: { ...DIAG, version: '3.0.0' } };
    }
    return { status: 200, body: { ok: true } };
  });
  await page.window.Pages.sobre.init(page.document.body);
  await page.settle();

  assert.equal(page.requests.filter(r => r.url === '/api/diagnostics').length, 1,
    'o primeiro render da navegação precisa buscar o diagnóstico');
  assert.equal(page.el('sb-h-version').textContent, 'v3.0.0',
    'não pode desenhar a resposta antiga do boot');
  page.window.Pages.sobre.teardown();
});

test('Sobre: faixa mostra pendência e falha recente do Pluggy', async (t) => {
  await t.test('primeira sonda do Actual ainda sem resultado não vira "em dia"', async (st) => {
    const sobre = montaSobre(st);
    sobre.init();
    await sobre.soltar();
    const faixa = sobre.page.el('sb-state-msg').innerHTML;
    assert.match(faixa, /Verificando conexões e rotinas/);
    assert.doesNotMatch(faixa, /Conexões e rotinas em dia/);
    sobre.teardown();
  });

  await t.test('falha do Pluggy depois do último sucesso aparece na faixa', async (st) => {
    const sobre = montaSobre(st, {
      lastPluggyImport: '2026-08-01T11:00:00-03:00',
      pluggyLastError: 'timeout',
      pluggyLastErrorAt: '2026-08-01T11:30:00-03:00',
    });
    sobre.init();
    await sobre.soltar();
    const faixa = sobre.page.el('sb-state-msg').innerHTML;
    assert.match(faixa, /1 item precisa de atenção/);
    assert.match(faixa, /Pluggy: importação falhou/);
    sobre.teardown();
  });
});

// O e-mail de Orçamento e projeção sai no dia 1 do mês, como os outros
// mensais. A seção listava 6 dos 7 e-mails: sem a linha, um envio parado
// nunca aparecia na página que existe para mostrar exatamente isso.
test('Sobre lista o e-mail de Orçamento e projeção com o semáforo mensal', async (t) => {
  const sobre = montaSobre(t, {
    lastMonthlySpending: '2026-07-01T10:12:00.000Z',
    lastBudgetForecastEmail: '2026-06-01T10:14:00.000Z',
  });
  sobre.init();
  await sobre.soltar();

  const linhas = [...sobre.page.el('sb-email-rows').innerHTML.matchAll(/class="sobre-label">([^<]*)</g)]
    .map(m => m[1].trim());
  // Os rótulos são os nomes que os próprios e-mails carregam no assunto e no
  // cabeçalho (`reportName`) — a página não inventa um segundo nome.
  assert.deepEqual(linhas, ['Agenda do dia', 'Resumo diário', 'Resumo semanal', 'Executivo mensal',
    'Plano Consciente', 'Orçado vs Realizado', 'Orçamento e projeção']);

  assert.notEqual(sobre.page.el('sb-budget').textContent, '—', 'o valor vem de lastBudgetForecastEmail');
  // 61 dias desde o último envio: dois ciclos mensais perdidos ⇒ vermelho.
  assert.equal(sobre.page.el('sb-budget-dot').className, 'sdot sdot--bad');
  assert.equal(sobre.page.el('sb-spending-dot').className, 'sdot sdot--ok', 'a linha vizinha segue independente');
  sobre.teardown();
});

// A linha "Resumo semanal" é o E-MAIL de domingo (`lastWeeklyEmail`). Ela lia
// `lastWeeklyReport`, a revisão de stdout de segunda — um e-mail semanal parado
// passava verde enquanto o daemon rodasse às segundas.
// O carimbo é ISO completo e a página exibe o dia em BRT.
test('Sobre: Resumo semanal lê o carimbo do e-mail e mostra o dia em BRT', async (t) => {
  const sobre = montaSobre(t, {
    lastWeeklyReport: '2026-06-01T10:00:00.000Z',
    lastWeeklyEmail: '2026-07-26T10:06:00.000Z',
  });
  sobre.init();
  await sobre.soltar();

  assert.match(sobre.page.el('sb-weekly').dataset.tooltip, /^26\/07 07:06$/, 'dia e hora do envio em BRT, no título');
  assert.equal(sobre.page.el('sb-weekly-dot').className, 'sdot sdot--ok', '6 dias: dentro da cadência semanal');
  sobre.teardown();
});

test('reenvio ignora resultado de outro gatilho e mostra apenas o do seu ID', async t => {
  const toasts = [];
  const page = loadPage(t, {
    scripts: [], globals: {
      _isDownloading: false, _showSyncBar() {}, _hideSyncBar() {},
      sleep: async () => {}, refreshCurrentPage: async () => {},
      _uiText: (_key, fallback) => fallback,
      showToast: (text, type) => toasts.push([type, text]),
    },
  });
  page.run({ file: 'web/app.js', from: '// ─── FETCH', to: '// ─── STATUS FORMATTING',
    contains: ['function fetchWithTimeout'] });
  page.run({ file: 'web/app.js', from: '// ─── AÇÕES GLOBAIS', to: '// Select compacto',
    contains: ['function _pollTriggerStatus', 'window.AppActions'] });
  let polls = 0;
  page.route(req => {
    if (req.method === 'POST') return { status: 200, body: { ok: true, id: 'pedido' } };
    const body = polls++ === 0
      ? { id: 'outro', active: false, lastResult: { status: 'error' } }
      : { id: 'pedido', active: false, lastResult: { status: 'ok' } };
    return { status: 200, body };
  });

  await page.window.AppActions.emailResend('weekly', 'Resumo semanal', null);

  assert.deepEqual(page.requests.map(req => req.url), [
    '/api/email-resend', '/api/trigger-status?id=pedido', '/api/trigger-status?id=pedido',
  ]);
  assert.deepEqual(toasts, [
    ['ok', 'Reenviando Resumo semanal…'],
    ['ok', 'Reenvio concluído: Resumo semanal.'],
  ]);
});
