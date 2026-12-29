/* holerite.js — página Holerite: o último importado, o histórico por competência
 * e o diálogo de importação (PDF → prévia → aplicar). Só DOM: números de
 * /api/holerite, textos e grupos de HoleriteModel. Depende de app.js. */
(function () {
'use strict';
// @ts-check

/* global openStatementDialog, statementErrorHtml, createPageLoader, revealContent, initTooltip, mountMonthChrome, todayMonth, getViewMonth, cachedFetch,
   HoleriteModel, mountPageHead, esc, showToast, invalidateFinancialCache */

window.Pages = window.Pages || {};

const context = /** @type {any} */ (globalThis).Locale;
const HoleriteModel = globalThis.HoleriteModel;
const Model = HoleriteModel.createForLocale(context);
const PAYSLIP_NATURES = HoleriteModel.PAYSLIP_NATURES;
const tr = (key, params = {}) => context.t('holerite:' + key, params);
const tx = (key, params = {}) => esc(tr(key, params));

/** @type {HTMLElement|null} */ let holLoading = null;
/** @type {HTMLElement|null} */ let holError   = null;
/** @type {HTMLElement|null} */ let holContent = null;
/** @type {HTMLElement|null} */ let holEmpty   = null;
/** @type {HTMLElement|null} */ let holHistory = null;
/** @type {HTMLElement|null} */ let holHistorySection = null;
/** @type {HTMLElement|null} */ let holSavings = null;
/** @type {HTMLElement|null} */ let holSavingsSection = null;
/** @type {HTMLElement|null} */ let holIrpfSection = null;
/** @type {HTMLElement|null} */ let holIrpf = null;
/** @type {HTMLDivElement|null} */ let holMonth = null;
/** @type {HTMLDivElement|null} */ let holActions = null;
/** @type {HTMLDivElement|null} */ let holRubricsView = null;
/** @type {number|null} */ let irpfYear = null;
/** @type {Record<string, HTMLElement|null>} */ const holSections = {};
/** @typedef {import('./data-contract').DataSuccess<'/api/holerite'>} HoleriteData */
/** @type {HoleriteData|null} */ let pageData = null;
/** Competência e tipo escolhidos no cabeçalho. Estado da página, não o mês global do app.
 * @type {{month: string|null, type: string|null}} */
const selection = { month: null, type: null };
/** Mês lembrado das outras páginas, pedido na abertura; resolvido contra as competências no
 * primeiro carregamento e então zerado, para não sobrescrever a escolha do usuário. @type {string|null} */
let openingMonth = null;
/** Vista do gráfico da cascata: por rubrica (padrão) ou por natureza (o antigo raio-x). @type {'rubric'|'nature'} */
let chartView = 'rubric';
/** Navegação de mês padrão (month-nav, swipe, pull-to-refresh), montada em `#hol-nav-mount`.
 * @type {{render: (month: string) => void, destroy: () => void}|null} */
let monthChrome = null;
const SECTION_IDS = ['rubrics', 'conference', 'natures', 'banks'];
// Seções recolhíveis: o estado aberto/fechado de cada uma fica neste aparelho (web/dobras.js, chaves
// `holerite.<seção>`). A chave antiga `actualplus-holerite-secoes` é copiada na primeira leitura.
const FOLD_NAMES = ['conference', 'irpf', 'history', 'adjust', 'irpfCalc'];
const FOLD_LEGACY_KEY = 'actualplus-holerite-secoes';
/** Último estado conhecido de cada `<details>`: separa o clique do usuário da abertura feita pelo código.
 * @type {Map<string, boolean>} */ const foldKnown = new Map();
/** Condição de abertura automática vigente em cada seção (holerite e estado), `null` sem ela.
 * @type {Map<string, string|null>} */ const foldAutoKey = new Map();
/** Condição que o usuário fechou à mão depois de aberta pelo código: não reabre por ela. @type {Map<string, string>} */
const foldAutoDismissed = new Map();
let foldsApplied = false;

let _canDeposit = false;

/** Botão que abre os lançamentos do holerite nas contas FGTS e previdência (só com conta com o papel).
 * @param {string} month AAAA-MM */
const _depositsButton = month => (_canDeposit
  ? `<button type="button" class="btn btn--ghost" data-deposits="${esc(month)}">${tx('savings.deposits')}</button>` : '');

// ─── PÁGINA ─────────────────────────────────────────────────────────────────

/** Linha de contexto do cabeçalho: valores em `<b class="prv">`, partes separadas por " · ".
 * O status do crédito não é dinheiro: vai em `<b>` sem `.prv`.
 * @param {any[]} parts */
function _headCtxHtml(parts) {
  return parts.map(/** @param {any} p */ p => (p.label ? esc(p.label) + ' ' : '')
    + `<b${p.money ? ' class="prv"' : ''}>${esc(p.value)}</b>` + (p.suffix ? ' ' + esc(p.suffix) : '')).join(' · ');
}

const RAISE_SEEN_PREFIX = 'actualplus.holerite.aumento.';
const RAISE_CONFETTI = 10;

/** Marca a competência como vista e diz se esta é a primeira abertura neste aparelho. Sem armazenamento
 * não há como saber, então o selo fica parado. @param {string} month */
function _firstRaiseOpening(month) {
  try {
    const key = RAISE_SEEN_PREFIX + month;
    if (localStorage.getItem(key)) return false;
    localStorage.setItem(key, '1');
    return true;
  } catch { return false; }
}

/** Selo dourado do cabeçalho; brilho e confete só na primeira abertura (`play`). O confete é decorativo
 * e posicionado sobre o selo, sem ocupar espaço. @param {any} raise @param {boolean} play */
function _raiseBadgeHtml(raise, play) {
  const confetti = play ? `<span class="hol-raise-confetti" aria-hidden="true">${'<i></i>'.repeat(RAISE_CONFETTI)}</span>` : '';
  return `<span class="hol-raise-wrap"><span class="hol-raise${play ? ' hol-raise--play' : ''}" data-raise="${esc(raise.month)}"`
    + ` role="img" tabindex="0" data-tooltip="${esc(raise.tooltip)}" aria-label="${esc(raise.tooltip)}">${esc(raise.label)}</span>${confetti}</span>`;
}

/** Selo de aumento, abas de tipo e Importar, ao lado da navegação de mês padrão.
 * As abas só aparecem com mais de um tipo. O selo de aumento abre o grupo, antes de Importar.
 * @param {any} types @param {any} raise @param {boolean} play */
function _actionsHtml(types, raise, play) {
  const tabs = types && types.types.length > 1
    ? `<div class="hol-head-types" role="group" aria-label="${esc(tr('payslip.type'))}">`
      + types.types.map(/** @param {any} o */ o => `<button type="button" class="viewtab" data-head-type="${esc(o.key)}"`
        + ` aria-pressed="${o.selected}">${esc(o.tab ?? o.label)}</button>`).join('') + `</div>` : '';
  return `${raise ? _raiseBadgeHtml(raise, play) : ''}${tabs}`
    + `<button type="button" class="btn btn--ghost hol-import" data-payslip-upload aria-label="${esc(tr('payslip.action'))}">`
    + `<span class="hol-import-icon" aria-hidden="true">+</span> <span class="hol-import-label">${esc(tr('page.import'))}</span></button>`;
}

/** Competências com holerite: o month-nav só navega entre elas. @returns {string[]} */
function _availableMonths() {
  return (Model.competenceNav(pageData)?.months ?? []).map(/** @param {any} m */ m => m.value);
}

/** Troca a competência (e volta ao tipo padrão) pela navegação de mês padrão. @param {string} month */
function _selectMonth(month) {
  if (!_availableMonths().includes(month)) return;
  selection.month = month;
  selection.type = null;
  _renderPage();
}

/** Cabeçalho: competência, tipo e Importar à esquerda; líquido da seleção à direita, com a variação
 * e o crédito no contexto. Sem holerite, o cabeçalho volta a ser a descrição da página.
 * @param {any} nav @param {any} types @param {any} head */
function _renderHead(nav, types, head) {
  const el = document.getElementById('hol-head');
  if (!el || !holMonth || !holActions) return;
  holMonth.hidden = !head;
  if (!head) {
    const r = el.querySelector('.phead-r');
    const c = /** @type {HTMLElement|null} */ (el.querySelector('.phead-ctx'));
    if (r) r.innerHTML = '';
    if (c) { c.textContent = tr('page.desc'); c.hidden = false; }
    return;
  }
  const raise = Model.raiseView(pageData, nav.month);
  monthChrome?.render(nav.month);
  holActions.innerHTML = _actionsHtml(types, raise, Boolean(raise) && _firstRaiseOpening(nav.month));
  prepareTooltipTargets(holMonth);
  mountPageHead(el, { label: head.label, value: head.value, tooltip: head.tooltip,
    ctxHtml: _headCtxHtml(head.parts), judgment: null });
  prepareTooltipTargets(el);
}

/** Devolve o foco ao controle da competência depois de uma troca (o cabeçalho é remontado). */
function _focusNav() {
  const label = /** @type {HTMLElement|null} */ (holMonth?.querySelector('.month-label') ?? null);
  label?.focus();
}

/** @param {any} view */
function _savingsHtml(view) {
  if (view.empty) {
    // Sem poupança ainda pode haver lançamento anterior a estornar: a conta configurada mantém a
    // ação visível (a prévia não grava nada e só oferece o que existe no plano).
    const button = _depositsButton(view.month);
    return `<div class="card hol-savings" data-savings><p class="hol-note">${esc(view.emptyNote)}</p>`
      + (button ? `<div class="hol-savings-foot">${button}</div>` : '') + `</div>`;
  }
  const segments = view.segments.map(/** @param {any} s */ s =>
    `<span class="hol-seg hol-tone--${s.tone}" data-savings-segment="${esc(s.key)}" style="width:${s.width.toFixed(3)}%"></span>`).join('');
  const legend = view.segments.map(/** @param {any} s */ s =>
    `<li><span class="hol-dot hol-tone--${s.tone}" aria-hidden="true"></span><span>${esc(s.label)}</span>`
    + `<strong class="prv">${esc(s.value)}</strong><span class="hol-share">${esc(s.share)}</span></li>`).join('');
  const balance = view.fgtsBalance ? `<span data-savings-fgts data-tooltip="${esc(view.fgtsBalanceTip)}" tabindex="0">${esc(view.fgtsBalance)}</span>` : '';
  const button = _depositsButton(view.month);
  const foot = balance || button ? `<div class="hol-savings-foot">${balance}${button}</div>` : '';
  return `<div class="card hol-savings" data-savings>`
    + `<div class="hol-savings-top"><span class="hol-note">${esc(view.note)}</span><b class="prv">${esc(view.total)}</b></div>`
    + `<div class="hol-bar" role="img" aria-label="${esc(view.chart)}">${segments}</div>`
    + `<ul class="hol-legend">${legend}</ul>${foot}</div>`;
}

/** Selo compacto e parado da linha do histórico. @param {any} raise */
function _raiseCompactHtml(raise) {
  return raise ? ` <span class="hol-raise hol-raise--compact" data-raise-history="${esc(raise.month)}" role="img" tabindex="0"`
    + ` data-tooltip="${esc(raise.tooltip)}" aria-label="${esc(raise.tooltip)}">${esc(raise.compact)}</span>` : '';
}

/** @param {any} view */
function _historyHtml(view) {
  const rows = view.rows.map(/** @param {any} row */ row =>
    `<tr data-payslip-history="${esc(row.key)}" data-payslip-month="${esc(row.month)}" data-payslip-type="${esc(row.typeKey)}"`
    + ` data-selected="${row.selected}" tabindex="0" aria-current="${row.selected}">`
    + `<td class="hol-hist-name">${row.selected ? '<span class="hol-dot" aria-hidden="true"></span>' : ''}${esc(row.label)}${_raiseCompactHtml(row.raise)}</td>`
    + `<td class="prv">${esc(row.net)}</td><td class="prv">${esc(row.savings)}</td></tr>`).join('');
  return `<table class="hol-hist" aria-label="${esc(tr('page.history'))}">`
    + `<thead><tr><th scope="col">${esc(tr('payslip.competence'))}</th>`
    + `<th scope="col" data-tooltip="${esc(tr('page.netTip'))}">${esc(tr('page.net'))}</th>`
    + `<th scope="col" data-tooltip="${esc(tr('page.savingsColumnTip'))}">${esc(tr('page.savingsColumn'))}</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function _emptyHtml() {
  return `<div class="card hol-empty" data-payslip-empty>`
    + `<p>${tx('page.empty')}</p>`
    + `<button type="button" class="btn btn--primary" data-payslip-upload>${tx('payslip.action')}</button>`
    + `</div>`;
}

/** Linha do cálculo do imposto: o subtotal e o saldo reaproveitam o estilo da cascata.
 * @param {any} r */
function _irpfRowHtml(r) {
  const kind = r.kind === 'subtotal' ? ' hol-irpf-row--subtotal hol-wf-row--gross'
    : r.kind === 'net' ? ' hol-irpf-row--net hol-wf-row--net' : '';
  return `<div class="hol-irpf-row${kind}" data-irpf-row="${r.key}"><dt>${esc(r.label)}</dt><dd class="prv">${esc(r.value)}</dd>`
    + (r.note ? `<dd class="hol-irpf-warn" data-irpf-excess>${esc(r.note)}</dd>` : '') + `</div>`;
}

/** Bloco do cálculo: título no estilo da cascata, linhas e o subtotal quando houver. @param {any} block */
function _irpfBlockHtml(block) {
  const rows = block.rows.map(_irpfRowHtml).join('') + (block.subtotal ? _irpfRowHtml(block.subtotal) : '');
  return `<section class="hol-irpf-block" data-irpf-block="${block.key}">`
    + `<h3 class="hol-wf-block">${esc(block.title)}</h3><dl class="hol-irpf-rows">${rows}</dl></section>`;
}

/** "Como chegamos a esse valor": recolhido por padrão, com o estado lembrado por aparelho. @param {any} view */
function _irpfCalcHtml(view) {
  return `<details class="hol-irpf-calc" data-irpf-calc data-fold="irpfCalc">`
    + `<summary><h3 class="sec-title">${esc(view.calcTitle)}</h3></summary>`
    + `<div class="hol-irpf-blocks">${view.blocks.map(_irpfBlockHtml).join('')}</div></details>`;
}

/** Formulário manual sob demanda, com a contagem de campos preenchidos no botão. @param {any} view */
function _irpfFormHtml(view) {
  const fields = view.form.fields.map(/** @param {any} f */ f =>
    `<label class="hol-irpf-field"><span>${esc(f.label)}</span>`
    + `<input class="inp" name="${f.name}" inputmode="${f.money ? 'decimal' : 'numeric'}" autocomplete="off" value="${esc(f.value)}"></label>`).join('');
  return `<button type="button" class="btn btn--ghost hol-irpf-open" data-irpf-form-toggle aria-expanded="false" aria-controls="hol-irpf-form">${esc(view.form.button)}</button>`
    + `<form id="hol-irpf-form" class="hol-irpf-form" data-irpf-form hidden><h3>${esc(view.form.title)}</h3><p class="hol-note">${esc(view.form.hint)}</p>`
    + `<div class="hol-irpf-fields">${fields}</div>`
    + `<p class="hol-irpf-warn" data-irpf-error hidden></p>`
    + `<button type="submit" class="btn btn--ghost">${esc(view.form.save)}</button></form>`;
}

/** 13º e PLR ficam fora do ajuste: bloco próprio no fim, antes das observações. @param {any} view */
function _irpfExclusiveHtml(view) {
  if (!view.exclusive.length) return '';
  const rows = view.exclusive.map(/** @param {any} x */ x =>
    `<div class="hol-irpf-row" data-irpf-exclusive="${x.key}"><dt>${esc(x.label)}</dt><dd>${esc(x.text)}</dd></div>`).join('');
  return `<section class="hol-irpf-side" data-irpf-exclusive-block>`
    + `<h3 class="hol-wf-block">${esc(view.exclusiveTitle)}</h3><dl class="hol-irpf-rows">${rows}</dl></section>`;
}

/** @param {any} view */
function _irpfObservationsHtml(view) {
  if (!view.observations.length) return '';
  return `<section class="hol-irpf-side" data-irpf-observations>`
    + `<h3 class="hol-wf-block">${esc(view.observationsTitle)}</h3>`
    + `<ul class="hol-irpf-notes">${view.observations.map(/** @param {string} n */ n => `<li>${esc(n)}</li>`).join('')}</ul></section>`;
}

/** Seção "Imposto de renda do ano": resultado primeiro, cálculo em blocos recolhido e as notas no fim.
 * @param {any} view */
function _irpfHtml(view) {
  return `<div class="card hol-irpf-card" data-irpf-card>`
    + `<div class="hol-irpf-hero">`
    + `<div class="hol-irpf-balance hol-irpf-balance--${view.balance.kind}" data-irpf-balance data-tooltip="${esc(view.balance.tooltip)}">`
    + `<span>${esc(view.balance.label)}</span><strong class="prv">${esc(view.balance.value)}</strong></div>`
    + `<p class="hol-note" data-irpf-months>${esc(view.months)}</p></div>`
    + view.divergences.map(/** @param {string} d */ d => `<p class="hol-irpf-warn" data-irpf-divergence>${esc(d)}</p>`).join('')
    + `<p class="hol-note" data-irpf-disclaimer>${esc(view.disclaimer)}</p>`
    + _irpfCalcHtml(view) + _irpfFormHtml(view) + _irpfExclusiveHtml(view) + _irpfObservationsHtml(view)
    + `</div>`;
}

/** @param {any} irpf */
function _renderIrpf(irpf) {
  const view = Model.irpfView(irpf);
  irpfYear = irpf?.year ?? null;
  if (holIrpfSection) holIrpfSection.hidden = !view;
  const title = document.getElementById('hol-irpf-title');
  if (title) title.textContent = view ? view.title : '';
  if (!holIrpf) return;
  holIrpf.innerHTML = view ? _irpfHtml(view) : '';
  prepareTooltipTargets(holIrpf);
  const calc = holIrpf.querySelector('details[data-fold="irpfCalc"]');
  if (calc instanceof HTMLDetailsElement) {
    const open = _readFolds().irpfCalc === true;
    foldKnown.set('irpfCalc', open);
    calc.open = open;
  }
}

/** Grava os campos manuais e recarrega a estimativa. @param {SubmitEvent} e */
async function _onIrpfSubmit(e) {
  const form = /** @type {HTMLFormElement|null} */ ((/** @type {HTMLElement} */ (e.target)).closest('[data-irpf-form]'));
  if (!form) return;
  e.preventDefault();
  const error = /** @type {HTMLElement} */ (form.querySelector('[data-irpf-error]'));
  const typed = Object.fromEntries([...form.querySelectorAll('input')].map(i => [i.name, i.value]));
  const campos = Model.irpfFormBody(typed);
  error.hidden = campos !== null;
  if (!campos) { error.textContent = tr('irpf.manual.invalid'); return; }
  try {
    const r = await fetch('/api/holerite/irpf', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ano: irpfYear, campos }),
    });
    if (r.status === 401) { await sessionExpired(); return; }
    if (!r.ok) { error.textContent = tr('irpf.manual.invalid'); error.hidden = false; return; }
    showToast(tr('irpf.manual.saved'), 'success');
    await _load();
  } catch (err) {
    error.textContent = /** @type {Error} */ (err).message; error.hidden = false;
  }
}

// ─── SEÇÕES: raio-x, conferência, naturezas por código e bancos ────────────

/** @param {any} section */
function _xraySectionHtml(section) {
  const segments = section.segments.map(/** @param {any} s */ s => `<span class="hol-seg hol-tone--${s.tone}" data-xray-segment="${esc(s.key)}"`
    + ` data-tooltip="${esc(s.tooltip)}" tabindex="0" style="width:${s.width.toFixed(3)}%"></span>`).join('');
  const legend = section.segments.map(/** @param {any} s */ s => `<li><span class="hol-dot hol-tone--${s.tone}" aria-hidden="true"></span>`
    + `<span>${esc(s.label)}</span><strong class="prv">${esc(s.value)}</strong><span class="hol-share">${esc(s.share)}</span></li>`).join('');
  return `<div class="card hol-xray" data-xray-section="${esc(section.key)}">`
    + `<div class="hol-xray-hd"><h3>${esc(section.title)}</h3>`
    + `<p data-tooltip="${esc(section.grossTooltip)}" tabindex="0">${tx('xray.gross')}: <strong class="prv">${esc(section.gross)}</strong></p></div>`
    + `<div class="hol-bar" role="img" aria-label="${esc(section.title)}">${segments}</div>`
    + `<ul class="hol-legend">${legend}</ul></div>`;
}

/** Corpo da vista "Raio-X": o seletor de mês e de tipo é o do cabeçalho. @param {any} view */
function _xrayHtml(view) {
  return `<p class="hol-note">${tx('xray.desc')}</p>`
    + (view.previousNote ? `<p class="hol-note">${esc(view.previousNote)}</p>` : '');
}

/** @param {any} row @param {number|null} zeroLeft */
function _rubricRowHtml(row, zeroLeft) {
  const axis = zeroLeft == null ? ''
    : `<span class="hol-wf-axis" style="left:${zeroLeft.toFixed(3)}%" aria-hidden="true"></span>`;
  const bar = row.kind === 'zero'
    ? `<span class="hol-wf-zero" style="left:${row.left.toFixed(3)}%"></span>`
    : `<span class="hol-wf-bar hol-tone--${row.tone}${row.kind === 'gross' ? ' hol-wf-bar--total' : ''}"`
      + ` style="left:${row.left.toFixed(3)}%;width:${row.width.toFixed(3)}%"></span>`;
  // só a descrição; o código fica na dica e no texto de leitor de tela, e vira sufixo se a descrição se repete
  const code = row.codeSuffix ? ` <span class="hol-wf-code">· ${esc(row.codeSuffix)}</span>` : '';
  const heading = row.heading ? `<li class="hol-wf-block" data-rubric-block="${esc(row.section)}">${esc(row.heading)}</li>` : '';
  return heading + `<li class="hol-wf-row hol-wf-row--${row.kind}" data-rubric-row="${esc(row.key)}">`
    + `<span class="hol-wf-label" aria-hidden="true">${esc(row.label)}${code}</span>`
    + `<span class="hol-wf-track" role="img" aria-label="${esc(row.srText)}" tabindex="0" data-tooltip="${esc(row.tooltip)}">${axis}${bar}</span>`
    + `<span class="hol-wf-value prv${row.negative ? ' hol-wf-value--neg' : ''}" aria-hidden="true">${esc(row.value)}</span></li>`;
}

/** A alternância Item por item / Raio-X, na linha do título da seção. */
function _viewToggleHtml() {
  const button = (/** @type {'rubric'|'nature'} */ key, /** @type {string} */ label, /** @type {string} */ tip) =>
    `<button type="button" class="viewtab" data-rubrics-view="${key}" aria-pressed="${chartView === key}" data-tooltip="${esc(tip)}" aria-label="${esc(label)}">${label}</button>`;
  return `<div class="hol-wf-views" role="group" aria-label="${tx('rubrics.view')}">`
    + `${button('nature', tx('rubrics.viewNature'), tx('rubrics.viewNatureTip'))}${button('rubric', tx('rubrics.viewRubric'), tx('rubrics.viewRubricTip'))}</div>`;
}

/** @param {any} view @param {any} xray vista do raio-x do mesmo mês e tipo (só na vista por natureza) */
function _rubricsHtml(view, xray) {
  if (xray) {
    return (xray.sections.length ? _xrayHtml(xray) + xray.sections.map(_xraySectionHtml).join('') : `<p class="hol-note">${tx('xray.empty')}</p>`);
  }
  if (!view.rows.length) return `<p class="hol-note">${tx('rubrics.empty')}</p>`;
  const legend = view.legend.map(/** @param {any} l */ l => `<li><span class="hol-dot hol-tone--${l.tone}" aria-hidden="true"></span>${esc(l.label)}</li>`).join('');
  return `<p class="hol-note">${tx('rubrics.desc')}</p>`
    + `<div class="card hol-wf" data-rubrics-chart>`
    + `<ul class="hol-wf-rows" role="list" aria-label="${esc(tr('rubrics.chart', { summary: view.summary }))}">${view.rows.map(/** @param {any} row */ row => _rubricRowHtml(row, view.zeroLeft)).join('')}</ul>`
    + `<ul class="hol-legend hol-wf-legend" aria-label="${tx('rubrics.legend')}">${legend}</ul></div>`;
}

/** @param {any} view */
function _conferenceHtml(view) {
  const head = `<div class="hol-conf-head" aria-hidden="true"><span></span><span>${tx('conference.expected')}</span>`
    + `<span>${tx('conference.credited')}</span><span>${tx('conference.difference')}</span></div>`;
  return `<p class="hol-note">${tx('conference.desc')}</p>${head}<ul class="hol-list">${view.rows.map(/** @param {any} r */ r =>
    `<li class="card hol-conf" data-conference-row="${esc(r.key)}" data-status="${esc(r.status)}">`
    + `<div class="hol-item-main"><strong>${esc(r.title)}</strong><span>${tx('conference.date')} ${esc(r.date)}</span></div>`
    + `<span class="hol-badge hol-badge--${r.tone}">${esc(r.statusLabel)}</span>`
    + `<div class="hol-item-metric"><span>${tx('conference.expected')}</span><strong class="prv">${esc(r.expected)}</strong></div>`
    + `<div class="hol-item-metric"><span data-conference-credited data-tooltip="${esc(r.creditedLabel)}">${esc(r.creditedLabel)}</span><strong class="prv">${esc(r.credited)}</strong></div>`
    + `<div class="hol-item-metric"><span>${tx('conference.difference')}</span><strong class="prv">${esc(r.difference)}</strong></div></li>`).join('')}</ul>`;
}

/** @param {any} row @param {any} view */
function _natureRowHtml(row, view) {
  const options = view.natures.map(/** @param {any} n */ n => `<option value="${n.value}"${n.value === row.natureza ? ' selected' : ''}>${esc(n.label)}</option>`).join('');
  const loans = `<option value="">${tx('payslip.loanNone')}</option>` + view.loans.map(/** @param {any} l */ l =>
    `<option value="${esc(l.id)}"${l.id === row.conta ? ' selected' : ''}>${esc(l.label)}</option>`).join('');
  return `<li class="card hol-nature" data-nature-row="${esc(row.codigo)}">`
    + `<div class="hol-item-main"><strong>${esc(row.descricao)}</strong><span>${tx('natures.code')} ${esc(row.codigo)}</span>`
    + (row.pair ? `<span data-nature-pair>${esc(tr('natures.pair', { pair: row.pair }))}</span>` : '') + `</div>`
    + `<select class="sel" data-nature-select data-keep="nature:${esc(row.codigo)}" aria-label="${esc(tr('natures.nature') + ' ' + row.descricao)}">${options}</select>`
    + `<select class="sel" data-nature-loan data-keep="nature-loan:${esc(row.codigo)}" aria-label="${esc(tr('payslip.loanAccount') + ' ' + row.descricao)}"${row.natureza === 'consignado' ? '' : ' hidden'}>${loans}</select>`
    + `<button type="button" class="btn btn--ghost" data-nature-apply data-keep="nature-apply:${esc(row.codigo)}">${tx('natures.save')}</button></li>`;
}

/** @param {any} view */
function _naturesHtml(view) {
  return `<p class="hol-note">${tx('natures.desc')}</p>`
    + (view.rows.length ? `<ul class="hol-list">${view.rows.map(/** @param {any} r */ r => _natureRowHtml(r, view)).join('')}</ul>`
      : `<p class="hol-note">${tx('natures.empty')}</p>`);
}

/** @param {any} view */
function _banksHtml(view) {
  const accounts = (/** @type {string} */ selected) => view.accounts.map(/** @param {any} a */ a =>
    `<option value="${esc(a.value)}"${a.value === selected ? ' selected' : ''}>${esc(a.label)}</option>`).join('');
  return `<p class="hol-note">${tx('banks.desc')}</p><ul class="hol-list">${view.rows.map(/** @param {any} r */ r =>
    `<li class="card hol-item" data-bank-row="${esc(r.banco)}"><div class="hol-item-main"><strong>${esc(tr('banks.bank', { code: r.banco }))}</strong></div>`
    + `<select class="sel" aria-label="${esc(tr('banks.account') + ' ' + tr('banks.bank', { code: r.banco }))}">${accounts(r.conta)}</select></li>`).join('')}</ul>`;
}

/** Mostra a seção com o HTML, ou a esconde quando a vista é nula. @param {string} id @param {string|null} html */
function _setSection(id, html) {
  const box = holSections[id];
  if (!box) return;
  const target = box.querySelector(`#hol-${id}`);
  if (target) {
    target.innerHTML = html ?? '';
    prepareTooltipTargets(target);
  }
  box.hidden = html === null;
}

/** Resolve a seleção contra os dados: competência existente e tipo válido (Mensal como padrão).
 * Estado local da página; o mês global do app não é tocado. */
function _resolvedSelection() {
  const nav = Model.competenceNav(pageData, selection.month);
  const types = nav ? Model.competenceTypes(pageData, nav.month, selection.type) : null;
  selection.month = nav?.month ?? null;
  selection.type = types?.type ?? null;
  return { nav, types };
}

/** Cascata "Do bruto ao líquido" da seleção; a alternância mora no título da seção. */
function _renderRubrics() {
  const rubrics = selection.month ? Model.rubricsView(pageData, selection.month, selection.type) : null;
  const xray = rubrics && chartView === 'nature' ? Model.xrayView(pageData, selection.month, rubrics.type) : null;
  if (holRubricsView) {
    holRubricsView.innerHTML = rubrics ? _viewToggleHtml() : '';
    prepareTooltipTargets(holRubricsView);
  }
  _setSection('rubrics', rubrics ? _rubricsHtml(rubrics, xray) : null);
}

/** Poupança na folha da competência/tipo selecionados. */
function _renderSavings() {
  const view = selection.month ? Model.savingsView(pageData, selection.month, selection.type) : null;
  if (holSavingsSection) holSavingsSection.hidden = !view;
  if (holSavings) {
    holSavings.innerHTML = view ? _savingsHtml(view) : '';
    prepareTooltipTargets(holSavings);
  }
}

/** Histórico compacto, com a linha da seleção destacada. */
function _renderHistory() {
  const view = selection.month ? Model.historyView(pageData, selection.month, selection.type) : null;
  if (holHistorySection) holHistorySection.hidden = !view;
  if (holHistory) {
    holHistory.innerHTML = view ? _historyHtml(view) : '';
    prepareTooltipTargets(holHistory);
  }
}

/** Demais seções recolhidas (conferência, naturezas por código e bancos). */
function _renderSections() {
  const conference = Model.conferenceView(pageData);
  const natures = Model.naturesView(pageData);
  const banks = Model.banksView(pageData);
  _setSection('conference', conference && conference.rows.length ? _conferenceHtml(conference) : null);
  _setSection('natures', natures.rows.length ? _naturesHtml(natures) : null);
  _setSection('banks', banks ? _banksHtml(banks) : null);
}

/** Redesenha tudo que depende da competência/tipo escolhidos. @param {boolean} [focusNav] */
function _renderPage(focusNav = false) {
  const { nav, types } = _resolvedSelection();
  const head = nav && types ? Model.headView(pageData, nav.month, types.type) : null;
  _renderHead(nav, types, head);
  _renderRubrics();
  _renderSavings();
  _renderHistory();
  if (holEmpty) holEmpty.innerHTML = nav ? '' : _emptyHtml();
  if (focusNav) _focusNav();
}

// ─── SEÇÕES RECOLHÍVEIS ─────────────────────────────────────────────────────

/** @returns {Record<string, boolean>} */
function _readFolds() {
  Dobras.migrate(FOLD_LEGACY_KEY, 'holerite');
  /** @type {Record<string, boolean>} */ const saved = {};
  for (const name of FOLD_NAMES) {
    const open = Dobras.get(`holerite.${name}`);
    if (open !== undefined) saved[name] = open;
  }
  return saved;
}

/** @param {string} name @param {boolean} open */
function _saveFold(name, open) {
  Dobras.set(`holerite.${name}`, open);
}

/** Resumo de cada `<details>` a cada carga; o estado inicial só na primeira: o salvo (recolhido sem ele),
 * a conferência aberta se o mais recente diverge ou falta crédito, o imposto de renda aberto com `#irpf`.
 * A abertura automática é reavaliada a cada carga (a revalidação pode trazer o problema): abre quando surge uma
 * condição nova, salvo se o usuário fechou a seção para essa mesma condição. Não grava no armazenamento.
 * @param {any} folds vista de `Model.foldsView` */
function _renderFolds(folds) {
  const saved = _readFolds();
  for (const el of /** @type {NodeListOf<HTMLDetailsElement>} */ (holContent?.querySelectorAll('details[data-fold]') ?? [])) {
    const name = el.dataset.fold || '';
    const fold = folds[name];
    const summary = el.querySelector('[data-fold-summary]');
    if (summary && fold) summary.textContent = fold.summary ?? '';
    if (name === 'adjust') el.hidden = !fold;
    const autoKey = fold?.autoOpen === true ? String(fold.autoKey ?? name) : null;
    const previousKey = foldAutoKey.get(name) ?? null;
    foldAutoKey.set(name, autoKey);
    if (foldsApplied) {
      if (autoKey && autoKey !== previousKey && autoKey !== foldAutoDismissed.get(name) && !el.open) {
        foldKnown.set(name, true);
        el.open = true;
      }
      continue;
    }
    const open = fold?.autoOpen === true || saved[name] === true || (name === 'irpf' && location.hash === '#irpf');
    foldKnown.set(name, open);
    el.open = open;
    if (open && name === 'irpf' && location.hash === '#irpf') el.scrollIntoView?.();
  }
  foldsApplied = true;
}

/** `toggle` não borbulha: ouvido na captura. Só o clique do usuário grava. @param {Event} e */
function _onToggle(e) {
  const el = e.target;
  if (!(el instanceof HTMLDetailsElement) || !el.dataset.fold) return;
  if (foldKnown.get(el.dataset.fold) === el.open) return;
  foldKnown.set(el.dataset.fold, el.open);
  const autoKey = foldAutoKey.get(el.dataset.fold);
  if (!el.open && autoKey) foldAutoDismissed.set(el.dataset.fold, autoKey);
  _saveFold(el.dataset.fold, el.open);
}

/** Confirmação da troca de natureza: vale para o código em todos os holerites já gravados.
 * @param {HTMLElement} row @param {Element|null} opener */
function _confirmNatureChange(row, opener) {
  const codigo = row.dataset.natureRow || '';
  const view = Model.naturesView(pageData);
  const entry = view.rows.find(/** @param {any} r */ r => r.codigo === codigo);
  const natureza = /** @type {HTMLSelectElement} */ (row.querySelector('[data-nature-select]')).value;
  const conta = /** @type {HTMLSelectElement} */ (row.querySelector('[data-nature-loan]')).value;
  if (!entry) return;
  const label = view.natures.find(/** @param {any} n */ n => n.value === natureza)?.label ?? natureza;
  openStatementDialog({
    title: tr('natures.confirmTitle'),
    titleId: 'nature-title',
    opener,
    bodyHtml: `<p>${esc(Model.natureConfirm({ codigo, descricao: entry.descricao, natureLabel: label, holerites: entry.holerites }))}</p>`
      + `<div class="stmt-err" role="alert" data-nature-error></div>`,
    actions: [
      { key: 'confirm', label: tr('natures.confirmAction'), primary: true },
      { key: 'cancel', label: tr('payslip.cancel') },
    ],
    wire: dlg => _wireNatureConfirm(dlg, { codigo, natureza, conta, entry }),
  });
}

/** @param {HTMLDialogElement} dlg @param {{codigo: string, natureza: string, conta: string, entry: any}} choice */
function _wireNatureConfirm(dlg, { codigo, natureza, conta, entry }) {
  dlg.querySelector('[data-stmt="confirm"]')?.addEventListener('click', async event => {
    const button = /** @type {HTMLButtonElement} */ (event.currentTarget);
    button.disabled = true;
    const ok = await _postJson('/api/holerite/natureza', { codigo, natureza, ...(natureza === 'consignado' && conta ? { conta } : {}) },
      /** @param {string} html */ html => { const err = dlg.querySelector('[data-nature-error]'); if (err) err.innerHTML = html; });
    if (!ok) { button.disabled = false; return; }
    dlg.close();
    showToast(tr('natures.applied', { code: codigo, count: ok.holerites ?? entry.holerites }), 'success');
    await _reloadAfterChange();
  });
}

/** POST de edição do holerite; devolve o corpo se ok, ou null depois de mostrar o erro.
 * @param {string} url @param {Record<string, unknown>} body @param {(html: string) => void} onError */
async function _postJson(url, body, onError) {
  try {
    const data = await _statementReply(await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
    if (!data) return null;
    if (!data.ok) { onError(_payslipErrorHtml(data)); return null; }
    return data;
  } catch (e) {
    onError(_payslipErrorHtml({ error: /** @type {Error} */ (e).message }));
    return null;
  }
}

/** O que muda aqui alimenta poupança, regra E e raio-x: invalida o cache das outras páginas e recarrega. */
async function _reloadAfterChange() {
  if (typeof invalidateFinancialCache === 'function') await invalidateFinancialCache();
  await _load();
}

/** @param {Event} e */
async function _onChange(e) {
  const el = /** @type {HTMLElement} */ (e.target);
  if (el.matches('[data-nature-select]')) {
    const loan = el.closest('[data-nature-row]')?.querySelector('[data-nature-loan]');
    if (loan instanceof HTMLElement) loan.hidden = /** @type {HTMLSelectElement} */ (el).value !== 'consignado';
    return;
  }
  const bank = el.closest('[data-bank-row]');
  if (bank instanceof HTMLElement && el.matches('select')) {
    const banco = bank.dataset.bankRow || '';
    const ok = await _postJson('/api/holerite/banco', { banco, conta: /** @type {HTMLSelectElement} */ (el).value },
      html => showToast(html.replace(/<[^>]*>/g, ' '), 'error'));
    if (ok) { showToast(tr('banks.saved', { code: banco }), 'success'); await _reloadAfterChange(); }
  }
}

/** A linha do histórico escolhe a competência e o tipo no cabeçalho e devolve a página ao topo.
 * @param {HTMLElement} row */
function _selectHistory(row) {
  selection.month = row.dataset.payslipMonth || null;
  selection.type = row.dataset.payslipType || null;
  _renderPage(true);
  const scroller = document.getElementById('hol-scroll');
  if (scroller) scroller.scrollTop = 0;
  else window.scrollTo({ top: 0 });
}

/** Enter/Espaço numa linha do histórico faz o mesmo que o clique. @param {KeyboardEvent} e */
function _onKeydown(e) {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const row = /** @type {HTMLElement} */ (e.target).closest?.('[data-payslip-history]');
  if (!(row instanceof HTMLElement)) return;
  e.preventDefault();
  _selectHistory(row);
}

/** @param {HoleriteData} data */
function _render(data) {
  _renderIrpf(data.irpf);
  pageData = data;
  _canDeposit = Boolean(data.depositTargets);
  // Só na abertura: as competências já estão em `data`, então o mês lembrado vira a competência
  // do próprio mês ou a anterior mais próxima. Depois disso a seleção é do usuário.
  selection.month = Model.initialMonth(data, openingMonth) ?? selection.month;
  openingMonth = null;
  _renderPage();
  _renderSections();
  _renderFolds(Model.foldsView(data));
}

const _loader = createPageLoader({
  loading: () => holLoading,
  error:   () => holError,
  content: () => holContent,
  errorMessage: json => Model.responseError(json),
});

function _load() {
  return _loader.load('/api/holerite', {
    onData: json => {
      _render(json);
      revealContent({ loading: holLoading, error: holError, content: holContent });
    },
    retry: _load,
  });
}

// ─── HOLERITE (PDF) ─────────────────────────────────────────────────────────
// Mesmo padrão do extrato da dívida: diálogo nativo, PDF → prévia → aplicar. A prévia mostra a
// natureza SUGERIDA de cada rubrica num seletor; o usuário confere, marca a confirmação e só então
// `aplicar` recebe o JSON lido e a natureza (e a conta do consignado) por código de rubrica.

/** @param {Response} r */
async function _statementReply(r) {
  if (r.status === 401) { await sessionExpired(); return null; }
  try { return await r.json(); } catch { return { ok: false, error: String(r.status) }; }
}

/** @param {any} data */
function _payslipErrorHtml(data) {
  return statementErrorHtml(Model.payslipErrorView(data), tr('payslip.readJson'));
}

/** @param {any} item @param {{id: string, label: string}[]} loans */
function _payslipItemHtml(item, loans) {
  const name = `${item.descricao} (${item.codigo})`;
  const natures = PAYSLIP_NATURES.map(n => `<option value="${n}"${n === item.natureza ? ' selected' : ''}>`
    + `${tx('payslip.natures.' + n)}</option>`).join('');
  const accounts = `<option value="">${tx('payslip.loanNone')}</option>` + loans.map(l =>
    `<option value="${esc(l.id)}"${l.id === item.conta ? ' selected' : ''}>${esc(l.label)}</option>`).join('');
  return `<li class="stmt-rubric${item.needsConfirmation ? ' stmt-rubric--pending' : ''}" data-rubrica="${esc(item.codigo)}">`
    + `<span>${esc(name)}${item.referencia ? ` · ${esc(item.referencia)}` : ''} · ${esc(item.kind)} · <strong class="prv">${esc(item.value)}</strong>`
    + `${item.needsConfirmation ? ` <em>(${tx('payslip.suggested')})</em>` : ''}</span>`
    + `<select class="sel" data-nature aria-label="${esc(tr('payslip.nature') + ' ' + (item.descricao))}">${natures}</select>`
    + `<select class="sel" data-loan aria-label="${esc(tr('payslip.loanAccount') + ' ' + item.descricao)}"${item.natureza === 'consignado' ? '' : ' hidden'}>${accounts}</select>`
    + (item.balance ? ` <small>${esc(item.balance)}</small>` : '') + _payslipBalanceSelectHtml(item) + `</li>`;
}

/** Saldo do rodapé ambíguo: o usuário escolhe a qual saldo a rubrica corresponde (ou nenhum).
 * @param {any} item */
function _payslipBalanceSelectHtml(item) {
  if (!item.balanceOptions.length) return '';
  const options = `<option value="">${tx('payslip.balanceChoose')}</option>` + item.balanceOptions.map(/** @param {{value: number, label: string}} o */ o =>
    `<option value="${o.value}"${o.value === item.balanceChoice ? ' selected' : ''}>${esc(o.label)}</option>`).join('')
    + `<option value="nenhum"${item.balanceChoice === 'nenhum' ? ' selected' : ''}>${tx('payslip.balanceNone')}</option>`;
  return `<select class="sel" data-saldo aria-label="${esc(tr('payslip.balanceFooter') + ' ' + item.descricao)}">${options}</select>`;
}

/** Tipo de folha (e parcela do 13º): a leitura sugere, o usuário troca. @param {any} v */
function _payslipKindHtml(v) {
  const types = v.types.map(/** @param {{value: string, label: string}} o */ o =>
    `<option value="${o.value}"${o.value === v.kind.tipo ? ' selected' : ''}>${esc(o.label)}</option>`).join('');
  const parcelas = v.kind.parcelas.map(/** @param {{value: number, label: string}} o */ o =>
    `<option value="${o.value}"${o.value === v.kind.parcela ? ' selected' : ''}>${esc(o.label)}</option>`).join('');
  return `<p><label>${tx('payslip.type')} <select class="sel" data-payslip-type>${types}</select></label>`
    + (parcelas ? ` <label>${tx('payslip.installment')} <select class="sel" data-payslip-installment>${parcelas}</select></label>` : '') + `</p>`;
}

/** @param {any} preview */
function _payslipPreviewHtml(preview) {
  const v = Model.payslipPreviewView(preview);
  const totals = v.totals.map(/** @param {{label: string, value: string}} r */ r =>
    `<div><dt>${esc(r.label)}</dt><dd class="prv">${esc(r.value)}</dd></div>`).join('');
  const groups = v.groups.map(/** @param {any} g */ g => `<h4>${esc(g.label)} · <span class="prv">${esc(g.total)}</span></h4>`
    + `<ul class="stmt-rubrics">${g.items.map(/** @param {any} i */ i => _payslipItemHtml(i, v.loans)).join('')}</ul>`).join('');
  const pairs = v.pairs.length
    ? `<h4>${esc(v.pairsTitle)}</h4><p class="stmt-note">${esc(v.pairsNote)}</p><ul class="stmt-rubrics" data-payslip-pairs>`
      + v.pairs.map(/** @param {{earning: string, deduction: string}} x */ x =>
        `<li class="stmt-pair"><span>${esc(x.earning)}</span> <span aria-hidden="true">⇄</span> <span>${esc(x.deduction)}</span></li>`).join('') + `</ul>`
    : '';
  const warns = [v.coverageNote, ...v.balanceNotes].filter(Boolean)
    .map(/** @param {string} n */ n => `<p class="stmt-note">${esc(n)}</p>`).join('');
  const confirm = v.needsConfirmation
    ? `<p class="stmt-note">${esc(v.confirmNote)}</p><label><input type="checkbox" data-payslip-confirm> ${tx('payslip.confirmCheck')}</label>` : '';
  return `<h3>${tx('payslip.previewTitle')} · ${esc(v.competence)}</h3>${_payslipKindHtml(v)}<dl class="stmt-preview">${totals}`
    + `<div><dt>${tx('payslip.savings')}</dt><dd class="prv">${esc(v.savings)}</dd></div></dl>`
    + (v.existingNote ? `<p class="stmt-note">${esc(v.existingNote)}</p>` : '')
    + (v.replacesNote ? `<p class="stmt-note">${esc(v.replacesNote)}</p>` : '')
    + (v.vacationNote ? `<p class="stmt-note">${esc(v.vacationNote)}</p>` : '')
    + `<p class="stmt-note">${esc(v.changesNote)}</p>${warns}${pairs}${groups}${confirm}`;
}

/** @param {Element|null} opener */
function _openPayslipDialog(opener) {
  openStatementDialog({
    title: tr('payslip.title'),
    titleId: 'payslip-title',
    opener,
    bodyHtml: `<p>${tx('payslip.intro')}</p>`
      + `<label for="payslip-file">${tx('payslip.file')}</label>`
      + `<input type="file" id="payslip-file" accept="application/pdf">`
      + `<div class="stmt-out" role="status" aria-live="polite"></div>`
      + `<div class="stmt-err" role="alert" data-payslip-error></div>`,
    actions: [
      { key: 'read', label: tr('payslip.read'), primary: true },
      { key: 'confirm', label: tr('payslip.confirm'), primary: true, hidden: true },
      { key: 'cancel', label: tr('payslip.cancel') },
    ],
    wire: _wirePayslipDialog,
  });
}

/** Natureza, conta e saldo do rodapé escolhidos por código de rubrica. @param {HTMLElement} out */
function _payslipSelections(out) {
  /** @type {Record<string, {natureza: string, conta?: string, saldoRodape?: number|'nenhum'}>} */ const naturezas = {};
  out.querySelectorAll('[data-rubrica]').forEach(row => {
    const natureza = /** @type {HTMLSelectElement} */ (row.querySelector('[data-nature]')).value;
    const conta = /** @type {HTMLSelectElement} */ (row.querySelector('[data-loan]')).value;
    const saldo = /** @type {HTMLSelectElement|null} */ (row.querySelector('[data-saldo]'))?.value;
    naturezas[/** @type {HTMLElement} */ (row).dataset.rubrica || ''] = { natureza, ...(natureza === 'consignado' && conta ? { conta } : {}),
      ...(natureza === 'consignado' && saldo ? { saldoRodape: saldo === 'nenhum' ? 'nenhum' : Number(saldo) } : {}) };
  });
  return naturezas;
}

/** O JSON lido com o tipo (e a parcela do 13º) escolhidos na prévia. @param {any} payslip @param {HTMLElement} out */
function _payslipWithKind(payslip, out) {
  const tipo = /** @type {HTMLSelectElement} */ (out.querySelector('[data-payslip-type]')).value;
  const installment = /** @type {HTMLSelectElement|null} */ (out.querySelector('[data-payslip-installment]'));
  return { ...payslip, tipo, parcela: tipo === 'decimoTerceiro' ? Number(installment?.value || 1) : null };
}

/** Algum consignado ainda sem conta, ou saldo do rodapé ambíguo ainda sem escolha. @param {HTMLElement} out */
function _payslipLoanMissing(out) {
  const loanMissing = [...out.querySelectorAll('[data-loan]')].some(el =>
    !(/** @type {HTMLSelectElement} */ (el).hidden) && !(/** @type {HTMLSelectElement} */ (el).value));
  return loanMissing || [...out.querySelectorAll('[data-saldo]')].some(el => !(/** @type {HTMLSelectElement} */ (el).value));
}

/** @param {HTMLDialogElement} dlg */
function _wirePayslipDialog(dlg) {
  const out = /** @type {HTMLElement} */ (dlg.querySelector('.stmt-out'));
  const readBtn = /** @type {HTMLButtonElement} */ (dlg.querySelector('[data-stmt="read"]'));
  const confirmBtn = /** @type {HTMLButtonElement} */ (dlg.querySelector('[data-stmt="confirm"]'));
  const input = /** @type {HTMLInputElement} */ (dlg.querySelector('#payslip-file'));
  const err = /** @type {HTMLElement} */ (dlg.querySelector('[data-payslip-error]'));
  /** @type {any} */ let payslip = null;
  let needsConfirm = false;
  let recalcSeq = 0;
  const busy = (/** @type {boolean} */ on, /** @type {string} */ text) => {
    readBtn.disabled = on;
    if (on) { confirmBtn.disabled = true; out.textContent = text; }
  };
  /** Aplicar só com a confirmação marcada (se pedida) e a conta escolhida em todo consignado. */
  const syncConfirm = () => {
    const box = /** @type {HTMLInputElement|null} */ (out.querySelector('[data-payslip-confirm]'));
    confirmBtn.disabled = (!!box && !box.checked) || _payslipLoanMissing(out);
  };
  /** @param {any} preview */
  const render = preview => {
    out.innerHTML = _payslipPreviewHtml({ ...preview, needsConfirmation: needsConfirm });
    err.innerHTML = '';
    syncConfirm();
  };
  /** Refaz a prévia com as escolhas atuais (JSON já lido, sem LLM); a confirmação volta a ser pedida. */
  const recalc = async () => {
    const seq = ++recalcSeq;
    const naturezas = _payslipSelections(out);
    confirmBtn.disabled = true;
    try {
      const data = await _statementReply(await fetch('/api/holerite/recalcular', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payslip, naturezas }),
      }));
      if (!data || seq !== recalcSeq) return;
      if (data.ok) render(data.preview); else err.innerHTML = _payslipErrorHtml(data);
    } catch (e) {
      if (seq === recalcSeq) err.innerHTML = _payslipErrorHtml({ error: /** @type {Error} */ (e).message });
    }
  };
  out.addEventListener('change', e => {
    const el = /** @type {HTMLElement} */ (e.target);
    if (el.matches('[data-payslip-confirm]')) syncConfirm();
    if (el.matches('[data-nature]')) {
      const loan = el.closest('[data-rubrica]')?.querySelector('[data-loan]');
      if (loan instanceof HTMLElement) loan.hidden = /** @type {HTMLSelectElement} */ (el).value !== 'consignado';
    }
    if (el.matches('[data-payslip-type], [data-payslip-installment]')) {
      payslip = _payslipWithKind(payslip, out);
      recalc();
    }
    if (el.matches('[data-nature], [data-loan], [data-saldo]')) { syncConfirm(); recalc(); }
  });
  readBtn.addEventListener('click', async () => {
    const file = input.files && input.files[0];
    if (!file) { out.textContent = tr('payslip.noFile'); return; }
    payslip = null;
    recalcSeq++;
    err.innerHTML = '';
    confirmBtn.hidden = true;
    busy(true, tr('payslip.reading'));
    try {
      const data = await _statementReply(await fetch('/api/holerite/previsualizar',
        { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: file }));
      if (!data) return;
      if (data.ok) {
        payslip = data.payslip; needsConfirm = !!data.preview.needsConfirmation;
        render(data.preview); confirmBtn.hidden = false;
      } else out.innerHTML = _payslipErrorHtml(data);
    } catch (e) {
      out.innerHTML = _payslipErrorHtml({ error: /** @type {Error} */ (e).message });
    } finally { readBtn.disabled = false; }
  });
  confirmBtn.addEventListener('click', async () => {
    if (!payslip) return;
    await _applyPayslip({ dlg, out, err, readBtn, confirmBtn, payslip, syncConfirm });
  });
}

/**
 * Aplica a prévia na conta e recarrega o que ela alimenta.
 * @param {{dlg: HTMLDialogElement, out: HTMLElement, err: HTMLElement, readBtn: HTMLButtonElement,
 *   confirmBtn: HTMLButtonElement, payslip: any, syncConfirm: () => void}} ctx
 */
async function _applyPayslip(ctx) {
  const { dlg, out, err, readBtn, confirmBtn, payslip, syncConfirm } = ctx;
  const naturezas = _payslipSelections(out);
  confirmBtn.disabled = true;
  readBtn.disabled = true;
  err.textContent = tr('payslip.applying');
  try {
    const data = await _statementReply(await fetch('/api/holerite/aplicar', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payslip, naturezas }),
    }));
    if (!data) return;
    if (!data.ok) {
      // A prévia fica como está (com as correções do usuário); só o erro aparece acima dos botões.
      err.innerHTML = _payslipErrorHtml(data);
      if (data.code !== 'needsConfirmation') confirmBtn.hidden = true; else syncConfirm();
      return;
    }
    dlg.close();
    showToast(tr('payslip.applied', { month: Model.payslipMonthLabel(data.competencia) }), 'success');
    // O holerite alimenta dashboard, relatórios e a dívida do consignado: o
    // cache das outras páginas não pode continuar com o dado anterior.
    if (typeof invalidateFinancialCache === 'function') await invalidateFinancialCache();
    _load();
    if (_canDeposit) _openDepositsDialog(data.competencia, null);
  } catch (e) {
    err.innerHTML = _payslipErrorHtml({ error: /** @type {Error} */ (e).message });
    syncConfirm();
  } finally { readBtn.disabled = false; }
}

// ─── LANÇAMENTOS NAS CONTAS FGTS E PREVIDÊNCIA ──────────────────────────────
// Diálogo próprio: lê o plano da competência (`depositos/previsualizar`, que não grava), pede a conta
// de cada rubrica de previdência sem vínculo e só então `depositos/aplicar` grava. O servidor replaneja
// ao aplicar; o navegador só devolve a competência e as contas escolhidas por código de rubrica.

/** @param {any} data */
function _depositsHtml(data) {
  const v = Model.depositsView(data);
  /** @param {{codigo: string, aria: string, current: string, options: {id: string, label: string}[]}} l */
  const relink = l => `<select class="sel" data-deposit-link data-code="${esc(l.codigo)}" aria-label="${esc(l.aria)}">`
    + l.options.map(o => `<option value="${esc(o.id)}"${o.id === l.current ? ' selected' : ''}>${esc(o.label)}</option>`).join('') + `</select>`;
  const rows = v.rows.length ? `<ul class="stmt-rubrics" data-deposit-rows>${v.rows.map(/** @param {any} r */ r =>
    `<li class="stmt-rubric" data-deposit-row="${esc(r.status)}"><span>${esc(r.label)} · ${r.relink ? '' : `${esc(r.account)} · `}${esc(r.date)}</span>`
    + `<span>${r.relink ? relink(r.relink) + ' ' : ''}<strong class="prv">${esc(r.amount)}</strong> <em>(${esc(r.statusLabel)})</em></span></li>`).join('')}</ul>` : '';
  const pending = v.pending.length ? `<h4>${tx('deposits.pendingTitle')}</h4><p class="stmt-note">${tx('deposits.pendingNote')}</p>`
    + `<ul class="stmt-rubrics">${v.pending.map(/** @param {any} p */ p =>
      `<li class="stmt-rubric stmt-rubric--pending" data-deposit-pending="${esc(p.codigo)}"><span>${esc(p.label)}</span>`
      + `<select class="sel" data-deposit-link data-code="${esc(p.codigo)}" aria-label="${esc(p.aria)}"><option value="">${tx('deposits.pendingChoose')}</option>`
      + p.options.map(/** @param {{id: string, label: string}} o */ o => `<option value="${esc(o.id)}">${esc(o.label)}</option>`).join('')
      + `</select></li>`).join('')}</ul>` : '';
  return `${rows}${v.message ? `<p class="stmt-note">${esc(v.message)}</p>` : ''}${pending}`;
}

/** @param {string} month AAAA-MM @param {Element|null} opener */
function _openDepositsDialog(month, opener) {
  openStatementDialog({
    title: tr('deposits.title') + ' · ' + Model.payslipMonthLabel(month),
    titleId: 'deposits-title',
    opener,
    bodyHtml: `<p>${tx('deposits.intro')}</p>`
      + `<div class="stmt-out" role="status" aria-live="polite">${tx('deposits.loading')}</div>`
      + `<div class="stmt-err" role="alert" data-deposit-error></div>`,
    actions: [
      { key: 'confirm', label: tr('deposits.confirm'), primary: true, attrs: 'data-deposit-confirm disabled' },
      { key: 'cancel', label: tr('deposits.close') },
    ],
    wire: dlg => { void _wireDepositsDialog(dlg, month); },
  });
}

/** @param {HTMLDialogElement} dlg @param {string} month */
function _wireDepositsDialog(dlg, month) {
  const out = /** @type {HTMLElement} */ (dlg.querySelector('.stmt-out'));
  const err = /** @type {HTMLElement} */ (dlg.querySelector('[data-deposit-error]'));
  const confirmBtn = /** @type {HTMLButtonElement} */ (dlg.querySelector('[data-deposit-confirm]'));
  let seq = 0;
  /** Contas escolhidas por código de rubrica; vale o que o usuário trocou, não o que o servidor sugeriu. @type {Record<string, string>} */
  const chosen = {};
  const post = (/** @type {string} */ path) => fetch('/api/holerite/depositos/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ competencia: month, vinculos: chosen }),
  }).then(_statementReply);
  /** Lê o plano com as escolhas atuais; o botão só habilita com algo a lançar e nenhuma rubrica sem conta. */
  const load = async () => {
    const mine = ++seq;
    confirmBtn.disabled = true;
    try {
      const data = await post('previsualizar');
      if (!data || mine !== seq) return;
      if (!data.ok) { err.innerHTML = _payslipErrorHtml(data); return; }
      out.innerHTML = _depositsHtml(data);
      err.innerHTML = '';
      confirmBtn.disabled = !data.canApply;
    } catch (e) {
      if (mine === seq) err.innerHTML = _payslipErrorHtml({ error: /** @type {Error} */ (e).message });
    }
  };
  out.addEventListener('change', e => {
    const el = /** @type {HTMLSelectElement} */ (e.target);
    if (!el.matches('[data-deposit-link]')) return;
    if (el.value) chosen[el.dataset.code || ''] = el.value; else delete chosen[el.dataset.code || ''];
    load();
  });
  confirmBtn.addEventListener('click', async () => {
    confirmBtn.disabled = true;
    err.textContent = tr('deposits.applying');
    try {
      const data = await post('aplicar');
      if (!data) return;
      if (!data.ok) { err.innerHTML = _payslipErrorHtml(data); confirmBtn.disabled = false; return; }
      dlg.close();
      showToast(data.written ? tr('deposits.done', { count: data.written }) : tr('deposits.doneNone'), 'success');
      // os lançamentos mudam o saldo das contas: o cache das outras páginas não pode ficar com o anterior
      if (typeof invalidateFinancialCache === 'function') await invalidateFinancialCache();
    } catch (e) {
      err.innerHTML = _payslipErrorHtml({ error: /** @type {Error} */ (e).message });
      confirmBtn.disabled = false;
    }
  });
  return load();
}

/** A ação de importar aparece no cartão do último holerite e no estado vazio. @param {MouseEvent} e */
function _onClick(e) {
  const target = /** @type {HTMLElement} */ (e.target);
  const manual = target.closest('[data-irpf-form-toggle]');
  if (manual instanceof HTMLElement) {
    const form = /** @type {HTMLFormElement|null} */ (manual.closest('[data-irpf-card]')?.querySelector('[data-irpf-form]'));
    if (form) {
      form.hidden = !form.hidden;
      manual.setAttribute('aria-expanded', String(!form.hidden));
      if (!form.hidden) form.querySelector('input')?.focus();
    }
    return;
  }
  const deposits = target.closest('[data-deposits]');
  if (deposits instanceof HTMLElement) { _openDepositsDialog(deposits.dataset.deposits || '', deposits); return; }
  const type = target.closest('[data-head-type]');
  if (type instanceof HTMLElement) { selection.type = type.dataset.headType || null; _renderPage(true); return; }
  const history = target.closest('[data-payslip-history]');
  if (history instanceof HTMLElement) { _selectHistory(history); return; }
  const view = target.closest('[data-rubrics-view]');
  if (view instanceof HTMLElement) {
    chartView = view.dataset.rubricsView === 'nature' ? 'nature' : 'rubric';
    _renderRubrics();
    /** @type {HTMLElement|null|undefined} */ (holContent?.querySelector(`[data-rubrics-view="${chartView}"]`))?.focus();
    return;
  }
  const button = target.closest('[data-payslip-upload]');
  if (button) { _openPayslipDialog(button); return; }
  const apply = target.closest('[data-nature-apply]');
  const row = apply?.closest('[data-nature-row]');
  if (apply && row instanceof HTMLElement) _confirmNatureChange(row, apply);
}

/** @param {HTMLElement} _root */
function initHolerite(_root) {
  holLoading = document.getElementById('hol-loading');
  holError   = document.getElementById('hol-error');
  holContent = document.getElementById('hol-content');
  holEmpty   = document.getElementById('hol-empty');
  holMonth   = /** @type {HTMLDivElement|null} */ (document.getElementById('hol-month'));
  holActions = /** @type {HTMLDivElement|null} */ (document.getElementById('hol-actions'));
  holRubricsView = /** @type {HTMLDivElement|null} */ (document.getElementById('hol-rubrics-view'));
  holHistory = document.getElementById('hol-history');
  holHistorySection = document.getElementById('hol-history-section');
  holSavings = document.getElementById('hol-savings');
  holSavingsSection = document.getElementById('hol-savings-section');
  holIrpfSection = document.getElementById('irpf');
  holIrpf = document.getElementById('hol-irpf');
  holContent?.addEventListener('click', _onClick);
  holContent?.addEventListener('submit', _onIrpfSubmit);
  for (const id of SECTION_IDS) holSections[id] = document.getElementById(`hol-${id}-section`);
  holContent?.addEventListener('change', _onChange);
  holContent?.addEventListener('keydown', _onKeydown);
  holContent?.addEventListener('toggle', _onToggle, true);
  initTooltip();
  openingMonth = getViewMonth();
  monthChrome = mountMonthChrome({
    mountEl: document.getElementById('hol-nav-mount'),
    scrollEl: document.getElementById('hol-scroll'),
    month: openingMonth || todayMonth(),
    onMonth: _selectMonth,
    onRefresh: _load,
    available: _availableMonths,
  });
  return _load();
}

function teardownHolerite() {
  _loader.invalidate();
  monthChrome?.destroy();
  monthChrome = null;
  holContent?.removeEventListener('click', _onClick);
  holContent?.removeEventListener('submit', _onIrpfSubmit);
  holContent?.removeEventListener('change', _onChange);
  holContent?.removeEventListener('keydown', _onKeydown);
  holContent?.removeEventListener('toggle', _onToggle, true);
  foldKnown.clear();
  foldAutoKey.clear();
  foldAutoDismissed.clear();
  foldsApplied = false;
  chartView = 'rubric';
  openingMonth = null;
  selection.month = null;
  selection.type = null;
  for (const id of SECTION_IDS) holSections[id] = null;
  pageData = null;
  holLoading = holError = holContent = holEmpty = holMonth = holActions = holRubricsView = null;
  holHistory = holHistorySection = holSavings = holSavingsSection = holIrpfSection = holIrpf = null;
}

window.Pages['holerite'] = {
  init: initHolerite,
  teardown: teardownHolerite,
  prefetch: function () { return cachedFetch('/api/holerite'); },
};
})();
