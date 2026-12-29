/* mcp-config.js — quadro "Assistentes externos (MCP)" dentro da Configuração.
 * Só orquestração de DOM: o HTML vem do McpConfigModel e a API de gestão é a
 * única fonte de estado. */
(function () {
  'use strict';
  // @ts-check
  const M = /** @type {any} */ (window).McpConfigModel;
  const BASE = '/api/mcp';
  const t = (key, values) => Locale.t('config:mcp.' + key, values);

  /** @type {HTMLElement|null} */ let root = null;
  let state = { status: { enabled: false, resource: null, reason: 'off' }, clients: [], entries: [] };
  let loaded = false;
  let busy = false;
  let buscandoRegistro = false;
  /** @type {AbortController|null} */ let controller = null;
  let generation = 0;

  function feedback(message, erro) {
    const el = root?.querySelector('[data-mcp-feedback]');
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('cfg-mcp-error', Boolean(erro));
  }

  /** Substitui tudo no registro menos o <summary>. @param {Element} caixa @param {string} html */
  function corpoRegistro(caixa, html) {
    for (const filho of caixa.querySelectorAll(':scope > :not(summary)')) filho.remove();
    caixa.insertAdjacentHTML('beforeend', html);
  }

  /** Troca o painel preservando o <details> do registro: recriá-lo reabriria-o por script e dispararia `toggle`. */
  function draw() {
    if (!root) return;
    const registro = loaded ? root.querySelector('[data-mcp-log]') : null;
    root.innerHTML = loaded ? M.panelHtml(state, Date.now()) : `<p class="cfg-note">${t('loading')}</p>`;
    const novo = root.querySelector('[data-mcp-log]');
    if (registro && novo) {
      corpoRegistro(registro, M.logHtml(state.entries));
      novo.replaceWith(registro);
    }
    root.insertAdjacentHTML('beforeend', '<p class="cfg-note" data-mcp-feedback role="status" aria-live="polite"></p>');
    for (const el of root.querySelectorAll('button')) /** @type {HTMLButtonElement} */ (el).disabled = busy;
  }

  /** Sessão vencida (401 → /login), cancelamento e resposta obsoleta: web/lib/http.js. */
  function request(path, method = 'GET', body) {
    const gen = generation;
    return apiJson(BASE + path, { method, body, signal: controller?.signal, isCurrent: () => gen === generation, requireOk: true });
  }

  async function refresh() {
    const [status, clients, log] = await Promise.all([request('/status'), request('/clients'), request('/log?n=50')]);
    state = { status, clients: clients.clients, entries: log.entries };
    loaded = true;
  }

  /** Desenha ao fim da ação: desenhar antes apagaria a mensagem. @param {string} chaveErro @param {() => Promise<string|void>} acao */
  async function run(chaveErro, acao) {
    busy = true;
    draw();
    let mensagem = '';
    let erro = false;
    try { mensagem = (await acao()) || ''; }
    catch (error) { if (error.name === 'AbortError') return; erro = true; }
    busy = false;
    draw();
    if (erro) feedback(M.errorMessage(chaveErro), true);
    else if (mensagem) feedback(mensagem);
  }

  let revocando = false;
  async function revogar(botao) {
    if (revocando) return;
    const clientId = botao.getAttribute('data-client-id');
    const name = botao.getAttribute('data-client-name') || '';
    const pergunta = t('clients.revokeConfirm', { name });
    revocando = true;
    let ok;
    try {
      ok = await confirmDialog({ title: t('clients.revoke'), body: pergunta,
        confirmLabel: t('clients.revoke'), cancelLabel: Locale.t('actions.cancel'), danger: true });
    } finally { revocando = false; }
    if (!ok) return;
    await run('revoke', async () => {
      await request('/clients/revoke', 'POST', { clientId });
      await refresh();
      return t('clients.revoked', { name });
    });
  }

  function copiar() {
    const texto = root?.querySelector('#cfg-mcp-url')?.textContent || '';
    if (!texto) return;
    const feito = () => feedback(t('url.copied'));
    const falhou = () => feedback(t('url.copyFailed'), true);
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(texto).then(feito, falhou);
    else falhou();
  }

  const ACOES = { revoke: revogar, copy: copiar };

  /** @param {Event} ev */
  function onClick(ev) {
    const botao = /** @type {HTMLElement} */ (ev.target).closest('[data-mcp]');
    if (!botao || busy) return;
    const acao = ACOES[/** @type {'revoke'|'copy'} */ (botao.getAttribute('data-mcp'))];
    if (acao) void acao(botao);
  }

  /** O registro cresce com o uso: busca uma vez ao abrir, sem buscas concorrentes. @param {Event} ev */
  function onToggle(ev) {
    const alvo = /** @type {HTMLDetailsElement} */ (ev.target);
    if (!alvo.matches?.('[data-mcp-log]') || !alvo.open || busy || buscandoRegistro) return;
    buscandoRegistro = true;
    void request('/log?n=50').then(log => {
      state = { ...state, entries: log.entries };
      const caixa = root?.querySelector('[data-mcp-log]');
      if (caixa) corpoRegistro(caixa, M.logHtml(state.entries));
    }, () => {})
      .finally(() => { buscandoRegistro = false; });
  }

  /** @param {HTMLElement} element */
  function mount(element) {
    unmount();
    root = element;
    controller = new AbortController();
    root.addEventListener('click', onClick);
    root.addEventListener('toggle', onToggle, true);
    draw();
    void run('load', refresh);
  }

  function unmount() {
    generation++;
    controller?.abort();
    controller = null;
    if (root) {
      root.removeEventListener('click', onClick);
      root.removeEventListener('toggle', onToggle, true);
    }
    root = null;
    busy = false;
    buscandoRegistro = false;
  }

  function reset() { unmount(); loaded = false; }

  const api = { mount, unmount, reset };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.McpConfig = api;
})();
