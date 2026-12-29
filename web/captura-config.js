/* captura-config.js — painel da seção "Captura pelo iPhone", dentro da
 * Configuração. Só orquestração de DOM, como o AmazonConfig: o HTML vem do
 * CapturaConfigModel e a API é a única fonte de estado. */
(function () {
  'use strict';
  // @ts-check
  const M = /** @type {any} */ (window).CapturaConfigModel;
  const BASE = '/api/captura';
  const t = (key, values) => Locale.t('config:captura.' + key, values);

  /** @type {HTMLElement|null} */ let root = null;
  /** @type {any} */ let estado = { tokens: [], cartoes: [], pendentes: [], contas: [], atalhoUrl: '' };
  /** @type {any} */ let novoToken = null;
  let criandoToken = false;
  let busy = false;
  /** @type {AbortController|null} */ let controller = null;
  let generation = 0;
  let tokenGeneration = 0;
  /** Endpoint completo; a Configuração passa a URL pública quando existe. */
  let endpoint = `${BASE}`;

  function url() { return endpoint; }
  function feedback(message, erro) {
    const el = root?.querySelector('[data-captura-feedback]');
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('cfg-captura-error', Boolean(erro));
  }

  function draw() {
    if (!root) return;
    root.innerHTML = M.panelHtml(estado, novoToken, url())
      + `<p class="cfg-note" data-captura-feedback role="status" aria-live="polite"></p>`;
    for (const el of root.querySelectorAll('input, select, button')) {
      const botaoCriar = el.getAttribute('data-captura') === 'create-token';
      /** @type {HTMLInputElement} */ (el).disabled = busy || criandoToken || (botaoCriar && Boolean(novoToken));
    }
  }

  /** Sessão vencida (401 → /login), cancelamento e resposta obsoleta: web/lib/http.js. */
  function request(path, method = 'GET', body) {
    const gen = generation;
    return apiJson(BASE + path, { method, body, signal: controller?.signal, isCurrent: () => gen === generation, requireOk: true });
  }

  async function refresh() {
    estado = await request('/config');
  }

  async function load() {
    const gen = generation;
    busy = true;
    draw();
    let erro = false;
    try { await refresh(); }
    catch (error) { if (error.name === 'AbortError') return; erro = true; }
    finally { if (gen === generation) busy = false; }
    if (gen !== generation) return;
    draw();
    if (erro) feedback(M.errorMessage('load'), true);
  }

  /**
   * Executa uma ação e só então redesenha — desenhar antes apagaria o
   * resultado. A ação devolve a mensagem de sucesso (ou nada).
   * @param {string} chaveErro @param {() => Promise<string|void>} acao
   */
  async function run(chaveErro, acao) {
    const gen = generation;
    busy = true;
    draw();
    let mensagem = '';
    let erro = false;
    try { mensagem = (await acao()) || ''; }
    catch (error) { if (error.name !== 'AbortError') erro = true; }
    if (gen !== generation) return;
    busy = false;
    draw();
    if (erro) feedback(M.errorMessage(chaveErro), true);
    else if (mensagem) feedback(mensagem);
  }

  function copyToken() {
    const campo = /** @type {HTMLInputElement|null} */ (root?.querySelector('#cfg-captura-token'));
    if (!campo) return;
    const texto = campo.value;
    const feito = () => feedback(t('tokens.copied'));
    const falhou = () => { campo.select(); feedback(t('tokens.copyFailed'), true); };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(texto).then(feito, falhou);
    else falhou();
  }

  /** Copia a URL ou o cabeçalho do guia. O texto mora no elemento apontado por
   * `data-copy-target`; o mesmo conteúdo que o usuário vê é o que vai para a
   * área de transferência. @param {HTMLElement} botao */
  function copyValue(botao) {
    const alvo = botao.getAttribute('data-copy-target') || '';
    const elemento = alvo ? root?.querySelector(alvo) : null;
    const texto = elemento?.textContent || '';
    if (!texto) return;
    const feito = () => feedback(t('guide.copied'));
    const falhou = () => feedback(t('guide.copyFailed'), true);
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(texto).then(feito, falhou);
    else falhou();
  }

  async function criarToken() {
    if (busy || criandoToken || novoToken) return;
    const campo = /** @type {HTMLInputElement|null} */ (root?.querySelector('[data-token-label]'));
    const label = campo?.value.trim() || '';
    if (!label) { feedback(M.errorMessage('createToken'), true); return; }
    const tokenGen = tokenGeneration;
    criandoToken = true;
    draw();
    let erro = false;
    let token = null;
    try {
      // A resposta em claro sobrevive à troca de aba até a saída da página.
      const criado = await apiPost(BASE + '/tokens', { label }, { requireOk: true });
      token = { token: criado.token, label: criado.registro.label };
    } catch (error) {
      erro = error.name !== 'AbortError';
    }
    if (tokenGen !== tokenGeneration) return;
    novoToken = token;
    criandoToken = false;
    if (!root) return;
    const gen = generation;
    await load();
    if (gen !== generation) return;
    if (erro) feedback(M.errorMessage('createToken'), true);
    else root?.querySelector('#cfg-captura-token')?.scrollIntoView({ block: 'nearest' });
  }

  let revocando = false;
  async function revogar(botao) {
    if (revocando) return;
    const id = botao?.getAttribute('data-token-id');
    const label = botao?.getAttribute('data-token-label') || '';
    const pergunta = t('tokens.revokeConfirm', { label });
    revocando = true;
    let ok;
    try {
      ok = await confirmDialog({ title: t('tokens.revoke'), body: pergunta,
        confirmLabel: t('tokens.revoke'), cancelLabel: Locale.t('actions.cancel'), danger: true });
    } finally { revocando = false; }
    if (!ok) return;
    await run('revoke', async () => { await request('/tokens/revoke', 'POST', { id }); await refresh(); });
  }

  async function mapear() {
    const cartao = /** @type {HTMLInputElement|null} */ (root?.querySelector('[data-captura-card]'))?.value.trim() || '';
    const contaId = /** @type {HTMLSelectElement|null} */ (root?.querySelector('[data-captura-account]'))?.value || '';
    if (!cartao || !contaId) { feedback(M.errorMessage('mapping'), true); return; }
    await run('mapping', async () => {
      await request('/cartoes', 'POST', { cartao, contaId });
      await refresh();
      return t('cards.saved');
    });
  }

  async function removerCartao(botao) {
    const cartao = botao?.getAttribute('data-card-name') || '';
    await run('mapping', async () => {
      await request('/cartoes', 'POST', { cartao, contaId: '' });
      await refresh();
    });
  }

  async function lancar(botao) {
    const linha = botao?.closest('[data-pending-id]');
    const id = linha?.getAttribute('data-pending-id') || '';
    const contaId = /** @type {HTMLSelectElement|null} */ (linha?.querySelector('[data-pending-account]'))?.value || '';
    if (!contaId) { feedback(M.errorMessage('classify'), true); return; }
    await run('classify', async () => {
      const resultado = await request('/pendentes/lancar', 'POST', { id, contaId, mapear: true });
      await refresh();
      return resultado.resultado?.status === 'ja-importada' ? t('pending.jaImportada') : t('pending.launched');
    });
  }

  const ACOES = {
    'create-token': criarToken,
    copy: copyToken,
    'copy-value': copyValue,
    'dismiss-token': () => { novoToken = null; draw(); },
    revoke: revogar,
    map: mapear,
    'remove-card': removerCartao,
    launch: lancar,
  };

  /** @param {Event} ev */
  function onClick(ev) {
    const botao = /** @type {HTMLElement} */ (ev.target).closest('[data-captura]');
    if (!botao) return;
    const acao = ACOES[/** @type {string} */ (botao.getAttribute('data-captura'))];
    if (acao) void acao(botao);
  }

  /** @param {HTMLElement} element @param {{url?: string}} [opcoes] */
  function mount(element, opcoes = {}) {
    unmount();
    endpoint = opcoes.url || `${BASE}`;
    root = element;
    controller = new AbortController();
    root.addEventListener('click', onClick);
    draw();
    if (!criandoToken) void load();
  }

  function unmount() {
    generation++;
    controller?.abort();
    controller = null;
    busy = false;
    if (root) root.removeEventListener('click', onClick);
    root = null;
  }

  function dirty() { return criandoToken || Boolean(novoToken); }
  function reset() {
    unmount();
    tokenGeneration++;
    criandoToken = false;
    novoToken = null;
    estado = { tokens: [], cartoes: [], pendentes: [], contas: [], atalhoUrl: '' };
  }

  const api = { mount, unmount, dirty, reset };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.CapturaConfig = api;
})();
