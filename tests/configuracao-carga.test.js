'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { setImmediate: tick, setTimeout: nextTask } = require('node:timers/promises');
const { test } = require('node:test');
const { createContext, runInContext } = require('node:vm');
const ConfiguracaoModel = require('../web/configuracao-model.js');

function element() {
  const listeners = new Map();
  return {
    hidden: true, disabled: false, inert: false, innerHTML: '', textContent: '', value: '',
    getAttribute() { return null; }, setAttribute() {}, append() {}, appendChild() {},
    removeEventListener(type) { listeners.delete(type); },
    addEventListener(type, handler) { listeners.set(type, handler); },
    emit(type, event) { return listeners.get(type)?.(event); },
    querySelector() { return null; }, querySelectorAll() { return []; }, closest() { return null; },
    contains() { return false; },
    classList: { add() {}, remove() {}, toggle() {} },
  };
}

function fixture() {
  const elements = new Map();
  const requests = [];
  const confirmations = [];
  const toasts = [];
  const reloads = [];
  let refresh = () => Promise.resolve();
  let confirm = true;
  const el = id => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const { addEventListener, removeEventListener, emit } = element();
  const window = {
    ConfiguracaoModel, addEventListener, removeEventListener, emit, Pages: {},
    CapturaConfigModel: { panelHtml: (_state, token) => token?.token || '', errorMessage: key => key },
  };
  const document = { ...element(), activeElement: null, getElementById: el,
    createElement: element, createTextNode: text => text };
  const location = {
    href: 'https://example.test/configuracao', hash: '',
    reload: () => reloads.push('reload'),
    replace: url => reloads.push(url),
  };
  const context = createContext({
    window, document, location, URL, navigator: {}, AbortController, DOMException,
    mountErrorState: (aviso, message) => { aviso.textContent = message; },
    Locale: { t: (key, values) => values?.fields ? `${key} ${values.fields}` : key,
      fmt: {}, locale: 'pt-BR', sarcasmo: 'desativado', remember() {} },
    esc: value => String(value ?? ''), infoIcon: () => '',
    showToast: (...args) => toasts.push(args), clearTimeout, setTimeout,
    initPullToRefresh: (_root, handler) => { refresh = handler; },
    confirmDialog: async options => { confirmations.push(options); return confirm; },
    apiFetch: (url, options) => new Promise((resolve, reject) => requests.push({
      url, options, reject, reply: (body, status = 200) => resolve({
        status, ok: status < 300, json: async () => body,
      }),
    })),
  });
  for (const file of ['lib/page.js', 'lib/http.js', 'configuracao.js', 'captura-config.js']) {
    if (file === 'lib/http.js') {
      // apiFetch é a fronteira de rede do teste. apiJson continua real.
      const fakeFetch = context.apiFetch;
      runInContext(readFileSync(join(__dirname, '../web', file), 'utf8'), context);
      context.apiFetch = fakeFetch;
    } else {
      runInContext(readFileSync(join(__dirname, '../web', file), 'utf8'), context);
    }
  }
  const form = el('cfg-form');
  const input = {
    ...element(), type: 'text', tagName: 'INPUT', outerHTML: '',
    focus() { document.activeElement = this; },
  };
  form.contains = node => node === input;
  const find = form.querySelector;
  form.querySelector = selector => selector === '[data-path="categorias.teste"]' ? input : find(selector);
  return {
    window, document, page: window.Pages.configuracao, el, input, requests, confirmations, toasts, reloads,
    refresh: () => refresh(), setConfirm: value => { confirm = value; },
  };
}

function config(value) {
  /** @type {{id: string, tab: string, vars: {path: string, type: string, label: string, control?: string, dataSource?: string}[]}[]} */
  const schema = [{ id: 'categorias', tab: 'plano', vars: [
    { path: 'categorias.teste', type: 'ref', control: 'chip', dataSource: 'categoryList', label: 'Categoria' },
  ] }];
  return {
    ok: true, values: { categorias: { teste: value } }, secrets: {}, errors: [],
    tabs: [{ id: 'plano', label: 'Plano' }], schema,
  };
}

function responsePair(requests) {
  return {
    config: requests.filter(r => r.url === '/api/config' && !r.options).at(-1),
    sources: requests.filter(r => r.url === '/api/config/sources').at(-1),
  };
}

const SOURCES = { available: true, accounts: [], groups: [],
  categories: [{ id: 'c1', name: 'Do catálogo', group: 'Grupo' }] };

test('o catálogo entre focusout e clique em Adicionar mantém os nós do formulário', async () => {
  const f = fixture();
  const form = f.el('cfg-form');
  const init = f.page.init();
  const pending = responsePair(f.requests);
  const cfg = config('Original');
  cfg.schema[0].vars.push({ path: 'contas', type: 'accounts', dataSource: 'accountPairs', label: 'Contas' });
  pending.config.reply({ ...cfg, pendingAccounts: [{ id: 'pendente', name: 'Pendente', papelSugerido: 'corrente' }] });
  f.input.value = 'Original';
  await init;

  const html = form.innerHTML;
  assert.match(html, /data-pending-add="pendente"/);
  let formWrites = 0;
  Object.defineProperty(form, 'innerHTML', { get: () => html, set: () => { formWrites++; } });
  f.document.activeElement = null;
  form.emit('focusout', { target: f.input, relatedTarget: null });
  pending.sources.reply(SOURCES);
  await tick();
  await nextTask();
  assert.equal(formWrites, 0);
});

test('o catálogo chega durante a digitação e preserva a troca de campo e a seleção de texto', async () => {
  const f = fixture();
  const form = f.el('cfg-form');
  const destination = { ...element(), type: 'text', tagName: 'INPUT', selectionStart: 1, selectionEnd: 4 };
  const find = form.querySelector;
  form.querySelector = selector => selector === '[data-path="categorias.outro"]' ? destination : find(selector);
  form.contains = node => node === f.input || node === destination;
  const cfg = config('Original');
  cfg.schema[0].vars.push({ path: 'categorias.outro', type: 'string', label: 'Outro campo' });
  f.input.value = 'Original';
  const init = f.page.init();
  const pending = responsePair(f.requests);
  pending.config.reply(cfg);
  await init;

  const html = form.innerHTML;
  f.document.activeElement = destination;
  destination.value = 'Rascunho';
  form.emit('input', { type: 'input', target: destination });
  pending.sources.reply(SOURCES);
  await tick();
  await nextTask();
  assert.equal(f.document.activeElement, destination);
  assert.equal(destination.value, 'Rascunho');
  assert.deepEqual([destination.selectionStart, destination.selectionEnd], [1, 4]);

  form.emit('change', { type: 'change', target: destination });
  form.emit('focusout', { target: destination, relatedTarget: null });
  f.document.activeElement = null;
  await nextTask();
  assert.equal(form.innerHTML, html);
  assert.match(f.input.outerHTML, /value="Do catálogo"/);
});

for (const { type, control, inicio, fim, convertido, esperado, clique, toque } of [
  { type: 'ref', control: 'chip', inicio: 'Alu', fim: 'guel', convertido: /<select/,
    esperado: 'Aluguel' },
  { type: 'refList', control: 'chipList', inicio: 'Sal', fim: 'ário', convertido: /data-chiplist=/,
    esperado: ['Salário'] },
  { type: 'refList', control: 'pillarBoard', inicio: 'Alu', fim: 'guel', convertido: /cfg-pchip--fixos"\s+data-pcat="c1"/,
    esperado: ['Aluguel'] },
  { type: 'refList', control: 'pillarBoard', inicio: 'Alu', fim: 'guel', convertido: /cfg-pchip--fixos"\s+data-pcat="c1"/,
    esperado: ['Aluguel'], clique: true },
  { type: 'refList', control: 'pillarBoard', inicio: 'Alu', fim: 'guel', convertido: /cfg-pchip--fixos"\s+data-pcat="c1"/,
    esperado: ['Aluguel'], clique: true, toque: true },
]) {
  test(`catálogo tardio preserva o foco e o valor salvo no controle ${control} ao sair por ${toque ? 'toque' : clique ? 'clique' : 'Tab'}`, async () => {
    const f = fixture();
    const cfg = config(type === 'ref' ? 'Original' : ['Original']);
    const card = cfg.schema[0];
    const board = control === 'pillarBoard';
    const key = board ? 'fixos' : 'teste';
    Object.assign(card.vars[0], { type, control: board ? undefined : control, path: `categorias.${key}` });
    const form = f.el('cfg-form');
    const destino = element();
    const dentroDoQuadro = element();
    const root = board ? element() : f.input;
    const property = board ? 'innerHTML' : 'outerHTML';
    const selector = `[data-path="categorias.${key}"]`;
    let novoCampo = f.input;
    let htmlControle = '';
    Object.defineProperty(root, property, {
      get: () => htmlControle,
      set(html) {
        htmlControle = html;
        if (board) novoCampo = null;
        else novoCampo = {
          ...element(), type: 'text', tagName: 'INPUT', outerHTML: html,
          value: html.match(/value="([^"]+)"/)?.[1], focus: f.input.focus,
        };
      },
    });
    root.contains = node => node === f.input || (board && node === dentroDoQuadro);
    Object.assign(root, { querySelector: path => path === selector ? novoCampo : null });
    form.contains = node => node === root || node === f.input || node === destino;
    form.querySelector = path => path === selector ? novoCampo
      : path === '[data-q="categorias"] [data-pillar-content]' ? root : null;
    if (board) {
      Object.assign(card, { control });
      Object.assign(f.input, { insertAdjacentHTML() {} });
      Object.assign(cfg.values.categorias, { fixos: cfg.values.categorias.teste });
    }

    const init = f.page.init();
    const pending = responsePair(f.requests);
    pending.config.reply(cfg);
    await init;
    const htmlForm = form.innerHTML;
    f.input.focus();
    f.input.value = inicio;
    form.emit('input', { target: f.input });
    pending.sources.reply(board ? {
      ...SOURCES,
      groups: [{ id: 'g1', name: 'Grupo', isIncome: false }],
      categories: [{ id: 'c1', name: inicio + fim, group: 'Grupo' }],
    } : SOURCES);
    await tick();
    assert.equal(htmlControle, '', 'o catálogo trocou o controle em edição');

    f.input.value += fim;
    form.emit('input', { target: f.input });
    if (board) {
      f.document.activeElement = dentroDoQuadro;
      root.emit('focusout', { relatedTarget: dentroDoQuadro });
      assert.equal(htmlControle, '', 'o foco permaneceu dentro do quadro');
    }
    const pointer = { pointerId: 1, isPrimary: true, target: destino, pointerType: toque ? 'touch' : 'mouse' };
    if (toque) {
      // No toque o pointerup vem antes de mousedown/focusout; o clique só chega depois do foco.
      let clicado = false;
      destino.addEventListener('click', () => { clicado = true; });
      f.window.emit('pointerdown', pointer);
      f.window.emit('pointerup', pointer);
      await nextTask();
      f.document.activeElement = destino;
      root.emit('focusout', { relatedTarget: destino });
      assert.equal(htmlControle, '', 'o quadro trocou antes do clique do toque');
      f.window.emit('click', { target: destino });
      destino.emit('click', {});
      assert.equal(clicado, true, 'o clique não chegou ao controle abaixo do quadro');
      assert.equal(htmlControle, '', 'o quadro trocou durante o clique');
      await nextTask();
    } else {
      if (clique) f.window.emit('pointerdown', pointer);
      f.document.activeElement = destino;
      root.emit('focusout', { relatedTarget: destino });
    }
    if (clique && !toque) {
      // Crescer o quadro desloca o destino para fora das coordenadas do clique.
      let clicado = false;
      destino.addEventListener('click', () => { clicado = true; });
      await nextTask();
      const sobOPonteiro = htmlControle ? root : destino;
      f.window.emit('pointerup', { ...pointer, target: sobOPonteiro });
      if (sobOPonteiro === destino) sobOPonteiro.emit('click', {});
      assert.equal(clicado, true, 'o clique não chegou ao controle abaixo do quadro');
      assert.equal(htmlControle, '', 'o quadro trocou antes de o clique terminar');
      await nextTask();
    }
    assert.match(htmlControle, convertido);
    assert.equal(form.innerHTML, htmlForm);
    assert.equal(f.document.activeElement, destino);

    const save = f.el('cfg-save').emit('click');
    await tick();
    const put = f.requests.find(r => r.options?.method === 'PUT');
    assert.ok(put);
    assert.deepEqual(JSON.parse(put.options.body).categorias[key], esperado);
    put.reply({ ok: false }, 409);
    await save;
  });
}

test('o catálogo atualiza as opções sem interromper a edição da conta manual aberta', async () => {
  const f = fixture();
  const cfg = config('Original');
  cfg.schema[0].vars.push({ path: 'contas', type: 'accounts', dataSource: 'accountPairs', label: 'Contas' });
  const init = f.page.init();
  const pending = responsePair(f.requests);
  pending.config.reply(cfg);
  await init;

  const id = { ...element(), type: 'text', value: 'a1', defaultValue: 'a1', selectionStart: 0, selectionEnd: 2 };
  const label = { ...element(), type: 'text', value: 'Rascunho', defaultValue: '' };
  const fields = { id, rotulo: label, pluggy: element() };
  const row = {
    ...element(),
    hasAttribute: attr => attr === 'open',
    querySelector: selector => fields[selector.split('"')[1]] || null,
  };
  const list = { ...element(), querySelectorAll: () => [row] };
  const form = f.el('cfg-form');
  const find = form.querySelector;
  form.querySelector = selector => selector === '#cfg-contas' ? list : find(selector);
  f.document.activeElement = id;
  f.el('cfg-sources-warn').hidden = false;

  pending.sources.reply({ ...SOURCES, accounts: [{ id: 'a1', name: 'Conta viva' }] });
  await tick();

  assert.equal(f.el('cfg-sources-warn').hidden, true);
  assert.match(f.input.outerHTML, /value="Do catálogo"/);
  assert.equal(f.document.activeElement, id);
  assert.deepEqual([id.selectionStart, id.selectionEnd], [0, 2]);
  assert.equal(label.value, 'Rascunho');
});

test('sugestões de contas, categorias e grupos são atualizadas sem substituir o campo livre', async () => {
  const f = fixture();
  const fields = [
    ['accountList', 'Conta viva'],
    ['categoryList', 'Do catálogo'],
    ['groupList', 'Grupo vivo'],
  ].map(([dataSource, name]) => ({
    name,
    spec: { path: `opcoes.${dataSource}`, type: 'string', dataSource, label: name },
    input: { ...element(), tagName: 'INPUT', value: 'Valor fora do catálogo', options: '', insertAdjacentHTML(_where, html) { this.options = html; } },
  }));
  const form = f.el('cfg-form');
  form.querySelector = selector => fields.find(f => selector === `[data-path="${f.spec.path}"]`)?.input || null;
  const init = f.page.init();
  const pending = responsePair(f.requests);
  pending.config.reply({ ...config(''), schema: [{ id: 'opcoes', tab: 'plano', vars: fields.map(f => f.spec) }] });
  await init;
  const html = form.innerHTML;
  pending.sources.reply({ ...SOURCES, accounts: [{ id: 'a1', name: 'Conta viva' }], groups: [{ id: 'g1', name: 'Grupo vivo' }] });
  await tick();
  await nextTask();

  for (const { name, spec, input } of fields) {
    assert.equal(form.querySelector(`[data-path="${spec.path}"]`), input);
    assert.match(input.options, new RegExp(`value="${name}"`));
    assert.equal(input.value, 'Valor fora do catálogo');
  }
  assert.equal(form.innerHTML, html);
});

test('uma atualização do catálogo mantém o seletor de categoria e a escolha fora da lista', async () => {
  const f = fixture();
  f.input.tagName = 'SELECT';
  f.input.value = 'Categoria antiga';
  const init = f.page.init();
  const pending = responsePair(f.requests);
  pending.config.reply(config('Original'));
  await init;

  const form = f.el('cfg-form');
  const html = form.innerHTML;
  f.document.activeElement = f.input;
  pending.sources.reply(SOURCES);
  await tick();
  assert.equal(form.innerHTML, html);
  assert.equal(f.document.activeElement, f.input);
  assert.match(f.input.innerHTML, /value="Categoria antiga" selected/);
  assert.match(f.input.innerHTML, /value="Do catálogo"/);
});

test('a chegada do catálogo mantém o seletor múltiplo e as categorias já selecionadas', async () => {
  const f = fixture();
  const form = f.el('cfg-form');
  const select = {
    ...element(), tagName: 'SELECT',
    selectedOptions: [{ value: 'antiga', dataset: { label: 'Categoria antiga' } }],
  };
  form.querySelector = selector => selector === '[data-path="categorias.diario"]' ? select : null;
  const cfg = config('');
  cfg.schema[0].vars.push({ path: 'categorias.diario', type: 'categoryPairs', dataSource: 'categoryPairs', label: 'Categorias' });
  const init = f.page.init();
  const pending = responsePair(f.requests);
  pending.config.reply(cfg);
  await init;

  f.document.activeElement = select;
  const html = form.innerHTML;
  pending.sources.reply(SOURCES);
  await tick();
  assert.equal(form.innerHTML, html);
  assert.equal(f.document.activeElement, select);
  assert.match(select.innerHTML, /<option value="c1"[^>]*>Do catálogo/);
  assert.match(select.innerHTML, /<option value="antiga" data-label="Categoria antiga" selected>/);
});

test('o aviso acompanha indisponibilidade e recuperação mesmo durante edição', async () => {
  const f = fixture();
  f.input.value = 'Original';
  const init = f.page.init();
  const initial = responsePair(f.requests);
  initial.config.reply(config('Original'));
  initial.sources.reply(SOURCES);
  await init;
  await tick();
  const aviso = f.el('cfg-sources-warn');
  assert.equal(aviso.hidden, true);

  for (const sources of [{ available: false }, SOURCES]) {
    const refresh = f.refresh();
    const latest = responsePair(f.requests);
    assert.notEqual(latest.sources, initial.sources);
    latest.config.reply(config('Original'));
    await refresh;
    f.document.activeElement = f.input;
    latest.sources.reply(sources);
    await tick();
    await nextTask();
    assert.equal(aviso.hidden, sources.available);
    if (!sources.available) assert.equal(aviso.textContent, 'config:page.sourcesWarning');
  }
});

test('atualização automática da Configuração preserva a edição em andamento', async () => {
  const f = fixture();
  f.input.value = 'Original';
  const init = f.page.init();
  const initial = responsePair(f.requests);
  initial.config.reply(config('Original'));
  initial.sources.reply(SOURCES);
  await init;
  await tick();
  f.input.value = 'Rascunho';
  f.el('cfg-form').emit('input', { target: f.input });
  const pedidos = f.requests.length;

  await f.page.refresh();

  assert.equal(f.requests.length, pedidos);
  assert.equal(f.input.value, 'Rascunho');
  assert.deepEqual(f.confirmations, []);
});

test('atualizar durante a carga inicial mantém o rascunho e aplica o catálogo novo', async () => {
  const f = fixture();
  f.input.value = 'Original';
  const init = f.page.init();
  const initial = responsePair(f.requests);
  initial.config.reply(config('Original'));
  await init;

  const refresh = f.refresh();
  const latest = responsePair(f.requests);
  assert.notEqual(latest.sources, initial.sources);
  f.input.value = 'Rascunho';
  f.el('cfg-form').emit('input', { target: f.input });
  latest.config.reply(config('Do servidor'));
  await refresh;
  latest.sources.reply(SOURCES);
  initial.sources.reply({ available: false });
  await tick();
  await nextTask();
  assert.match(f.input.outerHTML, /value="Rascunho" selected/);
  assert.match(f.input.outerHTML, /value="Do catálogo"/);
  assert.doesNotMatch(f.el('cfg-form').innerHTML, /Do servidor/);
});

for (const { status, body, message, type } of [
  { status: 409, body: { ok: false }, message: 'config:save.syncBusy', type: 'warning' },
  { status: 400, body: { ok: false, errors: [{ path: 'categorias.teste', message: 'Inválido' }] },
    message: 'config:save.fieldErrors', type: 'error' },
  { status: 0, body: null, message: 'config:errors.saveDetail', type: 'error' },
]) {
  test(`falha no PUT (${status || 'rede'}) avisa após sair da configuração`, async () => {
    const f = fixture();
    f.input.value = 'Original';
    const init = f.page.init();
    const initial = responsePair(f.requests);
    initial.config.reply(config('Original'));
    initial.sources.reply(SOURCES);
    await init;

    f.input.value = 'Alterado';
    const save = f.el('cfg-save').emit('click');
    await tick();
    const put = f.requests.find(r => r.options?.method === 'PUT');
    assert.ok(put);
    assert.equal(await f.page.canLeave(), true);
    f.page.teardown();
    const form = f.el('cfg-form');
    const html = form.innerHTML;
    if (status) put.reply(body, status);
    else put.reject(new Error('Falha de rede'));
    await save;

    assert.deepEqual(f.toasts, [[message, type]]);
    assert.equal(form.innerHTML, html);
  });
}

for (const { restartNeeded, toast } of [
  { restartNeeded: ['daemon.interval', 'daemon.port'],
    toast: ['config:save.restart daemon.interval, daemon.port', 'warning', 6000] },
  { restartNeeded: [], toast: ['config:save.success', 'ok'] },
]) {
  test(`salvamento ${restartNeeded.length ? 'com' : 'sem'} reinício avisa após sair da configuração`, async () => {
    const f = fixture();
    f.input.value = 'Original';
    const init = f.page.init();
    const initial = responsePair(f.requests);
    initial.config.reply(config('Original'));
    initial.sources.reply(SOURCES);
    await init;

    f.input.value = 'Alterado';
    const save = f.el('cfg-save').emit('click');
    await tick();
    const put = f.requests.find(r => r.options?.method === 'PUT');
    assert.ok(put);
    assert.equal(await f.page.canLeave(), true);
    f.page.teardown();
    const form = f.el('cfg-form');
    const html = form.innerHTML;
    const requestCount = f.requests.length;
    put.reply({ ok: true, restartNeeded, locale: 'en-US' });
    await save;

    assert.deepEqual(f.toasts, [toast]);
    assert.equal(form.innerHTML, html);
    assert.equal(f.requests.length, requestCount);
    assert.deepEqual(f.reloads, []);
  });
}

test('Salvar e o formulário ficam travados até o fim da recarga', async () => {
  const f = fixture();
  f.input.value = 'Original';
  const init = f.page.init();
  const initial = responsePair(f.requests);
  initial.config.reply(config('Original'));
  initial.sources.reply({ available: false });
  await init;

  f.input.value = 'Alterado';
  const save = f.el('cfg-save').emit('click');
  await tick();
  const put = f.requests.find(r => r.options?.method === 'PUT');
  assert.ok(put);
  f.el('cfg-form').emit('input', { target: f.input });
  assert.equal(f.el('cfg-save').disabled, true);
  assert.equal(f.el('cfg-content').inert, true);
  assert.equal(f.el('cfg-reset').disabled, true);
  await f.el('cfg-save').emit('click');
  assert.equal(f.requests.filter(r => r.options?.method === 'PUT').length, 1);
  put.reply({ ok: true });
  await tick();
  assert.equal(f.el('cfg-save').disabled, true);
  assert.equal(f.el('cfg-content').inert, true);

  const reload = responsePair(f.requests);
  reload.config.reply(config('Alterado'));
  await save;
  assert.equal(f.el('cfg-content').inert, false);
  assert.equal(f.el('cfg-reset').disabled, false);
});

test('uma carga obsoleta não altera dados, erro ou DOM de outra montagem', async () => {
  const f = fixture();
  const oldInit = f.page.init();
  const old = responsePair(f.requests);
  f.page.teardown();
  const middleInit = f.page.init();
  const middle = responsePair(f.requests);
  f.page.teardown();
  const newInit = f.page.init();
  const latest = responsePair(f.requests);

  f.input.value = 'Atual';
  latest.config.reply(config('Atual'));
  latest.sources.reply({ available: false });
  await newInit;
  const html = f.el('cfg-form').innerHTML;
  assert.match(html, /value="Atual"/);

  old.config.reply(config('Obsoleto'));
  old.sources.reply({ available: false });
  middle.config.reject(new Error('erro obsoleto'));
  middle.sources.reply({ available: false });
  await Promise.all([oldInit, middleInit]);
  assert.equal(f.el('cfg-form').innerHTML, html);
  assert.equal(f.el('cfg-error').hidden, true);
});

test('a página abre com /api/config e o catálogo atualiza o seletor com o rascunho', async () => {
  const f = fixture();
  f.input.value = 'Original';
  const init = f.page.init();
  const pending = responsePair(f.requests);
  pending.config.reply(config('Original'));
  await tick();
  assert.equal(f.el('cfg-content').hidden, false);
  assert.match(f.el('cfg-form').innerHTML, /<input [^>]+value="Original"/);
  await init;

  f.input.value = 'Rascunho';
  pending.sources.reply({ available: true, accounts: [], groups: [],
    categories: [{ id: 'c1', name: 'Do catálogo', group: 'Grupo' }] });
  await tick();
  await nextTask();
  assert.match(f.input.outerHTML, /<select class="sel cfg-chipsel/);
  assert.match(f.input.outerHTML, /value="Rascunho" selected/);
  assert.match(f.input.outerHTML, /value="Do catálogo"/);
});

test('o catálogo que chega após desmontar não muda os seletores da nova montagem', async () => {
  const f = fixture();
  const first = f.page.init();
  const old = responsePair(f.requests);
  old.config.reply(config('Primeiro'));
  await first;

  f.page.teardown();
  f.input.value = 'Atual';
  const second = f.page.init();
  const latest = responsePair(f.requests);
  latest.config.reply(config('Atual'));
  latest.sources.reply({ available: false });
  await second;
  const html = f.el('cfg-form').innerHTML;
  old.sources.reply({ available: true, accounts: [], groups: [],
    categories: [{ id: 'c1', name: 'Obsoleto', group: 'Grupo' }] });
  await tick();
  await nextTask();

  assert.equal(f.el('cfg-form').innerHTML, html);
  assert.equal(f.el('cfg-sources-warn').hidden, false);
});

test('a criação e o token em claro sobrevivem à troca de aba e mantêm o aviso até dispensar', async () => {
  const f = fixture();
  const root = element();
  root.querySelector = selector => selector === '[data-token-label]' ? { value: 'Celular' } : null;
  const init = f.page.init();
  const initial = responsePair(f.requests);
  initial.config.reply(config(''));
  initial.sources.reply({ available: false });
  await init;

  const captura = f.window.CapturaConfig;
  captura.mount(root);
  f.requests.at(-1).reply({ ok: true, tokens: [] });
  await tick();
  const click = action => root.emit('click', { target: { closest: () => ({ getAttribute: () => action }) } });
  click('create-token');
  const create = f.requests.at(-1);
  assert.equal(create.url, '/api/captura/tokens');
  captura.unmount();
  assert.equal(create.options.signal?.aborted ?? false, false);
  await f.page.canLeave();
  assert.equal(f.confirmations.length, 1, 'a própria criação pendente exige aviso');

  create.reply({ ok: true, token: 'token-de-teste', registro: { label: 'Celular' } });
  await tick();
  captura.mount(root);
  f.requests.at(-1).reply({ ok: true, tokens: [] });
  await tick();
  assert.match(root.innerHTML, /token-de-teste/);
  await f.page.canLeave();
  assert.equal(f.confirmations.length, 2);
  click('dismiss-token');
  assert.equal(f.page.canLeave(), true);
  assert.doesNotMatch(root.innerHTML, /token-de-teste/);
});

for (const pending of [false, true]) {
  test(`sair da página descarta o token em claro ${pending ? 'ainda a caminho' : 'já exibido'}`, async () => {
    const f = fixture();
    const init = f.page.init();
    const initial = responsePair(f.requests);
    initial.config.reply(config(''));
    initial.sources.reply({ available: false });
    await init;

    const root = element();
    root.querySelector = selector => selector === '[data-token-label]' ? { value: 'Celular' } : null;
    const captura = f.window.CapturaConfig;
    captura.mount(root);
    f.requests.at(-1).reply({ ok: true, tokens: [] });
    await tick();
    root.emit('click', { target: { closest: () => ({ getAttribute: () => 'create-token' }) } });
    const create = f.requests.at(-1);
    const created = { ok: true, token: 'token-de-teste', registro: { label: 'Celular' } };
    assert.equal(create.url, '/api/captura/tokens');
    if (!pending) {
      create.reply(created);
      await tick();
      f.requests.at(-1).reply({ ok: true, tokens: [] });
      await tick();
      assert.match(root.innerHTML, /token-de-teste/);
    }

    f.setConfirm(false);
    assert.equal(await f.page.canLeave(), false);
    assert.equal(captura.dirty(), true);
    f.setConfirm(true);
    assert.equal(await f.page.canLeave(), true);
    assert.equal(f.confirmations.length, 2);
    f.page.teardown();
    assert.equal(captura.dirty(), false);

    const reopen = f.page.init();
    const latest = responsePair(f.requests);
    latest.config.reply(config(''));
    latest.sources.reply({ available: false });
    await reopen;
    captura.mount(root);
    if (pending) {
      create.reply(created);
      await tick();
    }
    f.requests.at(-1).reply({ ok: true, tokens: [] });
    await tick();
    assert.doesNotMatch(root.innerHTML, /token-de-teste/);
    assert.equal(f.page.canLeave(), true);
  });
}
