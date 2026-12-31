/* setup.js — página /setup: wizard de configuração inicial.
 *
 * Só orquestração de DOM, como manda a tabela de modularização: adquire refs,
 * chama o modelo (`web/setup-model.js`), chama os componentes e registra em
 * `window.Pages`. Zero cálculo, zero formatação própria.
 */
(function () {
'use strict';
// @ts-check

window.Pages = window.Pages || {};
window.Pages['setup'] = { init: initSetup, teardown: teardownSetup, refresh: _refresh };

const M = window.SetupModel;
const t = (key, values = {}) => Locale.t('setup:' + key, values);

/** @param {string} id @returns {HTMLElement} */
const _e = id => /** @type {HTMLElement} */ (document.getElementById(id));

/** @type {any} */ let _payload = null;
/** @type {any} */ let _state   = null;
/** @type {any} */ let _catalog = null;
let _step       = 1;
let _tested     = false;
let _testing    = false;
let _done       = false;
let _syncQueued = false;
let _probeErro  = '';
/** @type {{id:string,name:string}[]} */ let _budgets = [];
let _revision = 0;
/** @type {ReturnType<typeof setTimeout>|null} */ let _timer = null;
/** @type {'budgets'|'catalog'|null} */ let _pending = null;
let _active = false;
/** A pessoa já mexeu no assistente desde que ele abriu. */
let _touched = false;
/** @type {any[]} */ let _accountRows = [];
/** @type {Map<string, any>} */ let _rowsById = new Map();
/** @type {Map<string, any>} */ let _catalogById = new Map();
/** @type {string[]} */ let _missingAccounts = [];
/** @type {Record<string,string>} */ let _papelLabels = {};
/** Contas marcadas como "Não incluir": sobrevivem ao recarregar o mesmo orçamento.
 * @type {Set<string>} */ let _excludedIds = new Set();
let _lastStep = 1;
let _lastDone = false;
let _rendered = false;


const loader = createPageLoader({
  loading: () => _e('setup-loading'),
  error:   () => _e('setup-error'),
  content: () => _e('setup-content'),
});

// Papéis vêm do schema que o servidor manda (fonte única, como o editor de
// configuração); o fallback cobre payload sem schema e é o mesmo conjunto do
// default do servidor.
let PAPEIS = ['corrente', 'cartao', 'emprestimo', 'reserva', 'investimento', 'patrimonio', 'fgts', 'previdencia'];

// ─── Render ───────────────────────────────────────────────────────────────────

/** @param {string} key @param {string} label @param {string} value @param {string} placeholder
 * @param {{list?: string, describedBy?: string}} [opts] */
function _field(key, label, value, placeholder, opts = {}) {
  const listAttr = opts.list ? ` list="${opts.list}"` : '';
  const describedAttr = opts.describedBy ? ` aria-describedby="${opts.describedBy}"` : '';
  const placeholderAttr = placeholder ? ` placeholder="${esc(placeholder)}"` : '';
  return `<div class="setup-row">
    <label class="setup-lbl" for="setup-f-${key}">${esc(label)}</label>
    <input class="cfg-input" id="setup-f-${key}" data-setup-f="${key}" value="${esc(value)}"
      ${placeholderAttr} autocomplete="off"${listAttr}${describedAttr}>
  </div>`;
}

/** @param {any} conta @returns {string} */
function _contaRowHtml(conta) {
  const name = _catalogById.get(conta.id)?.name || conta.rotulo;
  return `<div class="setup-conta" data-setup-conta data-account-id="${esc(conta.id)}">
    <span class="setup-conta-name">${esc(name)}</span>
    <label class="setup-conta-role"><span class="sr-only">${esc(t('accountRole', { name }))}</span>
      <select class="cfg-input sel" data-f="papel">
        <option value="">${esc(t('exclude'))}</option>
        ${PAPEIS.map(p => `<option value="${esc(p)}"${p === conta.papel ? ' selected' : ''}>${esc(_papelLabels[p] || p)}</option>`).join('')}
      </select>
    </label>
  </div>`;
}

/** Escolhas e bloqueio temporário vêm do mesmo schema da Configuração. */
function _languageHtml() {
  const spec = (_payload.schema || []).flatMap(section => section.vars || [])
    .find(field => field.path === 'localization.locale');
  if (!spec) return '';
  const options = (spec.choices || []).map(locale =>
    `<option value="${esc(locale)}"${locale === _state.locale ? ' selected' : ''}>${esc(spec.choiceLabels?.[locale] || locale)}</option>`).join('');
  return `<div class="setup-row">
    <label class="setup-lbl" for="setup-f-locale">${esc(Locale.t('language.label'))}</label>
    <select class="cfg-input sel" id="setup-f-locale" data-setup-f="locale" aria-describedby="setup-language-help">${options}</select>
    <p class="setup-help" id="setup-language-help">${esc(t('languageHelp'))}</p>
  </div>`;
}

function _step1Html() {
  const s = _state;
  return `
    <h2 class="setup-step-title" id="setup-step-title" tabindex="-1">${esc(t('connection'))}</h2>
    <form id="setup-connection-form">
    <div class="setup-rows">
      ${_languageHtml()}
      ${_field('serverUrl', t('server'), s.serverUrl, 'http://actual:5006')}
      <p class="setup-help">${esc(t('serverHelp'))}</p>
      <div id="setup-browser-address" hidden>
        ${_field('publicUrl', Locale.t('config:schema.fields.actual.publicUrl.label'), s.publicUrl, 'http://localhost:5006')}
        <p class="setup-help">${esc(t('browserAddressHelp'))}</p>
      </div>
      <div class="setup-row">
        <label class="setup-lbl" for="setup-f-password">${esc(t('password'))}</label>
        <input class="cfg-input" type="password" id="setup-f-password" data-setup-f="password"
          value="${esc(s.password)}" placeholder="${esc(_hasSavedSecret('actual.password') ? t('keepPassword') : t('enterPassword'))}" autocomplete="current-password">
      </div>
      <div class="setup-row">
        <label class="setup-lbl" for="setup-f-apiKey">${esc(t('apiKey'))}</label>
        <input class="cfg-input" type="password" id="setup-f-apiKey" data-setup-f="apiKey"
          value="${esc(s.apiKey)}" placeholder="${esc(_hasSavedSecret('actual.apiKey') ? t('keepApiKey') : t('enterApiKey'))}"
          autocomplete="off" spellcheck="false" aria-describedby="setup-apikey-help">
      </div>
      <p class="setup-help" id="setup-apikey-help">${esc(t('apiKeyHelp'))}</p>
    </div>
    <div class="setup-test">
      <button type="submit" class="btn btn--primary" id="setup-test-btn" ${_testing || !_credentialsReady() ? 'disabled' : ''}>
        ${esc(_testing ? t('loading') : s.budgetId && _budgets.length ? t('reloadAccounts') : t('findBudgets'))}
      </button>
      <span class="setup-test-result${_tested ? ' setup-test-result--ok' : ''}" id="setup-test-result" hidden></span>
    </div>
    ${_budgets.length ? `<div class="setup-row setup-rows--top" id="setup-budget-selection">
      <label class="setup-lbl" for="setup-f-budgetId">${esc(t('chooseBudget'))}</label>
      <select class="cfg-input sel" id="setup-f-budgetId" data-setup-f="budgetId" ${_testing ? 'disabled' : ''}>
        <option value="">${esc(t('selectBudget'))}</option>
        ${_budgets.map(b => `<option value="${esc(b.id)}"${b.id === s.budgetId ? ' selected' : ''}>${esc(b.name)}</option>`).join('')}
      </select>
      <p class="setup-help text-note">${esc(t('budgetHelp'))}</p>
    </div>` : ''}</form>`;
}

/** Campo de categoria com o aviso próprio, preenchido por `_syncCategoryWarnings`. */
function _categoryFieldHtml(key, label, placeholder) {
  const id = `setup-f-${key}-warning`;
  return _field(key, label, _state[key], placeholder, { list: 'setup-cats-opts', describedBy: id })
    + `<p class="setup-note" id="${id}" hidden></p>`;
}

function _categoryProblem(key) {
  if (!M.hasRole(_state, key)) return '';
  return M.categoryProblem(M.getPath(_payload.values, 'categorias.' + key), _state[key], _catalog);
}

function _categoriesValid() {
  return !_categoryProblem('investimento') && !_categoryProblem('reserva');
}

function _syncCategoryWarnings() {
  for (const key of ['investimento', 'reserva']) {
    const note = document.getElementById(`setup-f-${key}-warning`);
    if (!note) continue;
    const field = document.getElementById('setup-f-' + key);
    if (field?.parentElement) field.parentElement.hidden = !M.hasRole(_state, key);
    const problem = _categoryProblem(key);
    const text = problem
      ? t(problem === 'stale' ? 'categoryStale' : 'categoryUnknown', { name: _state[key].trim() }) : '';
    if (note.textContent !== text) note.textContent = text;
    note.hidden = !text;
    const input = _e(`setup-f-${key}`);
    if (text) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
}

function _step2Html() {
  const s = _state;
  const nomes = M.catalogOptions(_catalog || {});
  const nota = _contasNoteText();
  // Índice por ID: cada linha do catálogo não precisa varrer as contas do estado.
  const contasPorId = new Map((s.contas || []).map(c => [c.id, c]));
  return `
    <h2 class="setup-step-title" id="setup-step-title" tabindex="-1">${esc(t('accounts'))}</h2>
    <p class="setup-hint">${esc(t('accountsHint', { budget: s.budgetName }))}</p>
    <p class="setup-help">${esc(t('accountsHelp'))}</p>
    <p class="setup-note" id="setup-accounts-note"${nota ? '' : ' hidden'}>${esc(nota)}</p>
    ${_missingAccountsNote()}
    <div class="setup-contas" id="setup-contas">
      ${(_catalog?.accounts || []).map(a => _contaRowHtml(contasPorId.get(a.id) || { id: a.id, rotulo: a.name, papel: '' })).join('')}
    </div>
    <div class="setup-rows setup-rows--top">
      ${_categoryFieldHtml('investimento', t('investmentCategory'), t('investmentExample'))}
      ${_categoryFieldHtml('reserva', t('savingsCategory'), t('savingsExample'))}
    </div>
    <datalist id="setup-cats-opts">${nomes.categories.map(n => `<option value="${esc(n)}"></option>`).join('')}</datalist>`;
}

function _missingAccountsNote() {
  if (!_missingAccounts.length) return '';
  return `<p class="setup-note">${esc(t('missingAccounts', { names: _missingAccounts.join(', ') }))}</p>`;
}

/** O passo 2 precisa dizer o que falta E quando há conta repetida num papel que
 * o schema aceita em uma só (o gate do Continuar reprova os dois casos). */
function _contasNoteText() {
  const { faltam, duplicadas } = M.contasProblemas(_state);
  return [
    faltam.length ? t('missingItems', { items: faltam.join(', ') }) : '',
    duplicadas.length ? t('multipleItems', { items: duplicadas.join(', ') }) : '',
  ].filter(Boolean).join(' ');
}

function _step3Html() {
  const linhas = M.summaryRows(_state).map(r =>
    `<div class="kv-row"><span class="kv-lbl">${esc(r.label)}</span><span class="kv-val">${esc(r.value)}</span></div>`).join('');
  // A revisão precisa listar as contas por nome — o resumo só carrega a
  // contagem, e conferir um nome em "Contas: 3" não é possível.
  const contas = (_state.contas || []).map(c =>
    `<div class="kv-row"><span class="kv-lbl">${esc(t('account'))}</span><span class="kv-val">${esc(c.rotulo || c.id)} · ${esc(_papelLabels[c.papel] || c.papel)}</span></div>`).join('');
  return `<h2 class="setup-step-title" id="setup-step-title" tabindex="-1">${esc(t('review'))}</h2>
    <p class="setup-hint">${esc(t('reviewHint'))}</p>
    <div class="setup-summary">${linhas}${contas}</div>${_missingAccountsNote()}`;
}

function _doneHtml() {
  const url = M.browserUrl(_state.publicUrl.trim()) || M.browserUrl(_state.serverUrl.trim());
  return `
    <div class="setup-done">
      <h2 id="setup-step-title" tabindex="-1">${esc(t('doneHeading'))}</h2>
      <p>${esc(t('doneBody'))}</p>
      <div class="setup-done-actions">
        <button type="button" class="btn btn--primary" id="setup-open-dashboard">${esc(t('openDashboard'))}</button>
        ${url ? `<a class="btn" href="${esc(url)}" target="_blank" rel="noopener">${esc(Locale.t('navigation:openActual'))}</a>` : ''}
        <button type="button" class="btn" id="setup-sync-now" ${_syncQueued ? 'disabled' : ''}>
          ${esc(_syncQueued ? t('syncQueued') : t('syncNow'))}
        </button>
      </div>
      <p class="setup-hint"><a href="/configuracao">${esc(t('optionalSteps'))}</a></p>
    </div>`;
}

function _syncNav() {
  const address = document.getElementById('setup-browser-address');
  const publicUrl = /** @type {HTMLInputElement|null} */ (document.getElementById('setup-f-publicUrl'));
  if (address && publicUrl) {
    address.hidden = !(_state.publicUrl || M.browserUrlSuggestion(_state.serverUrl, location.hostname));
    publicUrl.setCustomValidity(publicUrl.value.trim() && !M.browserUrl(publicUrl.value.trim()) ? t('browserAddressInvalid') : '');
  }
  const nav  = _e('setup-nav');
  const back = /** @type {HTMLButtonElement} */ (_e('setup-back'));
  const next = /** @type {HTMLButtonElement} */ (_e('setup-next'));
  if (_done) { nav.hidden = true; return; }
  const note = document.getElementById('setup-accounts-note');
  if (note) {
    const texto = _contasNoteText();
    note.textContent = texto;
    note.hidden = !texto;
  }
  _syncCategoryWarnings();
  nav.hidden = false;
  back.hidden = _step === 1;
  next.textContent = _step === 3 ? t('saveConfiguration') : t('continue');
  next.disabled = _step === 1 ? !_tested || _testing
    : _step === 2 ? M.contasSoft(_state).length > 0 || !_categoriesFilled() || !_categoriesValid()
    : false;
  _syncNextHint();
}

/** O que falta para avançar, dito junto do botão (D8): desabilitado, sozinho,
 * o Continuar não explicava por quê. O texto segue a mesma regra do gate. */
function _syncNextHint() {
  const hint = document.getElementById('setup-next-hint');
  if (!hint) return;
  const text = _step === 2 && !_categoriesFilled()
    ? t('categoriesHint')
    : _step === 2 && !_categoriesValid() ? t('categoriesInvalidHint')
    : _done || _step !== 1 ? ''
    : !_credentialsReady()
      ? t('credentialsHint')
      : _testing ? t('loadingHint')
        : !_budgets.length ? t('findHint')
          : !_state.budgetId ? t('budgetHint')
            : !_tested ? t('accountsLoadHint') : '';
  hint.textContent = text;
  hint.hidden = !text;
}

function _categoriesFilled() {
  return M.categoriesFilled(_state);
}

/** Aba da Configuração que contém o caminho do erro. */
function _tabForPath(path) {
  const modelo = window.ConfiguracaoModel;
  const onde = modelo?.fieldLocation?.(_payload?.schema || [], path);
  if (onde?.tab) return onde.tab;
  if (path === 'contas' || path.startsWith('contas[') || path.startsWith('contas.')) return 'contas';
  return '';
}

/** Erros fora do assistente (porta SMTP, limites...) com o caminho para a
 * Configuração; sem isto só o toast do save contava o que estava errado. */
function _renderExternal(errors) {
  const box = _e('setup-external');
  if (!box) return;
  const externos = M.externalErrors(errors);
  box.textContent = '';
  if (!externos.length) { box.hidden = true; return; }
  const intro = document.createElement('p');
  intro.textContent = t('externalErrors');
  const lista = document.createElement('ul');
  for (const erro of externos) {
    const item = document.createElement('li');
    const mensagem = document.createElement('span');
    mensagem.textContent = String(erro.message || erro.error || '');
    const aba = _tabForPath(erro.path);
    const link = document.createElement('a');
    link.href = '/configuracao' + (aba ? `?aba=${encodeURIComponent(aba)}` : '');
    link.textContent = t('fixInConfig');
    item.append(mensagem, ' ', link);
    lista.appendChild(item);
  }
  box.append(intro, lista);
  box.hidden = false;
}

/** Anúncio para leitor de tela do teste de conexão. O resultado visível mora no
 * card, que o re-render recria — região viva recriada junto não é anunciada. */
function _announce(text) {
  const status = document.getElementById('setup-status');
  if (status) status.textContent = text;
}

function _render() {
  const card = _e('setup-card');
  const stepChanged = _step !== _lastStep || _done !== _lastDone;
  const focused = /** @type {HTMLInputElement} */ (document.activeElement);
  const focusKey = focused?.dataset?.setupF;
  const isTextField = el => el?.type === 'password' || el?.type === 'text';
  const selection = isTextField(focused) ? focused.selectionStart : null;
  card.innerHTML = _done ? _doneHtml()
    : _step === 1 ? _step1Html()
    : _step === 2 ? _step2Html()
    : _step3Html();

  for (const li of document.querySelectorAll('#setup-steps .setup-step')) {
    const n = Number(li.getAttribute('data-step'));
    const atual = !_done && n === _step;
    li.classList.toggle('setup-step--on', atual);
    li.classList.toggle('setup-step--done', _done || n < _step);
    if (atual) li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
  }

  if (_tested) {
    const result = /** @type {HTMLElement} */ (_e('setup-test-result'));
    if (result) { result.hidden = false; result.textContent = t('connected'); }
  } else if (_probeErro) {
    // A mensagem de erro precisa sobreviver ao re-render do finally — o
    // innerHTML recria o span limpo, e o texto moraria na troca.
    const result = /** @type {HTMLElement} */ (_e('setup-test-result'));
    if (result) { result.hidden = false; result.textContent = _probeErro; }
  }
  _syncNav();
  // Trocar de passo leva o foco ao título do passo novo: o botão que tinha o
  // foco pode sumir (Voltar no passo 1) ou ficar desabilitado (gate do 2).
  if (_rendered && stepChanged) document.getElementById('setup-step-title')?.focus();
  // O re-render recria os campos: o foco e o cursor voltam para onde estavam.
  const target = focusKey
    && /** @type {HTMLInputElement} */ (card.querySelector(`[data-setup-f="${focusKey}"]`));
  if (target && !target.disabled) {
    target.focus();
    if (selection !== null && isTextField(target)) target.setSelectionRange(selection, selection);
  }
  _lastStep = _step;
  _lastDone = _done;
  _rendered = true;
}

// ─── Leitura do formulário ────────────────────────────────────────────────────

function _readFields() {
  for (const key of ['locale', 'serverUrl', 'publicUrl', 'password', 'apiKey', 'budgetId', 'budgetName', 'investimento', 'reserva']) {
    const el = document.querySelector(`[data-setup-f="${key}"]`);
    if (el) _state[key] = /** @type {HTMLInputElement} */ (el).value;
  }
}

/** Índices por ID: reler uma linha não pode varrer contas e catálogo inteiros. */
function _indexContas() {
  _rowsById = new Map(_accountRows.map(c => [c.id, c]));
  _catalogById = new Map((_catalog?.accounts || []).map(a => [a.id, a]));
}

/** @param {string} id @returns {string} */
function _rotuloConta(id) {
  return _rowsById.get(id)?.rotulo || _catalogById.get(id)?.name || id;
}

function _readContas() {
  return Array.from(document.querySelectorAll('[data-setup-conta]')).map(row => {
    const id = row.getAttribute('data-account-id') || '';
    return { id, rotulo: _rotuloConta(id),
      papel: /** @type {HTMLSelectElement} */ (row.querySelector('[data-f="papel"]')).value };
  }).filter(c => c.papel);
}

/** Só a linha cujo seletor mudou é relida: digitar categoria não mexe no papel. */
function _readContaPapel(row) {
  const id = row.getAttribute('data-account-id') || '';
  const papel = /** @type {HTMLSelectElement} */ (row.querySelector('[data-f="papel"]')).value;
  if (!papel) {
    _excludedIds.add(id);
    _state.contas = _state.contas.filter(c => c.id !== id);
    return;
  }
  _excludedIds.delete(id);
  const conta = { id, rotulo: _rotuloConta(id), papel };
  _state.contas = _state.contas.some(c => c.id === id)
    ? _state.contas.map(c => (c.id === id ? conta : c))
    : [..._state.contas, conta];
}

// ─── Ações ────────────────────────────────────────────────────────────────────

/** @param {'actual.password'|'actual.apiKey'} path */
function _hasSavedSecret(path) {
  return Boolean(_payload?.secrets?.[path])
    && _state.serverUrl.trim() === (_payload.values.actual?.serverUrl || '').trim();
}

function _credentialsReady() {
  return M.credentialsFilled(_state, _hasSavedSecret('actual.password') || _hasSavedSecret('actual.apiKey'));
}

function _schedule(action) {
  _pending = action;
  if (_timer) clearTimeout(_timer);
  if (_credentialsReady()) _timer = setTimeout(() => _onTest(), 600);
}

async function _onTest() {
  if (_testing || !_active || !_credentialsReady()) return;
  const action = _pending || 'budgets';
  _pending = null;
  const revision = _revision;
  const budgetId = action === 'catalog' ? _state.budgetId : '';
  _testing = true;
  _tested = false;
  _probeErro = '';
  _render();
  _announce(action === 'budgets' ? t('findingBudgets') : t('loadingAccounts'));
  try {
    const r = await apiFetch('/api/setup/test-connection', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverUrl: _state.serverUrl, password: _state.password, apiKey: _state.apiKey, budgetId,
      }),
    });
    if (!r) return;
    const data = await r.json();
    if (!_active || revision !== _revision) return;
    if (!r.ok || !data.ok) {
      _probeErro = String(data.error || t('connectionFailed'));
    }
    else if (action === 'budgets') _applyBudgets(data.budgets || []);
    else _applyCatalog(data.catalog);
  } catch (e) {
    if (_active && revision === _revision) _probeErro = String(e.message || e);
  } finally {
    _testing = false;
    if (_active) {
      _render();
      _announce(_tested ? t('connected') : _probeErro || t('chooseBudgetHint'));
      if (_pending) _schedule(_pending);
    }
  }
}

/** Lista de orçamentos do servidor; o já gravado é reescolhido sozinho. @param {any[]} budgets */
function _applyBudgets(budgets) {
  _budgets = budgets;
  if (!_budgets.length) {
    _probeErro = t('noBudgets');
  }
  const saved = _budgets.find(b => b.id === _state.budgetId
    || (!_state.budgetId && b.name === _state.budgetName));
  _state.budgetId = saved?.id || '';
  _state.budgetName = saved?.name || '';
  if (saved) _pending = 'catalog';
}

/** Contas do orçamento escolhido; conta gravada que sumiu dele é avisada. @param {any} catalog */
function _applyCatalog(catalog) {
  if (!catalog?.accounts?.length) {
    _probeErro = t('noAccounts');
    return;
  }
  _catalog = catalog;
  // Índices por ID: nem as contas salvas nem as exclusões custam uma varredura
  // do catálogo por conta.
  const catalogIds = new Set(catalog.accounts.map(a => a.id));
  _missingAccounts = _state.contas
    .filter(c => !catalogIds.has(c.id))
    .map(c => c.rotulo);
  _accountRows = M.catalogContas(catalog, _state.contas, _excludedIds);
  _state.contas = _accountRows.map(c => ({ ...c }));
  _indexContas();
  _tested = true;
}

async function _onSave() {
  const values = M.buildDoc(_payload, _state, _payload.keepSentinel, _catalog);
  const resumo = document.createElement('div');
  const list = document.createElement('ul');
  list.className = 'cfg-diff';
  for (const row of M.summaryRows(_state)) {
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.className = 'cfg-diff-lbl';
    label.textContent = row.label;
    const value = document.createElement('span');
    value.className = 'cfg-diff-para';
    value.textContent = row.value;
    item.append(label, value);
    list.appendChild(item);
  }
  resumo.appendChild(list);
  if (_missingAccounts.length) {
    const note = document.createElement('p');
    note.className = 'setup-note';
    note.textContent = t('missingAccounts', { names: _missingAccounts.join(', ') });
    resumo.appendChild(note);
  }
  const ok = await confirmDialog({
    title: t('confirmSave'), body: resumo, confirmLabel: Locale.t('actions.save'), cancelLabel: Locale.t('actions.cancel'),
  });
  if (!ok) return;
  try {
    const r = await apiFetch('/api/setup/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: _payload.version, values }),
    });
    if (!r) return;
    const data = await r.json();
    if (data?.code === 'conflict') { _showConflict(data.error); return; }
    if (!r.ok || !data.ok) {
      // O 400 de validação manda errors:[{path,message}] — não há campo
      // `error` nesse corpo. As mensagens são o que o usuário pode consertar.
      const msgs = Array.isArray(data && data.errors) && data.errors.length
        ? data.errors.map(e => e.message).join(' ')
        : ((data && data.error) || t('checkFields'));
      // Campos fora do assistente ganham o link para a Configuração; o toast
      // sozinho não dizia onde corrigir.
      _renderExternal((data && data.errors) || []);
      const externos = _e('setup-external');
      if (!externos.hidden) externos.focus();
      showToast(t('saveFailed', { detail: msgs }), 'error');
      return;
    }
    const locale = data.locale || values.localization?.locale || Locale.locale;
    Locale.remember(locale);
    if (locale !== Locale.locale) { location.reload(); return; }
    _done = true;
    _e('setup-note').hidden = true;
    _render();
  } catch (e) {
    showToast(t('saveFailed', { detail: e && e.message ? e.message : e }), 'error');
  }
}

/** Outra aba gravou antes: o aviso fica na tela até o usuário recarregar. */
function _showConflict(message) {
  const box = _e('setup-conflict');
  const text = document.createElement('p');
  text.textContent = message;
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.className = 'btn';
  reload.textContent = t('save.reload');
  reload.addEventListener('click', () => location.reload());
  box.replaceChildren(text, reload);
  box.hidden = false;
  box.focus();
}

async function _onSyncNow() {
  _syncQueued = true;
  _render();
  try {
    const r = await apiFetch('/api/force-sync', { method: 'POST' });
    if (!r) return;
    if (!r.ok) {
      // O rótulo "enfileirada" só pode ficar de pé com resposta boa — senão o
      // botão mente. Devolve o estado utilizável, igual ao caminho de exceção.
      _syncQueued = false;
      _render();
      showToast(t('syncFailed'), 'error');
      return;
    }
    showToast(t('syncQueued'), 'ok');
  } catch {
    _syncQueued = false;
    _render();
    showToast(t('syncFailed'), 'error');
  }
}

// ─── Eventos ──────────────────────────────────────────────────────────────────

/** @param {Event} ev */
function _onCardInput(ev) {
  _touched = true;
  const alvo = /** @type {HTMLElement} */ (ev.target);
  const field = alvo.dataset.setupF;
  if (field) {
    _readFields();
    if (field === 'serverUrl') {
      const input = /** @type {HTMLInputElement} */ (_e('setup-f-publicUrl'));
      if (!_state.publicUrlEdited && !_payload.values.actual?.publicUrl) {
        input.value = _state.publicUrl = M.browserUrlSuggestion(_state.serverUrl, location.hostname);
      }
    }
    if (field === 'publicUrl') _state.publicUrlEdited = true;
    if (field === 'serverUrl' || field === 'password' || field === 'apiKey') _onCredentialsChanged();
    else if (field === 'budgetId') _onBudgetChosen();
  } else if (alvo.matches('[data-f="papel"]')) {
    const row = alvo.closest('[data-setup-conta]');
    if (row) _readContaPapel(row);
  }
  const btn = /** @type {HTMLButtonElement|null} */ (document.getElementById('setup-test-btn'));
  if (btn) btn.disabled = _testing || !_credentialsReady();
  _syncNav();
}

/** Outro servidor ou senha invalida orçamentos e contas já carregados. */
function _onCredentialsChanged() {
  _revision++;
  _tested = false;
  _budgets = [];
  _catalog = null;
  _accountRows = [];
  _indexContas();
  _missingAccounts = [];
  _excludedIds = new Set();
  _state.budgetId = '';
  _state.budgetName = '';
  document.getElementById('setup-budget-selection')?.remove();
  _cancelScheduled();
}

/** Escolher o orçamento carrega as contas dele; outro orçamento começa sem contas. */
function _onBudgetChosen() {
  _revision++;
  _tested = false;
  _catalog = null;
  _accountRows = [];
  _indexContas();
  _missingAccounts = [];
  _state.budgetName = _budgets.find(b => b.id === _state.budgetId)?.name || '';
  const existing = _payload.values.actual || {};
  const sameBudget = existing.budgetId
    ? _state.budgetId === existing.budgetId
    : _state.budgetName === existing.budgetName;
  if (!sameBudget || _state.serverUrl.trim() !== (existing.serverUrl || '').trim()) {
    _state.contas = [];
    _excludedIds = new Set();
    _state.investimento = '';
    _state.reserva = '';
  }
  if (_state.budgetId) _schedule('catalog');
  else _cancelScheduled();
}

function _cancelScheduled() {
  _pending = null;
  if (_timer) clearTimeout(_timer);
}

/** Conectar somente por envio explícito, por botão ou Enter. @param {Event} ev */
function _onConnectionSubmit(ev) {
  ev.preventDefault();
  _touched = true;
  _readFields();
  if (_testing || !_credentialsReady()) return;
  if (_timer) clearTimeout(_timer);
  _pending = _state.budgetId && _budgets.length ? 'catalog' : 'budgets';
  _onTest();
}

/** @param {Event} ev */
function _onCardClick(ev) {
  const alvo = /** @type {HTMLElement} */ (ev.target);
  // Os botões da tela de sucesso moram no CARD, não na nav — quem escuta
  // clique neles é o card; a nav só ouve os próprios botões.
  if (alvo.closest('#setup-open-dashboard')) { location.replace('/'); return; }
  if (alvo.closest('#setup-sync-now')) { _onSyncNow(); }
}

/** @param {Event} ev */
function _onNavClick(ev) {
  _touched = true;
  const alvo = /** @type {HTMLElement} */ (ev.target);
  if (alvo.id === 'setup-back' && _step > 1) { _step -= 1; _render(); return; }
  if (alvo.id === 'setup-next') {
    if (_step === 1) {
      const address = /** @type {HTMLInputElement|null} */ (document.getElementById('setup-f-publicUrl'));
      if (!_tested || _testing || address?.reportValidity() === false) return;
      _step = 2; _render(); return;
    }
    if (_step === 2) { _state.contas = _readContas(); _step = 3; _render(); return; }
    _onSave();
    return;
  }
}

// ─── Carga ────────────────────────────────────────────────────────────────────

/** @param {{background?: boolean}} [options] releitura de um assistente já montado */
async function _load({ background = false } = {}) {
  const revision = _revision;
  const cfg = await apiFetch('/api/setup/config').then(r => r ? r.json() : { ok: false });
  // A pessoa pode ter saído ou começado a mexer com a releitura em voo.
  if (background && (revision !== _revision || _touched)) return;
  if (!cfg.ok) throw new Error(cfg.error || t('loadFailed'));

  if (cfg.localization && !cfg.localization.firstAccess) Locale.remember(cfg.localization.locale);
  _payload = cfg;
  _state   = M.initialState(cfg);
  _state.publicUrl ||= M.browserUrlSuggestion(_state.serverUrl, location.hostname);
  _done    = !cfg.setupNeeded;

  // Papéis vêm do schema do servidor — mesma fonte do editor de configuração.
  // Sem schema (payload de teste, config antiga) o fallback do módulo vale.
  const specContas = (cfg?.schema || []).flatMap(s => s.vars)
    .find(v => v.type === 'accounts');
  const papeisSchema = specContas?.rowVars?.find(r => r.path === 'papel')?.choices;
  if (Array.isArray(papeisSchema) && papeisSchema.length) PAPEIS = papeisSchema;
  _papelLabels = Object.fromEntries(PAPEIS.map(role => [role, t('roles.' + role)]));

  // Erro do ARQUIVO (ilegível/JSON inválido) aparece no passo 1 — é acionável.
  // Arquivo ausente não: é este assistente que o cria.
  const erroArquivo = (cfg.errors || []).find(e => !e.path && e.code !== 'missing');
  const linhasInvalidas = M.invalidAccountRows(cfg.values);
  const avisos = [
    erroArquivo ? String(erroArquivo.message || '') : '',
    linhasInvalidas.length
      ? t('invalidAccountRows', { rows: linhasInvalidas.join(', ') })
      : '',
  ].filter(Boolean);
  if (avisos.length) {
    const nota = _e('setup-note');
    nota.hidden = false;
    nota.textContent = avisos.join(' ');
  }
  _renderExternal(cfg.errors || []);

  _render();
}

/** Releitura em segundo plano: assistente já preenchido não volta ao que veio do servidor. */
function _refresh() {
  if (_touched) return Promise.resolve();
  // Falha aqui não derruba a tela já montada: o banner de conexão avisa.
  return _load({ background: true }).catch(error => console.warn('setup: releitura falhou', error));
}

function initSetup() {
  _active = true;
  _touched = false;
  _revision++;
  _step = 1; _tested = false; _budgets = []; _catalog = null; _probeErro = '';
  _pending = null; _missingAccounts = []; _excludedIds = new Set();
  _lastStep = 1; _lastDone = false; _rendered = false;
  const card = _e('setup-card');
  card.addEventListener('submit', _onConnectionSubmit);
  card.addEventListener('input', _onCardInput);
  card.addEventListener('click', _onCardClick);
  _e('setup-nav').addEventListener('click', _onNavClick);

  return _loadAndReveal();
}

function _loadAndReveal() {
  const token = loader.token();
  _e('setup-error').hidden = true;
  return _load()
    .then(() => {
      if (loader.isCurrent(token)) {
        revealContent({ loading: _e('setup-loading'), content: _e('setup-content') });
      }
    })
    .catch(err => {
      if (!loader.isCurrent(token)) return;
      loader.fail(String(err && err.message ? err.message : err), () => {
        _e('setup-loading').hidden = false;
        void _loadAndReveal();
      });
    });
}

function teardownSetup() {
  _active = false;
  _revision++;
  if (_timer) clearTimeout(_timer);
  _pending = null;
  const card = document.getElementById('setup-card');
  card?.removeEventListener('submit', _onConnectionSubmit);
  card?.removeEventListener('input', _onCardInput);
  card?.removeEventListener('click', _onCardClick);
  document.getElementById('setup-nav')?.removeEventListener('click', _onNavClick);
}
}());
