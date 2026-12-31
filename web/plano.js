/* plano.js — Plano Consciente: fusão de Categorias (execução por categoria) +
 * Plano de Gastos/CSP (pilares Ramit + histórico reconciliado). Depende de app.js. */
(function () {
'use strict';
// @ts-check

/** @type {HTMLElement|null} */ let plLoading  = null;
/** @type {HTMLElement|null} */ let plError    = null;
/** @type {HTMLElement|null} */ let plContent  = null;
/** @type {HTMLElement|null} */ let plHead     = null;
/** @type {HTMLElement|null} */ let plBase     = null;
/** @type {HTMLElement|null} */ let plBig4Hd   = null;
/** @type {HTMLElement|null} */ let plBig4     = null;
/** @type {HTMLElement|null} */ let plBig4Body = null;
/** @type {HTMLElement|null} */ let plQuoteEl  = null;
/** @type {HTMLElement|null} */ let plAlerts   = null;
/** @type {HTMLElement|null} */ let plCats     = null;
/** @type {HTMLElement|null} */ let plB4hChart = null;
/** @type {HTMLElement|null} */ let plB4hSummary = null;
/** @type {HTMLElement|null} */ let plB4hLegend = null;
/** @type {HTMLElement|null} */ let plB4hStatus = null;
/** @type {HTMLCanvasElement|null} */ let b4hCanvas = null;
/** Transações por chave estável (seção + grupo + categoria), para montar as
 * linhas só na primeira expansão. @type {Map<string, any[]>} */
let _catTxnsByKey = new Map();
/** Geração do desenho do histórico: teardown e nova visita invalidam o desenho
 * assíncrono pendente, que senão pintaria no canvas recriado. */
var b4hDrawGen = 0;
var b4hLoadGen = 0;

var Charts = window.Charts;
const context = /** @type {any} */ (globalThis).Locale;
var PlanoModel = window.PlanoModel.createForLocale(context);
const tr = (key, params = {}) => context.t('plano:' + key, params);
const tx = (key, params = {}) => esc(tr(key, params));
const percent = PlanoModel.percent;

/** Text and numbers are escaped separately; only money spans are markup. */
function _moneyText(key, amounts) {
  const names = Object.keys(amounts);
  const params = Object.fromEntries(names.map((name, index) => [name, '\uE000' + index + '\uE001']));
  return tx(key, params).replace(/\uE000(\d+)\uE001/g, (_, index) =>
    '<span class="prv">' + esc(fmtBRL(amounts[names[Number(index)]])) + '</span>');
}
// Explicação de cada pilar: mora no modelo (`pillarTip`), que junta definição,
// regra e método no mesmo contrato de blocos dos outros tooltips da página.

var viewMonth = todayMonth();
/** @type {{ render: (month: string) => void, destroy: () => void } | null} */ let _plNav = null;
const _loader = createPageLoader({
  loading: () => plLoading, error: () => plError, content: () => plContent,
  errorMessage: json => PlanoModel.responseError(json),
});

// ─── ALOCAÇÃO DO PLANO CONSCIENTE ────────────────────────────────────────────

/** @param {{key?: string, text?: string, author: string, ref?: string|null}|null} quote */
function renderQuote(quote) {
  const text = PlanoModel.quoteText(quote);
  if (!text) { plQuoteEl.innerHTML = ''; return; }
  const ref = quote.ref
    ? ` · <a href="${esc(quote.ref)}" target="_blank" rel="noopener">${tx('quote.reference')}</a>`
    : '';
  plQuoteEl.innerHTML = `
    <div class="pl-quote">
      <div class="pl-quote-text">${esc(text)}</div>
      <div class="pl-quote-attr">— ${esc(quote.author || '')}${ref}</div>
    </div>`;
}

function _stateClass(pillar) {
  if (pillar.noCommitment || pillar.state === 'unavailable' || pillar.state === 'zero') return 'mute';
  if (pillar.state === 'ok') return 'ok';
  if (pillar.state === 'warn') return 'warn';
  return 'bad';
}

function _deficitHtml(view) {
  return view.deficitKind === 'allocation'
    ? _moneyText('composition.allocationDeficit', { value: view.deficitAmount })
    : _moneyText(PlanoModel.deficitKey(view), { uses: view.usesTotal, value: view.deficitAmount });
}

function _compositionNotes(view) {
  const notes = [];
  const hasExtra = view.extraordinaryIncome > 0;
  const hasLeftover = view.unallocated > 0 && view.leftoverFromIncome != null;
  if (view.hasWithdrawal) notes.push({
    type: 'warn',
    html: _moneyText('composition.withdrawal', { withdrawn: view.withdrawn })
      + (hasLeftover && !hasExtra ? _moneyText('composition.leftoverIncome', {
        unallocated: view.unallocated, income: view.leftoverFromIncome }) : ''),
  });
  if (hasExtra && hasLeftover) notes.push({
    type: 'extra',
    html: _moneyText('composition.leftoverIncomeExtra', {
      unallocated: view.unallocated,
      income: view.leftoverFromIncome,
      extraordinary: view.leftoverFromExtraordinary,
    }),
  });
  if (view.deficitAmount > 0) notes.push({
    type: 'deficit',
    html: _deficitHtml(view),
  });
  if (view.payrollPensionExtraordinary > 0) notes.push({
    type: 'extra',
    html: _moneyText('composition.payrollPensionExtraordinary', { amount: view.payrollPensionExtraordinary }),
  });
  return notes;
}

function _compositionSummary(view) {
  if (!view.available) return tr('composition.noIncomeSummary');
  const kindWord = {
    source: tr('composition.kindSource'),
    extraordinary: tr('composition.kindExtraordinary'),
    leftover: tr('composition.kindLeftover'),
    use: tr('composition.kindUse'),
    amortization: tr('composition.kindAmortization'),
    unknown: tr('composition.kindAmortization'),
  };
  const segments = view.segments.map(segment => (
    `${esc(segment.label)} (${kindWord[segment.key === 'extraordinaryIncome' ? 'extraordinary' : segment.kind]}) ${esc(segment.pctText)},`
    + ` <span class="prv">${fmtSigned(segment.amount)}</span>`
  ));
  const tail = view.deficitAmount <= 0 ? ''
    : view.deficitKind === 'allocation'
      ? _moneyText('composition.summaryAllocationDeficit', { value: view.deficitAmount })
      : ' ' + _deficitHtml(view);
  return _moneyText('composition.summaryIncome', { value: view.income })
    + `${segments.join('. ')}.${tail}${_otherPartsSummary(view)}`;
}

/** Decomposição de "Outros", que só o leitor de tela precisa: a legenda traz o total. */
function _otherPartsSummary(view) {
  if (!view.segments.some(segment => segment.key === 'other' && segment.amount !== 0)) return '';
  const parts = view.otherParts;
  const lines = [['Categorized', parts.categorized], ['Hidden', parts.hidden],
    ['Uncategorized', parts.uncategorized]].map(([name, value]) => {
    const label = tr('composition.tip.other' + name + 'Label');
    return Number.isFinite(value)
      ? tx('composition.tip.otherLine', { label, amount: fmtBRL(value) })
      : tx('composition.tip.otherLineUnavailable', { label });
  });
  const partial = [parts.categorized, parts.hidden, parts.uncategorized]
    .some(value => !Number.isFinite(value)) ? ' ' + tx('composition.tip.otherPartial') : '';
  return ` ${esc(tr('other'))}: ${lines.join('; ')}.${partial}`;
}

// A legenda nomeia TODA cor desenhada na barra, inclusive o contorno do déficit: a tabela de
// pilares logo abaixo não explica a hachura nem o contorno, e sem a legenda a cor era adivinhada.

/** Parcela cujo nome não diz tudo ganha explicação; nos pilares ela só repetiria o nome. */
function _legendTipAttrs(segment) {
  const tip = PlanoModel.compositionSegmentTip(segment);
  return tip === segment.label ? '' : ` tabindex="0" data-tooltip="${esc(tip)}"`;
}

function _legendItemHtml(segment) {
  const source = segment.kind === 'source';
  return `<span class="pl-composition-item"${_legendTipAttrs(segment)}>
    <span class="rpt-dot${source ? ' rpt-dot--hatch' : ''}" style="${source ? '--sw:' : 'background:'}var(${segment.colorKey})"></span>
    <span>${esc(segment.label)}</span><b class="prv">${fmtSigned(segment.amount)}</b>
  </span>`;
}

/** O contorno vermelho: quanto os usos passam do que entrou. */
function _overLegendHtml(view) {
  if (!view.available || view.deficitKind !== 'income') return '';
  const label = view.extraordinaryIncome > 0 ? 'composition.overIncomeLegend' : 'composition.overBaseLegend';
  return `<span class="pl-composition-item pl-composition-item--over" tabindex="0" data-tooltip="${tx('composition.tip.over')}">
    <span class="rpt-dot pl-dot-over"></span>
    <span>${tx(label)}</span><b class="prv">${fmtBRL(view.deficitAmount)}</b>
  </span>`;
}

/** Marcos de eixo (tique na faixa + rótulo); sem nenhum visível o eixo some. */
function _compositionAxisHtml(view) {
  const marks = [];
  if (view.showZeroMarker) {
    marks.push({ cls: 'zero', pct: view.zeroPct, align: view.zeroAlign, text: tx('composition.origin') });
  }
  if (view.showIncomeMarker) {
    marks.push({ cls: 'income', pct: view.incomeMarkerPct, align: view.incomeAlign, text: tx('composition.baseIncome') });
  }
  if (view.showShortfallMarker) {
    marks.push({ cls: 'shortfall', pct: view.incomeMarkerPct, align: view.incomeAlign, text: tx('composition.shortfall') });
  }
  if (!marks.length) return '<div class="pl-composition-axis" aria-hidden="true" hidden></div>';
  const labels = marks.map(mark => `
      <span class="pl-composition-mark pl-composition-${mark.cls}" data-align="${mark.align}" style="left:${mark.pct}%">${mark.text}</span>`).join('');
  return `
    <div class="pl-composition-axis" aria-hidden="true">${labels}
    </div>`;
}

function _compositionTicksHtml(view) {
  const ticks = [];
  if (view.showZeroMarker) ticks.push(view.zeroPct);
  if (view.showIncomeMarker) ticks.push(view.incomeMarkerPct);
  return ticks.map(pct => `<span class="pl-composition-tick" style="left:${pct}%"></span>`).join('');
}

function _compositionHtml(view) {
  // Parcela zerada não vira retângulo de largura zero na track (o inset de 1px
  // pintaria um risco), mas continua na legenda: "Investimentos R$ 0,00" é um
  // dado, e some-lo da legenda mudaria o conjunto de entidades sem avisar.
  //
  // A faixa não tem texto interno: nome, percentual e valor vivem na legenda e
  // no tooltip, em corpo legível, e a altura de 14px deixa a composição como
  // leitura secundária dos quatro pilares da tabela.
  const segments = view.segments.filter(segment => segment.widthPct > 0).map(segment => {
    const source = segment.kind === 'source';
    // Fonte declara `--sw` em vez de `background`: o atalho `background` inline
    // zeraria o `background-image` da hachura, que mora no CSS.
    const paint = source ? `--sw:var(${segment.colorKey})` : `background:var(${segment.colorKey})`;
    const name = `${esc(segment.label)} ${esc(segment.pctText)}, ${esc(fmtSigned(segment.amount))}`;
    return `
    <span class="pl-composition-segment pl-composition-segment--${esc(segment.key)}${source ? ' pl-composition-segment--source' : ''}"
      style="left:${segment.startPct}%;width:${segment.widthPct}%;${paint}"
      role="img" aria-label="${name}" data-tooltip="${esc(PlanoModel.compositionSegmentTip(segment))}"></span>`;
  }).join('');
  // Cauda de déficit: no Tracking o rombo é a parte da pilha além das fontes
  // (receita-base + extraordinária), marcada por contorno para não apagar a cor
  // da entidade que está por baixo. O marco da receita-base continua separado
  // no eixo. No Envelope a falta é de alocação, não de gasto: uma régua no limite
  // da receita nomeia o snapshot, sem inventar uma cauda que o gasto não tem.
  const overflow = view.deficitKind === 'income'
    ? `<span class="pl-composition-overflow" style="left:${view.deficitStartPct}%" aria-hidden="true"></span>`
    : '';
  const shortfall = view.showShortfallMarker
    ? `<span class="pl-composition-shortfall-rule" style="left:${view.incomeMarkerPct}%" aria-hidden="true"></span>`
    : '';
  const axis = _compositionAxisHtml(view);
  const summary = view.segments.filter(segment => segment.amount !== 0)
    .map(_legendItemHtml).join('') + _overLegendHtml(view);
  const notes = _compositionNotes(view);
  const track = view.available
    ? `<div class="pl-composition-track">${segments}${overflow}${shortfall}${_compositionTicksHtml(view)}</div>`
    : `<div class="pl-composition-unavailable">${tx('composition.noIncome')}</div>`;
  return `
    <section class="pl-composition" role="group" aria-labelledby="pl-composition-title" aria-describedby="pl-composition-summary">
      <div class="pl-composition-top">
        <div class="pl-composition-head">
          <h3 id="pl-composition-title">${tx('composition.title')}</h3>
        </div>
        <div class="pl-composition-bar">
          ${track}
          ${axis}
        </div>
      </div>
      <div class="pl-composition-summary-list">${summary}</div>
      ${notes.map(note => `<p class="pl-composition-note pl-composition-note--${note.type}">${note.html}</p>`).join('')}
      <p id="pl-composition-summary" class="sr-only">${_compositionSummary(view)}</p>
    </section>`;
}

// Sem scroller: a spec §5 diz "não há tabela rolável" nas três faixas.
//
// Quatro linhas, sempre. §3.2: "O scorecard contém somente os quatro pilares.
// `Outros` e `Não alocado` pertencem à reconciliação da barra e à legenda, não
// viram falsos pilares."
//
// CINCO COLUNAS, SEM MEDIDOR POR LINHA: Pilar | Valor | % da base | Teto/alvo |
// Situação. A coluna Progresso e as barras repetiam em desenho o que valor,
// percentual e meta já dizem em texto; o vão que era do medidor agora é da
// coluna Teto/alvo, que carrega regra e valor sem espremer.
const SCORE_COLS = 'minmax(116px, 160px) minmax(104px, 150px) 72px '
  + 'minmax(120px, 190px) minmax(150px, 220px)';

/** Célula do pilar. Com detalhe (Investimentos), o nome é o botão que o abre, e a explicação
 * passa para ele: um `tabindex` no nome dentro do botão seria um foco aninhado em outro. */
function _pillarCellHtml(pillar) {
  const attr = ` data-tooltip="${esc(PlanoModel.pillarTip(pillar))}"`;
  if (!pillar.parts) {
    return `<span class="pl-score-name trunc"${attr} tabindex="0">${esc(pillar.label)}</span>`;
  }
  const id = 'pl-parts-' + esc(pillar.key);
  return `<button type="button" class="pl-score-toggle" aria-expanded="false" aria-controls="${id}"`
    + ` data-dobra="plano.partes-${esc(pillar.key)}" data-dobra-hidden${attr}>`
    + `<span class="pl-score-name trunc">${esc(pillar.label)}</span>`
    + '<svg class="chev-row" aria-hidden="true"><use href="#chev-icon"/></svg></button>';
}

/** Detalhe do pilar: atravessa a linha inteira, para não espremer as parcelas numa coluna. */
function _partsHtml(pillar, openParts) {
  if (!pillar.parts) return '';
  const items = pillar.parts.items.map(item => `<li><span>${esc(item.label)}</span>`
    + `${item.payslip ? payslipBadge() : ''}<b class="prv">${esc(item.amountText)}</b></li>`).join('');
  return `<div class="pl-parts-panel" id="pl-parts-${esc(pillar.key)}" data-part-key="${esc(pillar.key)}"`
    + `${openParts.has(pillar.key) ? '' : ' hidden'}><ul>${items}</ul></div>`;
}

/** Diferença não explicada nos descontos do holerite: fica à vista com a página fechada.
 * @param {any} data */
function _unexplainedHtml(data) {
  const view = PlanoModel.payslipClosingView(data);
  return view?.unexplained
    ? `<p class="pl-unexplained">${tx('payslip.unexplainedNote')}: `
      + `<b class="prv">${esc(view.unexplained)}</b></p>` : '';
}

/** @param {any[]} pillars
 * @param {boolean} [plan] mês futuro: o valor é o orçado (ou o aporte agendado)
 * @param {Set<string>} [openParts] detalhes de composição abertos no telefone */
function _scorecardHtml(pillars, plan, openParts = new Set(), isCurrent = false) {
  const rows = pillars.map(pillar => {
    const state = _stateClass(pillar);
    const amount = pillar.amount == null ? '—' : _plannedText(pillar.amount);
    const subPrv = pillar.targetRuleMoney ? '' : ' prv';
    // Sem compromisso, quem explica é a Situação: aqui só o traço, com nome para o leitor.
    const target = pillar.mode === 'floor' && pillar.reason === 'not_configured' ? '—' : pillar.noCommitment
      ? '<span class="pl-cell-main" aria-hidden="true">—</span>'
        + `<span class="sr-only">${tx('target.none')}</span>`
      : pillar.targetAmount == null
      ? `<span class="pl-cell-main">—</span><span class="pl-cell-sub">${tx('target.noRule')}</span>`
      : `<span class="pl-cell-main">${pillar.targetKindLabel
        ? `<span class="pl-target-kind">${esc(pillar.targetKindLabel)}</span> ` : ''}`
        + `<span class="${pillar.targetRuleMoney ? 'prv' : ''}">${esc(pillar.targetRule)}</span></span>`
        + (pillar.targetSub
          ? `<span class="pl-cell-sub${subPrv}">${esc(pillar.targetSub)}</span>`
          : '');
    // A temporalidade do mês corrente não some: ela sai do texto visual (que
    // fica curto) e entra no nome acessível da célula. O badge do cabeçalho já
    // a mostra para quem enxerga; leitor de tela ouve a mesma ressalva aqui.
    const statusAria = isCurrent && pillar.ok != null
      ? ` aria-label="${esc(pillar.statusText + ' — ' + tx('month.inProgress'))}"` : '';
    return `
      <div class="dtable-row pl-score-row pl-score-row--${state}" role="row"
        data-pillar="${esc(pillar.key)}">
        <span role="cell" class="pl-score-pillar" style="--pl-pillar-color:var(${pillar.colorKey})">
          ${_pillarCellHtml(pillar)}
        </span>
        <span role="cell" class="num prv pl-score-value">
          <span class="pl-score-amount">${amount}</span>
        </span>
        <span role="cell" class="num pl-score-atual">${esc(pillar.pctText)}</span>
        <span role="cell" class="num pl-cell2 pl-score-target">${target}</span>
        <span role="cell" class="pl-score-status"${statusAria}>
          <span class="pl-cell-main pl-state--${state}">${esc(pillar.statusText)}</span>
          ${pillar.mode === 'floor' && pillar.reason === 'not_configured'
            ? `<a href="/configuracao?aba=contas">${tx('pillar.configure')}</a>` : ''}
        </span>
        ${_partsHtml(pillar, openParts)}
      </div>`;
  }).join('');
  return `
    <div class="dtable pl-score" role="table" style="--cols:${SCORE_COLS}"
      aria-label="${tx('score.aria')}">
      <div class="dtable-hd" role="row">
        <span role="columnheader">${tx('score.pillar')}</span>
        <span role="columnheader" class="num">${plan ? tx('score.budgeted') : tx('score.value')}</span>
        <span role="columnheader" class="num" data-tooltip="${tx('score.ofBaseTip')}">${tx('score.ofBase')}</span>
        <span role="columnheader" class="num" tabindex="0" data-tooltip="${tx('score.targetTip')}">${tx('score.target')}</span>
        <span role="columnheader" class="pl-score-status-hd">${tx('score.status')}</span>
      </div>${rows}
    </div>`;
}

/** Empregador e parcelas de FGTS/contrapartida. O detalhe mora no painel
 * expansível da base — nunca na tabela de pilares. */
function _payrollDetailHtml(data) {
  const notes = PlanoModel.payrollNotes(data);
  if (!notes.employerAmount) return '';
  const parts = notes.employerItems.length
    ? `<span class="pl-payroll-parts">${notes.employerItems.map(item =>
      `<span>${esc(item.label)} <b class="prv">${esc(item.amountText)}</b></span>`).join(' · ')}</span>`
    : '';
  return `<p class="pl-payroll-note pl-payroll-employer pl-payroll-detail">`
    + `<span>${esc(notes.employerDetail)}</span>${parts}</p>`;
}

function _payrollNoSlipHtml(data) {
  const notes = PlanoModel.payrollNotes(data);
  return notes.noSlip
    ? `<p class="pl-payroll-note pl-payroll-note--none">${esc(notes.noSlip)}</p>` : '';
}

/** Uma linha de "Ver cálculo". */
function _baseRowHtml(row) {
  const tip = row.tip ? ` data-tooltip="${esc(row.tip)}" tabindex="0"` : '';
  return `
    <li class="pl-base-row${row.kind === 'component' ? '' : ' pl-base-row--' + row.kind}">
      <span class="pl-base-lbl"><span${tip}>${esc(row.label)}</span>`
    + `${row.payslip ? ' ' + payslipBadge() : ''}</span>
      <span class="num${row.kind === 'subtotal' ? '' : ' prv'}">${row.text}</span>
    </li>`;
}

/** Linhas da base, com o destino dos descontos recuado sob eles. Método sem a linha dos
 * descontos (mediana) a ganha no fim: o destino deles não depende de como a base se formou.
 * @param {any[]} rows @param {any} closing saída de `payslipClosingView` */
function _baseRowsHtml(rows, closing) {
  if (!closing) return rows.map(_baseRowHtml).join('');
  const all = rows.some(row => row.key === 'withheld') ? rows : [...rows, {
    key: 'withheld', label: tr('base.withheld'), text: fmtSigned(closing.retained),
    kind: 'component', payslip: true, tip: tr('payslip.withheldTip'),
  }];
  const terms = closing.terms.map(term => _baseRowHtml({
    label: term.label, text: term.amountText, tip: term.tip, kind: 'term',
  })).join('');
  return all.map(row => _baseRowHtml(row) + (row.key === 'withheld' ? terms : '')).join('');
}

/** Formação da base: um painel sob demanda junto do cabeçalho, sem cartão
 * independente nem repetição do total. A receita-base do cabeçalho é a mesma
 * referência dos percentuais (`pillarBase`); o painel decompõe essa base em
 * parcelas canônicas e explica o método. */
function renderBase(data) {
  if (!plBase) return;
  const view = PlanoModel.baseFormationView(data);
  const rows = _baseRowsHtml(view.rows, PlanoModel.payslipClosingView(data));
  plBase.innerHTML = `
    <div class="pl-base-panel" id="pl-base-body" hidden>
      <h3 class="pl-base-title" id="pl-base-title">${tx('base.title')}</h3>
      <ul class="pl-base-list">${rows}</ul>
      ${view.note ? `<p class="pl-base-note">${esc(view.note)}</p>` : ''}
      ${_payrollNoSlipHtml(data)}
      ${_payrollDetailHtml(data)}
    </div>`;
}

/** Controle "Ver cálculo" (lembrado por aparelho, `data-dobra`) numa linha própria logo abaixo da receita-base (não no
 * canto do cabeçalho, onde ficava fora do alcance do polegar e colado à
 * manchete), alinhado à direita com o número; o painel abre logo abaixo. O painel fica no fluxo do
 * cabeçalho (não num cartão separado) e o botão nativo carrega o disclosure:
 * `aria-expanded`, `aria-controls` e foco de teclado sem inventar um segundo
 * padrão de interação. */
function _mountBaseToggle() {
  const bar = plHead?.querySelector('.pl-base-bar');
  if (!bar) return;
  // Recriar o botão a cada render derrubaria o foco do teclado na revalidação.
  if (bar.querySelector('.pl-base-toggle')) {
    Dobras.restore(bar);
    return;
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'pl-base-toggle';
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', 'pl-base-body');
  button.dataset.dobra = 'plano.base-calculo';
  button.dataset.dobraPadrao = 'fechado';
  button.dataset.dobraHidden = '';
  button.innerHTML = `<span>${tx('base.disclosure')}</span>`
    + '<svg class="chev" aria-hidden="true"><use href="#chev-icon"/></svg>';
  bar.replaceChildren(button);
  Dobras.restore(bar);
}

/** Rótulo do "Expandir tudo"; coluna sem valor nem lançamento não o oferece (os grupos seguem
 * abríveis). Compra e estorno que se anulam são movimento e mantêm o botão.
 * @param {any[]} groups */
function _expandLabel(groups) {
  const moved = groups.some(group => (group.categories ?? [])
    .some(c => c.spent || c.planned || c.transactions?.length));
  return moved ? tr('category.expandAll') : '';
}

const _CATEGORY_COLORS = { fixed: '--seg-fixos', guiltFree: '--seg-guilt', other: '--seg-other' };
const _CATEGORY_LABELS = { fixed: () => context.fmt.pillarLabel('fixed'), guiltFree: () => context.fmt.pillarLabel('guiltFree'), other: () => tr('other') };

/** Cabeçalho e superfície de uma coluna de categorias (Fixos/Gasto livre/Outros).
 * Os grupos continuam recolhíveis dentro de UMA superfície agrupada — o cartão
 * por grupo virava onze molduras soltas e escondia a leitura por pilar. */
function _categoryColumnHtml(key, groupsHtml, totalHtml, expandLabel) {
  if (!groupsHtml) return '';
  const label = (_CATEGORY_LABELS[key] || (() => key))();
  return `<section class="pl-cat-col pl-cat-col--${esc(key)}" data-col-key="${esc(key)}" style="--pl-col-color:var(${_CATEGORY_COLORS[key] || '--border'})" aria-label="${esc(label)}">
    <div class="pl-cat-col-hd">
      <h3 class="rpt-title pl-cat-col-title">${esc(label)}</h3>
      <div class="pl-cat-col-meta">
        <div class="pl-cat-col-sums">${totalHtml}</div>
        ${expandLabel ? `<button type="button" class="btn btn--ghost sec-expand-all">${esc(expandLabel)}</button>` : ''}
      </div>
    </div>
    <div class="cat-group-grid">${groupsHtml}</div>
  </section>`;
}

/** Legenda dos selos de grupo, só com os símbolos que estão na página.
 * @param {string} html colunas já montadas @param {boolean} isEnvelope */
function _pillLegendHtml(html, isEnvelope) {
  const kinds = [
    ['pill--bad', '#icon-warn', isEnvelope ? 'category.legendNegative' : 'category.legendOver'],
    [isEnvelope ? 'pill--warn' : 'pill--action', '#icon-alert',
      isEnvelope ? 'category.legendDrawdown' : 'category.legendNoBudget'],
  ];
  const items = kinds.filter(([cls]) => html.includes(`cat-gpill ${cls}`)).map(([cls, icon, key]) =>
    `<li><span class="pl-legend-mark ${cls}"><svg width="10" height="10" fill="none" aria-hidden="true">`
    + `<use href="${icon}"/></svg></span>${tx(key)}</li>`).join('');
  return items ? `<ul class="pl-cats-legend">${items}</ul>` : '';
}

function _categoryShell(mainHtml, otherHtml, isEnvelope = false) {
  return `<h2 class="sec-title pl-cats-title">${tx('categories.title')}</h2>`
    + _pillLegendHtml(mainHtml + otherHtml, isEnvelope)
    + `<div class="pl-cats-grid">${mainHtml}</div>`
    + (otherHtml ? `<div class="pl-cats-other">${otherHtml}</div>` : '');
}

/** O selo do mês: quanto dele já passou; mês futuro diz que só há orçado. */
function _monthPillHtml(future) {
  if (future) return `<span class="pill pill--mute pl-month-note">${tx('month.future')}</span>`;
  const progress = PlanoModel.monthProgress(viewMonth);
  if (!progress) return '';
  const text = progress.closed ? tx('month.elapsedClosed')
    : tx('month.elapsed', { percent: progress.percent });
  return `<span class="pill pill--mute pl-month-progress"`
    + ` data-tooltip="${tx('month.elapsedTip')}">${text}</span>`;
}

function renderBig4(data) {
  const current = viewMonth === todayMonth();
  const future = data.regime === 'future';
  const pillars = PlanoModel.pillarViews(data, current);
  const label = monthLabel(viewMonth, 'title');

  // O título da seção NÃO repete a receita-base: o cabeçalho da página já a
  // mostra, poucos pixels acima ("receita-base projetada R$ 10.000,00 · orçado
  // …"). No telefone as duas apareciam uma sob a outra, e o título ainda
  // quebrava em duas colunas com o "·" pendurado no fim da primeira.
  // O MÊS SAI DAQUI: o month-nav duas faixas acima já o diz, e ele aparecia
  // três vezes em três faixas empilhadas — nav, título e nota —, ~53px de uma
  // tela de 844px para um fato dado uma vez. A nota "Mês em andamento" desce
  // para a MESMA linha. O título vive DENTRO da superfície mensal (como no
  // mockup) e veste o eyebrow interno `.rpt-title`, o mesmo dos cards de
  // Agendamentos, sem filete. O mês e o estado continuam no NOME ACESSÍVEL:
  // quem navega por cabeçalhos não tem o month-nav ao alcance dos olhos.
  const stateNote = current ? tx('month.inProgress') : (future ? tx('month.future') : '');
  const monthAria = tx('month.aria', { month: label }) + (stateNote ? ' · ' + stateNote : '');
  plBig4Hd.innerHTML = `<div class="pl-plan-hd">`
    + `<h2 class="rpt-title pl-plan-title" aria-label="${esc(monthAria)}">${tx('month.title')}</h2>`
    + _monthPillHtml(future) + '</div>';

  const sameMonth = plBig4.dataset.month === viewMonth;
  const openParts = new Set(sameMonth
    ? [...plBig4.querySelectorAll('.pl-parts-panel:not([hidden])')]
      .map(node => /** @type {HTMLElement} */ (node).dataset.partKey || '')
    : []);
  plBig4.dataset.month = viewMonth;
  // A composição (fontes × usos) é leitura do que aconteceu: mês futuro só tem o
  // scorecard, com o orçado no lugar do realizado.
  plBig4Body.innerHTML = (future ? '' : _compositionHtml(PlanoModel.compositionView(data, monthLabel(viewMonth, 'short'))))
    + _scorecardHtml(pillars, future, openParts, current)
    + (future ? '' : _unexplainedHtml(data));
}

// ─── HISTÓRICO DO PLANO (stacked bar % da receita-base + tabela) ─────────────

var B4H_PILLARS = [
  { key: 'fixed',      label: pillarLabel('fixed'),      colorKey: '--seg-fixos' },
  { key: 'guiltFree',  label: pillarLabel('guiltFree'),  colorKey: '--seg-guilt' },
  { key: 'savings',    label: pillarLabel('savings'),    colorKey: '--seg-res' },
  { key: 'investment', label: pillarLabel('investment'), colorKey: '--seg-inv' },
  { key: 'other',      label: tr('other'),   colorKey: '--seg-other' },
  { key: 'unallocated', label: tr('unallocated'), colorKey: '--seg-free' },
];

/** Estado da Evolução: carregando, erro acionável ou nada. O `catch {}` antigo
 * engolia a falha do `/api/horizonte` e deixava o card vazio sem explicação.
 * @param {'idle'|'loading'|'error'} state */
function _setB4hStatus(state) {
  if (!plB4hStatus) return;
  if (state === 'idle') {
    plB4hStatus.hidden = true;
    plB4hStatus.className = '';
    plB4hStatus.innerHTML = '';
    return;
  }
  plB4hStatus.hidden = false;
  if (state === 'loading') {
    plB4hStatus.className = 'empty';
    plB4hStatus.textContent = tr('history.loading');
    return;
  }
  plB4hStatus.className = 'db-error';
  plB4hStatus.innerHTML = esc(tr('history.error'))
    + ' <button type="button" class="btn btn--ghost" data-b4h-retry>'
    + esc(tr('history.retry')) + '</button>';
  const retry = plB4hStatus.querySelector('[data-b4h-retry]');
  if (retry) retry.addEventListener('click', function () { loadHorizonte(); }, { once: true });
}

function renderBig4History(big4) {
  if (!plB4hChart || !plB4hSummary) return;
  if (!big4 || !big4.history || !big4.history.length) {
    // Sem série o card fica com o estado vazio, sem canvas nem legenda.
    plB4hChart.hidden = false;
    if (b4hCanvas?.parentElement) b4hCanvas.parentElement.hidden = true;
    if (plB4hLegend) plB4hLegend.hidden = true;
    plB4hSummary.innerHTML = emptyState(tr('history.empty'));
    _setB4hStatus('idle');
    return;
  }
  plB4hChart.hidden = false;
  if (b4hCanvas?.parentElement) b4hCanvas.parentElement.hidden = false;
  if (plB4hLegend) plB4hLegend.hidden = false;
  var historyData = PlanoModel.historyView(big4);
  var history = historyData.rows;
  var visiblePillars = B4H_PILLARS.filter(function (p) {
    return history.some(m => m[p.key] != null && m[p.key].reason !== 'not_configured');
  });

  // Legenda canônica, gerada do MESMO catálogo que alimenta as séries. Era
  // markup escrito à mão no partial, e por isso não acompanhou a hachura: a
  // mesma entidade saía hachurada na composição e lisa aqui. O swatch hachurado
  // só aparece na série que de fato tem mês de resgate no período — swatch que
  // não espelha nenhum mark é ruído.
  if (plB4hLegend) {
    var seriesByKeyLeg = Object.fromEntries(historyData.series.map(function (s) { return [s.key, s]; }));
    plB4hLegend.innerHTML = legendHtml(visiblePillars.map(function (p) {
      return {
        label: p.label,
        color: 'var(' + p.colorKey + ')',
        hatch: (seriesByKeyLeg[p.key].values || []).some(function (v) { return v < 0; }),
      };
    }).concat([{ label: tr('history.partialLegend') }]));
  }

  // Resumo sr-only: o dado do gráfico em texto. Existia como tabela visível
  // abaixo do canvas e foi removida por repetir o gráfico linha a linha — mas
  // sem isto o dado deixaria de existir para leitor de tela, já que o
  // `aria-label` do canvas descreve o gráfico, não os valores.
  plB4hSummary.innerHTML = chartSummary(tr('history.summary'),
    history.map(function (m) {
      var partes = visiblePillars.map(function (p) {
        var pillar = m[p.key];
        return p.label + ' ' + (!pillar || pillar.pct == null ? tr('history.noData') : percent(pillar.pct));
      });
      return {
        label: monthLabel(m.monthKey, 'short') + (m.partial ? tr('history.partialMonth') : ''),
        value: tr('history.incomeParts', { value: fmtBRL(m.income), parts: partes.join(', ') }),
      };
    }));

  // Gráfico reconciliado: despesas, fluxos líquidos e saldo não alocado.
  // A rejeição do Chart.js precisa chegar à tela: sem o `catch`, a Evolução
  // ficava vazia e sem qualquer sinal de falha.
  _setB4hStatus('loading');
  var canvas = b4hCanvas;
  var gen = b4hDrawGen;
  Charts.ensureChartJs().then(function () {
    _drawBig4HistoryChart(historyData, visiblePillars, canvas, gen);
    if (gen === b4hDrawGen) _setB4hStatus('idle');
  }).catch(function () {
    if (gen !== b4hDrawGen) return;
    // Sem a biblioteca não há o que desenhar: o canvas em branco sai da tela.
    if (canvas?.parentElement) canvas.parentElement.hidden = true;
    _setB4hStatus('error');
  });
}

/** Barras empilhadas da Evolução do plano. @param {any} historyData saída de
 * `PlanoModel.historyView` @param {any[]} visiblePillars
 * @param {HTMLCanvasElement|null} canvas @param {number} gen */
function _drawBig4HistoryChart(historyData, visiblePillars, canvas, gen) {
  // Teardown ou outra visita já invalidou este desenho: o canvas de destino
  // não é mais o desta geração.
  if (!canvas || gen !== b4hDrawGen) return;
  var history = historyData.rows;
  Charts.destroyChart(window.Chart.getChart(canvas));
  var labels = historyData.labels;
  var narrow = Charts.isNarrowPeriod(canvas.clientWidth, history.length);
  var seriesByKey = Object.fromEntries(historyData.series.map(function (series) { return [series.key, series]; }));
  var colorsByKey = {
    fixed: Charts.cssVar('--seg-fixos'),
    guiltFree: Charts.cssVar('--seg-guilt'),
    investment: Charts.cssVar('--seg-inv'),
    savings: Charts.cssVar('--seg-res'),
    other: Charts.cssVar('--seg-other'),
    unallocated: Charts.cssVar('--seg-free'),
  };
  var datasets = visiblePillars.map(function (p) {
    return {
      label: p.label,
      data: seriesByKey[p.key].values,
      // Mês negativo é RESGATE — fonte, não uso — e sai hachurado, como na
      // composição acima. Sem isso a única diferença entre um aporte e um
      // resgate era o lado do zero, e a mesma entidade aparecia hachurada em
      // cima e lisa aqui embaixo, na mesma tela.
      backgroundColor: Charts.signedFill(colorsByKey[p.key]),
      borderColor: Charts.cssVar('--surface2'),
      borderWidth: 2,
      borderRadius: 0,
    };
  });
  var c = Charts.chartColors();
  new window.Chart(canvas, {
    type: 'bar',
    data: { labels: labels.wide, datasets: datasets },
    options: Charts.defaultOptions({
      // A densidade troca ANTES do update que o resize dispara (mesmo
      // contrato do gráfico de finais de semana, web/insights.js).
      onResize: function (_chart, size) { narrow = Charts.isNarrowPeriod(size.width, history.length); },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: function (ctx) {
              var m = history[ctx.dataIndex];
              var pillarDef = visiblePillars[ctx.datasetIndex];
              if (!pillarDef) return ctx.dataset.label + ': ' + percent(ctx.raw);
              var pillar = m[pillarDef.key];
              if (!pillar) return ctx.dataset.label + ': —';
              if (!context.fmt.isJudgedPillar(pillarDef.key, pillar)) {
                const status = pillar.ok == null ? '' : ' · ' + context.t('common:pillars.noScheduledContribution');
                return ctx.dataset.label + ': ' + percent(pillar.pct) + status + (m.partial ? tr('history.partial') : '');
              }
              return tr('history.rule', { label: ctx.dataset.label, percent: percent(pillar.pct),
                kind: tr(pillarDef.key === 'fixed' || pillarDef.key === 'guiltFree' ? 'cap.label' : 'target.label'),
                operator: pillarDef.key === 'fixed' || pillarDef.key === 'guiltFree' ? '≤' : '≥',
                target: percent(pillar.target), status: pillar.ok ? '✓' : '✗', partial: m.partial ? tr('history.partial') : '' });
            },
          },
        },
      },
      scales: {
        // Sem girar: no telefone o rótulo encurta (mês, e o ano onde começa).
        x: { stacked: true, grid: { display: false }, ticks: {
          color: c.muted, font: Charts.chartFont(), maxRotation: 0, autoSkip: false,
          callback: function (_value, index) { return narrow ? labels.narrow[index] : labels.wide[index]; },
        } },
        y: { stacked: true, min: historyData.axis.min, max: historyData.axis.max,
          grid: { color: function (ctx) { return ctx.tick.value === 0 ? c.text : c.border; } },
          ticks: { color: c.muted, callback: function (v) { return percent(v); } } },
      },
    }),
  });
}

const _EVOLUCAO_URL = '/api/horizonte?recorte=evolucao';

/** O bloco big4 do `/api/horizonte` falhou nesta leitura? Falha de outro bloco
 * não impede a Evolução; uma resposta com histórico incompleto não pode ser
 * confundida com "sem histórico". @param {any} data */
function _big4Incomplete(data) {
  return !!data && Array.isArray(data.incompleteBlocks) && data.incompleteBlocks.indexOf('big4') !== -1;
}

async function loadHorizonte() {
  _setB4hStatus('loading');
  // Resposta ou revalidação de uma carga anterior não escreve na visita atual.
  var gen = ++b4hLoadGen;
  try {
    var result = await cachedFetch(_EVOLUCAO_URL, {
      onUpdate: function (fresh) {
        if (gen !== b4hLoadGen || !fresh || !fresh.ok || _big4Incomplete(fresh)) return;
        renderBig4History(fresh.big4);
      },
      // Falha do big4 não serve de cache: o "tentar de novo" vai à rede em vez
      // de reapresentar o histórico incompleto.
      usable: function (data) { return !!data && data.ok !== false && !_big4Incomplete(data); },
    });
    if (gen !== b4hLoadGen) return;
    if (!result || !result.data || !result.data.ok || _big4Incomplete(result.data)) {
      _setB4hStatus('error');
      return;
    }
    renderBig4History(result.data.big4);
  } catch {
    if (gen === b4hLoadGen) _setB4hStatus('error');
  }
}

// ─── ALERTAS (Categorias) ────────────────────────────────────────────────────

/** Linha "Configuração do plano" do card de Atenção: o que falta ou sobra na
 * classificação dos pilares. @param {any} attention @param {any} classification */
function _configurationBannerHtml(attention, classification) {
  const configRows = [];
  if (attention.fixedMissing) {
    configRows.push(`<div class="kv-row"><span class="kv-lbl">${tx('config.fixedMissing')}</span><span class="kv-val">categorias.fixos</span></div>`);
  }
  if (attention.guiltFreeMissing) {
    configRows.push(`<div class="kv-row"><span class="kv-lbl">${tx('config.guiltFreeMissing')}</span><span class="kv-val">categorias.gastoLivre</span></div>`);
  }
  if (attention.overlapCount > 0) {
    const overlapNames = (classification.overlaps ?? []).map(item => item.category).filter(Boolean).join(', ');
    configRows.push(`<div class="kv-row"><span class="kv-lbl">${tx('config.overlap', { names: overlapNames || context.number(attention.overlapCount) })}</span><span class="kv-val">${tx('config.fixedWins')}</span></div>`);
  }
  if (attention.unmatched.length > 0) {
    configRows.push(`<div class="kv-row"><span class="kv-lbl">${tx('config.unmatched', { names: attention.unmatched.join(', ') })}</span><span class="kv-val">${tx('config.review')}</span></div>`);
  }
  if (attention.otherSpend > 0) {
    configRows.push(`<div class="kv-row"><span class="kv-lbl">${tx('config.otherExpense')}</span><span class="kv-val prv">${fmtBRL(attention.otherSpend)}</span></div>`);
  }
  const coverage = classification.coverage?.pct;
  const coverageText = coverage == null ? '' : tr('config.coverage', { percent: percent(coverage) });
  return `
    <div class="collapse-banner" id="configuration-banner" data-dobra-container>
      <button type="button" class="collapse-banner-hdr"
              aria-expanded="false" aria-controls="configuration-body"
              data-dobra="plano.configuracao" data-dobra-hidden data-keep="banner:configuration"
              data-tooltip="${tx('config.tooltip')}">
        <svg class="banner-icon${attention.configurationMinor ? '' : ' banner-icon--warn'}" width="14" height="14" fill="none" aria-hidden="true"><use href="${attention.configurationMinor ? '#icon-info' : '#icon-warn'}"/></svg>
        <span class="collapse-banner-title">${tx('config.title')}</span>
        <span class="collapse-banner-total">${esc(coverageText || tr('config.review'))}</span>
        <svg class="chev" aria-hidden="true"><use href="#chev-icon"/></svg>
      </button>
      <div class="collapse-banner-body" id="configuration-body" hidden>${configRows.join('')}</div>
    </div>`;
}

/** Casca de um banner do card de Atenção. O corpo é escondido por `hidden`,
 * como os demais painéis recolhíveis desta página.
 * @param {{id: string, title: string, total: string, totalClass?: string,
 *   icon: string, iconClass?: string, tooltip: string, rows: string}} banner */
function _alertBannerHtml(banner) {
  return `
      <div class="collapse-banner" id="${banner.id}-banner" data-dobra-container>
        <button type="button" class="collapse-banner-hdr"
                aria-expanded="false" aria-controls="${banner.id}-body"
                data-dobra="plano.alerta-${banner.id}" data-dobra-hidden data-keep="banner:${banner.id}"
                data-tooltip="${banner.tooltip}">
          <svg class="banner-icon${banner.iconClass ? ' ' + banner.iconClass : ''}" width="14" height="14" fill="none" aria-hidden="true"><use href="${banner.icon}"/></svg>
          <span class="collapse-banner-title">${banner.title}</span>
          <span class="collapse-banner-total${banner.totalClass ? ' ' + banner.totalClass : ''}">${banner.total}</span>
          <svg class="chev" aria-hidden="true">
            <use href="#chev-icon"/>
          </svg>
        </button>
        <div class="collapse-banner-body" id="${banner.id}-body" hidden>
          ${banner.rows}
        </div>
      </div>`;
}

/** @param {any} u */
function _unplannedBannerHtml(u) {
  const rows = (u.zeroBudget ?? []).map(c => `
      <div class="kv-row">
        <span class="kv-lbl">${esc(c.name)}</span>
        <span class="kv-val prv">${fmtBRL(c.spent)}</span>
      </div>`).join('');

  const uncat = u.uncategorized ?? { count: 0, total: 0 };
  const uncatRow = uncat.count > 0 ? `
      <div class="kv-row muted">
        <span class="kv-lbl">${tx('alerts.uncategorized', { count: uncat.count, note: '\uE002' }).replace('\uE002', '<em>' + tx('alerts.mayChange') + '</em>')}</span>
        <span class="kv-val prv">${fmtBRL(uncat.total)}</span>
      </div>` : '';
  const totalText = u.total > 0
    ? fmtBRL(u.total)
    : tr('alerts.pending', { count: (u.zeroBudget ?? []).length + uncat.count });
  return _alertBannerHtml({
    id: 'unplanned', title: tx('alerts.review'), total: totalText,
    icon: '#icon-alert', iconClass: 'banner-icon--action', tooltip: tx('alerts.reviewTip'),
    rows: rows + uncatRow,
  });
}

/** @param {any} ob @param {boolean} isEnvelope */
function _exceededBannerHtml(ob, isEnvelope) {
  const rows = (ob.categories ?? []).map(c => `
      <div class="kv-row">
        <span class="kv-lbl">${esc(c.name)} <span class="collapse-banner-sub">${_moneyText(isEnvelope ? 'category.capacityValue' : 'category.planned', { value: c.budgeted })}</span></span>
        <span class="kv-val prv val-neg">${fmtBRL(c.excess)} <span class="collapse-banner-sub">${tx('alerts.over')}</span></span>
      </div>`).join('');
  return _alertBannerHtml({
    id: 'exceeded', title: tx('alerts.exceeded'),
    total: fmtBRL(ob.total), totalClass: 'prv val-neg', icon: '#icon-warn', iconClass: 'banner-icon--bad',
    tooltip: tx(isEnvelope ? 'alerts.exceededEnvelopeTip' : 'alerts.exceededTip'),
    rows,
  });
}

/** @param {any} attention */
function _overallocatedBannerHtml(attention) {
  const rows = attention.overallocated.map(item => `
      <div class="kv-row">
        <span class="kv-lbl">${tx('alerts.overallocatedRow')}</span>
        <span class="kv-val prv">${fmtBRL(item.amount)}</span>
      </div>`).join('');
  return _alertBannerHtml({
    id: 'overallocated', title: tx('alerts.overallocated'),
    total: fmtBRL(attention.overallocated.reduce((sum, item) => sum + (item.amount || 0), 0)),
    totalClass: 'prv', icon: '#icon-warn', iconClass: 'banner-icon--bad',
    tooltip: tx('alerts.overallocatedTip'), rows,
  });
}

/** @param {any} attention */
function _drawdownBannerHtml(attention) {
  const rows = attention.drawdown.map(item => `
      <div class="kv-row">
        <span class="kv-lbl">${esc(item.name)}</span>
        <span class="kv-val prv">${fmtBRL(item.amount)}</span>
      </div>`).join('');
  return _alertBannerHtml({
    id: 'drawdown', title: tx('alerts.drawdown'),
    total: fmtBRL(attention.drawdown.reduce((sum, item) => sum + (item.amount || 0), 0)),
    totalClass: 'prv', icon: '#icon-info', tooltip: tx('alerts.drawdownTip'), rows,
  });
}

/** Configuração neutra (100% classificado, sem pendências de classificação):
 * uma linha discreta, fora do bloco de alertas, com acesso à configuração. */
function _neutralConfigurationHtml(classification) {
  const coverage = classification?.coverage?.pct;
  const coverageText = coverage == null
    ? tr('config.review')
    : tr('config.coverage', { percent: percent(coverage) });
  return `<p class="pl-config-note">
    <svg width="12" height="12" fill="none" aria-hidden="true"><use href="#icon-info"/></svg>
    <span>${esc(coverageText)}</span>
    <a class="pl-config-link" href="/configuracao#plano">${tx('config.configure')}</a>
  </p>`;
}

function renderAlerts(data) {
  // Sem snapshot os avisos do Envelope não existem: silêncio passaria por "nada a ajustar".
  if (PlanoModel.envelopeUnavailable(data)) {
    plAlerts.innerHTML = _envelopeUnavailableHtml('category.snapshotUnavailable');
    _bindEnvelopeRetry(plAlerts);
    return;
  }
  const attention = PlanoModel.attentionView(data);
  const u = data.unplanned ?? { total: 0, zeroBudget: [], uncategorized: { count: 0, total: 0 } };
  const ob = data.overBudget ?? { total: 0, categories: [] };
  const classification = data.classification ?? {};
  const isEnvelope = data.budgetSemantics?.mode === 'envelope';

  const unplannedHtml = attention.hasUnplanned ? _unplannedBannerHtml(u) : '';
  // Sem linhas não há excedido a mostrar: `hasExceeded` sozinho já não inclui
  // sobrealocação, e a guarda evita um banner vazio com +R$ 0,00 vindo de
  // payload antigo ou de contagem sem detalhe.
  const exceededHtml = attention.hasExceeded && (ob.categories ?? []).length > 0
    ? _exceededBannerHtml(ob, isEnvelope) : '';
  const overallocatedHtml = isEnvelope && attention.overallocated.length > 0
    ? _overallocatedBannerHtml(attention) : '';
  const drawdownHtml = isEnvelope && attention.drawdown.length > 0
    ? _drawdownBannerHtml(attention) : '';
  // Configuração problemática fica no bloco, com o painel expansível. Classificação incompleta
  // sem problema é só uma linha discreta; 100% classificado não diz nada.
  const hasProblemConfiguration = attention.hasConfiguration && !attention.configurationMinor;
  const configurationHtml = hasProblemConfiguration
    ? _configurationBannerHtml(attention, classification) : '';
  const coveragePct = classification?.coverage?.pct;
  const incomplete = !hasProblemConfiguration && Number.isFinite(coveragePct)
    && coveragePct >= 95 && (coveragePct < 100 || attention.otherSpend > 0);
  const neutralHtml = incomplete ? _neutralConfigurationHtml(classification) : '';
  const hasRealPending = attention.hasUnplanned || Boolean(exceededHtml)
    || Boolean(overallocatedHtml) || Boolean(drawdownHtml) || hasProblemConfiguration;

  // Sem título vazio e sem transformar um estado saudável em problema.
  if (!hasRealPending) {
    plAlerts.innerHTML = neutralHtml;
    return;
  }

  // Um card, uma linha por pendência, na ordem da gravidade: excedido (o que
  // já passou do limite) antes do que só pede revisão. A cor fica no ícone —
  // três faixas tingidas empilhadas pesavam mais que o resto da página.
  plAlerts.innerHTML = `
    <h2 class="sec-title">
      <svg width="11" height="11" fill="none" aria-hidden="true"><use href="#icon-warn"/></svg>
      ${tr('alerts.adjust')}
    </h2>
    <div class="card card--flush attn-list">
      ${exceededHtml}
      ${overallocatedHtml}
      ${unplannedHtml}
      ${drawdownHtml}
      ${configurationHtml}
    </div>
    ${neutralHtml}`;
}

// ─── Event delegation (setup once, survives re-renders) ──────────────────────

function setupPlDelegation() {
  // Banners de "Atenção": o corpo é escondido por atributo `hidden`, não por
  // CSS de `.open` — daí o panelHidden. Delegação em plAlerts porque os banners
  // são reconstruídos a cada render (listener por banner morreria junto).
  initCollapsibles(plAlerts, {
    once: 'alertsDelegated',
    toggles: [{ header: '.collapse-banner-hdr', container: '.collapse-banner', panelHidden: true }],
  });

  // Detalhe do pilar: o painel é irmão das células e atravessa a linha.
  if (plBig4 && plBig4.dataset.partsDelegated !== 'true') {
    plBig4.dataset.partsDelegated = 'true';
    plBig4.addEventListener('click', function (event) {
      const target = /** @type {Element} */ (event.target);
      const button = target.closest('.pl-score-toggle');
      if (!button) return;
      const panel = document.getElementById(/** @type {HTMLElement} */ (button).getAttribute('aria-controls') || '');
      if (!panel) return;
      panel.hidden = !panel.hidden;
      button.setAttribute('aria-expanded', String(!panel.hidden));
      // `Dobras` marca o painel fechado com `aria-hidden`, e alvo assim não entra no Tab.
      panel.setAttribute('aria-hidden', String(panel.hidden));
      prepareTooltipTargets(panel);
    });
  }

  // "Ver cálculo": o botão nasce dentro do cabeçalho a cada render, então a delegação vive em
  // `plHead` e sobrevive à troca de conteúdo. A página só alterna; quem lembra a escolha por
  // aparelho é `Dobras` (`data-dobra`), que lê o estado depois deste handler.
  if (plHead && plHead.dataset.baseDelegated !== 'true') {
    plHead.dataset.baseDelegated = 'true';
    plHead.addEventListener('click', function (event) {
      const target = /** @type {Element} */ (event.target);
      const button = target.closest('.pl-base-toggle');
      if (!button) return;
      const open = button.getAttribute('aria-expanded') === 'true';
      button.setAttribute('aria-expanded', String(!open));
      const panel = document.getElementById(button.getAttribute('aria-controls') || '');
      if (!panel) return;
      panel.hidden = open;
      panel.setAttribute('aria-hidden', String(open));
    });
  }

  initCollapsibles(plCats, {
    once: 'planoDelegated',
    toggles: [
      // Linha de categoria com transações: o próprio elemento é o container.
      { header: '.cat-row--toggle' },
      { header: '.cat-hdr', container: '.cat-group' },
    ],
    // Cada coluna (Fixos / Gasto livre / Outros) tem o seu botão; o escopo é a
    // superfície da própria coluna, não a seção anterior inteira.
    expandAll: {
      button: '.sec-expand-all',
      container: '.cat-group',
      scope: function (btn) {
        return btn.closest('.pl-cat-col');
      },
    },
  });

  // Transações entram no DOM na primeira expansão da categoria. O listener vive
  // depois do initCollapsibles para ver a linha já com `.open`.
  if (plCats && plCats.dataset.catTxnsDelegated !== 'true') {
    plCats.dataset.catTxnsDelegated = 'true';
    function onExpand(event) {
      const target = /** @type {Element} */ (event.target);
      const row = target.closest('.cat-row--toggle');
      if (!row || !row.classList.contains('open')) return;
      ensureCatTransactions(row);
    }
    plCats.addEventListener('click', onExpand);
    plCats.addEventListener('keydown', onExpand);
  }
}

// ─── CABEÇALHO DE PÁGINA ─────────────────────────────────────────────────────

/** Cabeçalho de mês futuro: a receita-base dos percentuais e o orçado do mês.
 * Sem despesa — nada aconteceu ainda.
 * @param {any} data */
function renderFutureHead(data) {
  const expenses = PlanoModel.expenseView(data);
  const isEnvelope = expenses.budgetMode === 'envelope';
  const median = data.income?.pillarBaseKind === 'median';
  const base = data.income?.pillarBase ?? data.income?.effective ?? 0;
  mountPageHead(plHead, {
    label: median ? tr('head.baseMedian', { count: data.income?.referenceMonths ?? 6 }) : tr('head.futureExpected'),
    value: fmtBRL(base),
    tooltip: PlanoModel.headTip({
      future: true,
      mode: isEnvelope ? 'envelope' : 'tracking',
      kind: median ? 'median' : 'projected', income: data.income, base,
    }),
    ctxHtml: PlanoModel.envelopeUnavailable(data) ? ''
      : _moneyText(isEnvelope ? 'head.futureAllocated' : 'head.futureBudgeted', { value: expenses.budgeted }),
    judgment: null,
  });
  _mountBaseToggle();
}

/** O orçado (ou a capacidade) do contexto do cabeçalho; capacidade desconhecida é dita,
 * nunca R$ 0. @param {ReturnType<typeof PlanoModel.expenseView>} expenses
 * @param {boolean} current */
function _headBudgetHtml(expenses, current) {
  if (expenses.budgetMode !== 'envelope') {
    return _moneyText(current ? 'head.budgetCurrent' : 'head.budgetClosed', { value: expenses.budgeted });
  }
  if (expenses.funded == null) return ' · ' + tx('category.unavailable');
  return _moneyText(current ? 'head.capacityCurrent' : 'head.capacityClosed', { value: expenses.funded });
}

/** "sem os descontos do holerite" só quando há desconto que ficou de fora.
 * @param {{total: number, paid: number}} expenses @param {boolean} current */
function _paidKey(expenses, current) {
  const key = current ? 'head.paidCurrent' : 'head.paidClosed';
  return expenses.paid === expenses.total ? key : key + 'ExceptPayslip';
}

function renderHead(data) {
  if (!plHead) return;
  if (data.regime === 'future') { renderFutureHead(data); return; }
  const expenses = PlanoModel.expenseView(data);
  const isEnvelope = expenses.budgetMode === 'envelope';
  const current = viewMonth === todayMonth();
  // Fixos e Gasto livre NÃO entram aqui: os pilares do Plano Consciente, logo abaixo, já
  // mostram os dois com meta e meter. O contexto traz só a receita-base, que
  // não tem seção dona.
  // Mês em andamento: a base exibida é a MESMA dos percentuais (scorecard e
  // gráfico) — `pillarBase` = maior entre a mediana dos meses fechados e a
  // receita conhecida. O nome acompanha o método vencedor (CONTEXT.md).
  const pillarBaseKind = data.income?.pillarBaseKind
    ?? (data.income?.basis === 'projected' ? 'projected' : 'received');
  const basis = PlanoModel.headBaseLabel(data);
  const base = data.income?.pillarBase ?? data.income?.effective ?? 0;
  mountPageHead(plHead, {
    label: basis,
    value: fmtBRL(base),
    tooltip: PlanoModel.headTip({
      kind: pillarBaseKind,
      mode: isEnvelope ? 'envelope' : 'tracking', income: data.income, base,
    }),
    // Mês em andamento: a despesa termina HOJE e o orçado é do mês inteiro —
    // sem dizer os dois horizontes, o dia 8 parecia 27% do orçado gasto.
    ctxHtml: (isEnvelope
      ? _moneyText(current ? 'head.expenseCurrent' : 'head.expenseClosed', { value: expenses.total })
      : _moneyText(_paidKey(expenses, current), { value: expenses.paid }))
      + _headBudgetHtml(expenses, current),
    judgment: null,
  });
  _mountBaseToggle();
}

/** Orçado com o sinal: alocação negativa sai com o menos tipográfico. @param {number} value */
function _plannedText(value) {
  return value < 0 ? fmtSigned(value) : fmtBRL(value);
}

/** Aviso de orçamento não lido, com nova tentativa. @param {string} key texto do aviso */
function _envelopeUnavailableHtml(key) {
  return `<div class="empty-state pl-envelope-unavailable" role="status">
      <p>${tx(key)}</p>
      <button type="button" class="btn btn--ghost" data-planned-retry>${tx('category.plannedRetry')}</button>
    </div>`;
}

/** @param {HTMLElement} root */
function _bindEnvelopeRetry(root) {
  root.querySelector('[data-planned-retry]')
    ?.addEventListener('click', () => loadPlano(viewMonth), { once: true });
}

/** Mês futuro: o orçado por categoria, nos mesmos grupos e cartões da página.
 * Sem ponto de estado, barra nem transações — não há gasto a comparar.
 * @param {any} data */
function renderPlannedCategories(data) {
  if (PlanoModel.envelopeUnavailable(data)) {
    plCats.innerHTML = `<h2 class="sec-title pl-cats-title">${tx('categories.title')}</h2>`
      + _envelopeUnavailableHtml('category.plannedUnavailable');
    _bindEnvelopeRetry(plCats);
    return;
  }
  const sections = PlanoModel.plannedSections(data);
  if (!sections.length) {
    plCats.innerHTML = emptyState(tr('category.plannedEmpty'));
    return;
  }
  const column = section => {
    const groups = section.groups.map(group => `
      <div class="cat-group" data-dobra-container>
        <div class="cat-hdr" tabindex="0" role="button" aria-expanded="false"
             data-dobra="${esc(_groupDobra(section.key, group.group))}" data-dobra-padrao="fechado">
          <span class="cat-gname">${esc(group.group)}</span>
          <div class="cat-gright">
            <span class="cat-gtotal prv">${_plannedText(group.planned)}</span>
            <svg class="chev" aria-hidden="true"><use href="#chev-icon"/></svg>
          </div>
        </div>
        <div class="cat-body">${group.categories.map(category => `
          <div class="cat-row cat-row--plan">
            <div class="c-name">${esc(category.name)}</div>
            <div class="c-val prv"${category.planned < 0
              ? ` tabindex="0" data-tooltip="${tx('category.negativePlannedTip')}"` : ''}>${_plannedText(category.planned)}</div>
          </div>`).join('')}</div>
      </div>`).join('');
    return _categoryColumnHtml(section.key, groups,
      `<span class="pl-cat-col-total">${_moneyText('category.planned', { value: section.planned })}</span>`,
      _expandLabel(section.groups));
  };
  const main = sections.filter(section => section.key !== 'other').map(column).join('');
  const other = sections.filter(section => section.key === 'other').map(column).join('');
  plCats.innerHTML = _categoryShell(main, other);
}

/** Subtexto da categoria no Tracking: "de R$ X", mais o excesso. No telefone quem passou mostra
 * só o excesso, para o nome caber. @param {ReturnType<typeof PlanoModel.categoryLineView>} line */
function _trackingSubtext(line) {
  if (line.state === 'abatement') {
    return `<span class="c-sub-abatement">${tx('category.netAbatement')}</span>`;
  }
  if (line.state === 'noBudget') return `<span class="c-sub-review">${tx('category.noBudget')}</span>`;
  if (line.state === 'empty') return '';
  const budget = `<span class="c-sub-budget">${_moneyText('category.of', { value: line.budgeted })}</span>`;
  return line.state === 'over'
    ? `${budget} <span class="c-sub-excess">${_moneyText('category.excess', { value: line.excess })}</span>`
    : budget;
}

/** Chave estável da categoria: seção + grupo + nome. Só o nome do grupo se
 * repete entre pilares e fazia a expansão migrar de seção depois de revalidar.
 * @param {string} sectionKey @param {string} group @param {string} name */
/** Chave de recolhimento do grupo: tela + coluna + nome do grupo (o payload não traz id).
 * @param {string} sectionKey @param {string} group */
function _groupDobra(sectionKey, group) {
  return `plano.grupo.${sectionKey}.${group}`;
}

function _catKey(sectionKey, group, name) {
  return sectionKey + '\u001f' + group + '\u001f' + name;
}

/** Linhas de transação de uma categoria. Só entram no DOM quando a linha abre:
 * antes, todas as transações do mês eram montadas mesmo nos grupos recolhidos.
 * @param {any[]} txns */
function _catTxnsHtml(txns) {
  return `
          <div class="cat-txns">
            ${txns.map(t => {
              // A cor do lançamento vem da regra única: receita `val-pos`,
              // despesa `val-out`, transferência neutra. `signedValue` também
              // aplica o "+" canônico da entrada e o "−" da saída.
              const value = context.fmt.signedValue('flow', t.amount, { transfer: t.transfer === true });
              return `
              <div class="cat-txn">
                ${dateCellHtml(t.date, 'ct-date')}
                <span class="ct-payee">${esc(t.payee)}</span>
                <span class="ct-val prv ${value.cls}">${esc(value.text)}</span>
              </div>`;
            }).join('')}
          </div>`;
}

/** Cria as transações na primeira expansão (ou ao restaurar a expansão após
 * revalidar). @param {Element} row */
function ensureCatTransactions(row) {
  const el = /** @type {HTMLElement} */ (row);
  const next = el.nextElementSibling;
  if (next && next.classList.contains('cat-txns')) return;
  const txns = _catTxnsByKey.get(el.dataset.catKey || '');
  if (!txns || !txns.length) return;
  el.insertAdjacentHTML('afterend', _catTxnsHtml(txns));
}

/** Barra e subtexto no Envelope: a linha fala em capacidade e saldo.
 * @param {any} c @param {any} budget saída de `categoryBudgetView` */
function _envelopeLine(c, budget) {
  if (!budget.snapshotAvailable) {
    return { state: tr('category.unavailableTitle'), sub: tx('category.unavailable'),
      bar: `<div class="meter meter--empty" aria-label="${tx('category.unavailable')}"></div>` };
  }
  const over = budget.availableBalance < 0;
  const drawdown = budget.state === 'drawdown';
  const hasCapacity = Number.isFinite(budget.capacity) && budget.capacity > 0;
  const barPct = hasCapacity ? Math.max(0, Math.min(100, pct(c.spent, budget.capacity))) : 0;
  const color = over ? 'var(--red-h)' : drawdown ? 'var(--amber-l)' : 'var(--green-l)';
  const sub = over
    ? `<span class="c-sub-excess">${_moneyText('category.negative', { value: Math.abs(budget.availableBalance) })}</span>`
    : drawdown
      ? `<span class="c-sub-warn">${_moneyText('category.drawdown', { value: c.spent - (budget.allocated || 0) })}</span>`
      : _moneyText('category.balance', { value: budget.availableBalance || 0 });
  return { sub,
    state: tr(over ? 'category.negativeTitle' : drawdown ? 'category.drawdownTitle' : 'category.coveredTitle'),
    bar: `<div class="meter"><div class="meter-fill" style="width:${barPct}%;background:${color}"></div></div>` };
}

/** Barra e subtexto no Tracking. @param {ReturnType<typeof PlanoModel.categoryLineView>} line */
function _trackingLine(line) {
  const sub = _trackingSubtext(line);
  const titles = { noBudget: 'noBudgetTitle', over: 'overBudgetTitle', warn: 'nearLimitTitle',
    ok: 'withinBudgetTitle' };
  const state = titles[line.state] ? tr('category.' + titles[line.state]) : '';
  if (line.state === 'over') {
    const budgetPct = +(line.budgeted / line.spent * 100).toFixed(2);
    return { sub, state, bar: `<div class="meter">
            <div class="meter-seg" style="left:0;width:${budgetPct}%;background:var(--amber-l);border-radius:2px 0 0 2px"></div>
            <div class="meter-seg" style="left:${budgetPct}%;width:${(100 - budgetPct).toFixed(2)}%;background:var(--red-h);border-radius:0 2px 2px 0"></div>
          </div>` };
  }
  const color = line.state === 'noBudget' ? 'var(--accent-h)'
    : line.state === 'warn' ? 'var(--amber-l)' : 'var(--green-l)';
  return { sub, state,
    bar: `<div class="meter"><div class="meter-fill" style="width:${line.barPct}%;background:${color}"></div></div>` };
}

/** Uma linha de categoria, nos dois modos: o mesmo HTML no render e na revalidação.
 * @param {any} c
 * @param {{sectionKey: string, groupName: string, budgetMode: string}} ctx */
function _catRowHtml(c, ctx) {
  const catKey = _catKey(ctx.sectionKey, ctx.groupName, c.name);
  const txns = c.transactions || [];
  const hasTxns = txns.length > 0;
  if (hasTxns) _catTxnsByKey.set(catKey, txns);
  const rowAttrs = hasTxns
    ? ` data-cat-key="${esc(catKey)}" tabindex="0" role="button" aria-expanded="false" data-dobra-container`
      + ` data-dobra="plano.categoria.${esc(ctx.sectionKey)}.${esc(ctx.groupName)}.${esc(c.name)}" data-dobra-padrao="fechado"`
    : '';
  const chev = hasTxns ? `<svg class="chev-row" aria-hidden="true"><use href="#chev-icon"/></svg>` : '';
  const isEnvelope = ctx.budgetMode === 'envelope';
  const empty = _isEmptyCategory(c, ctx);
  const view = isEnvelope
    ? _envelopeLine(c, PlanoModel.categoryBudgetView(c, 'envelope'))
    : _trackingLine(PlanoModel.categoryLineView(c, ctx.sectionKey));
  const state = view.state ? `<span class="sr-only">, ${esc(view.state)}</span>` : '';
  const rowClass = (empty ? ' cat-row--plan' : '') + (hasTxns ? ' cat-row--toggle' : '');
  const valueTip = c.spent < 0 ? ` data-tooltip="${tx('category.netAbatementTip')}"` : '';
  return `
          <div class="cat-row${rowClass}"${rowAttrs}>
            <div class="c-name"><span class="c-name-text">${esc(c.name)}</span>${state}${chev}</div>
            <div class="c-val prv"${valueTip}>${isEnvelope ? fmtBRL(c.spent) : fmtSigned(c.spent)}</div>
            ${empty ? '' : `${view.bar}<div class="c-sub">${view.sub}</div>`}
          </div>`;
}

/** Sem gasto nem orçamento (no Envelope, sem capacidade, gasto nem saldo).
 * @param {any} c @param {{sectionKey: string, budgetMode: string}} ctx */
function _isEmptyCategory(c, ctx) {
  if (c.transactions?.length) return false;
  if (ctx.budgetMode !== 'envelope') return PlanoModel.categoryLineView(c, ctx.sectionKey).empty;
  const budget = PlanoModel.categoryBudgetView(c, 'envelope');
  return budget.snapshotAvailable && budget.capacity === 0 && budget.spent === 0
    && budget.availableBalance === 0;
}

/** Linhas do grupo, com as zeradas recolhidas numa linha só.
 * @param {any[]} categories
 * @param {{sectionKey: string, groupName: string, budgetMode: string}} ctx */
function _catRowsHtml(categories, ctx) {
  const sorted = categories.slice().sort((a, b) => b.spent - a.spent);
  const rows = sorted.filter(c => !_isEmptyCategory(c, ctx)).map(c => _catRowHtml(c, ctx)).join('');
  const zeros = sorted.filter(c => _isEmptyCategory(c, ctx));
  if (!zeros.length) return rows;
  return rows + `<details class="cat-zeros">
          <summary>${tx('category.zeros', { count: zeros.length })} · `
    + `<span class="cat-zeros-show">${tx('category.show')}</span>`
    + `<span class="cat-zeros-hide">${tx('category.hide')}</span></summary>
          ${zeros.map(c => _catRowHtml(c, ctx)).join('')}
        </details>`;
}

/** Selos do grupo: excedido é o estado grave; sem orçamento (ou saldo trazido gasto, no
 * Envelope) pede revisão. O tooltip explica; o nome acessível conta.
 * @param {any[]} categories
 * @param {{sectionKey: string, budgetMode: string}} ctx */
function _groupPillsHtml(categories, ctx) {
  const isEnvelope = ctx.budgetMode === 'envelope';
  const states = categories.map(c => (isEnvelope
    ? PlanoModel.categoryBudgetView(c, 'envelope').state
    : PlanoModel.categoryLineView(c, ctx.sectionKey).state));
  const pill = (count, cls, icon, label, tipKey) => (count > 0
    ? `<span class="cat-gpill ${cls}" role="img" aria-label="${label}" data-tooltip="${tx(tipKey)}">`
      + `<svg width="10" height="10" fill="none" aria-hidden="true"><use href="${icon}"/></svg>${count}</span>`
    : '');
  const over = states.filter(state => state === (isEnvelope ? 'overspent' : 'over')).length;
  const review = states.filter(state => state === (isEnvelope ? 'drawdown' : 'noBudget')).length;
  return pill(over, 'pill--bad', '#icon-warn',
    tx(isEnvelope ? 'category.overEnvelope' : 'category.overTracking', { count: over }),
    isEnvelope ? 'category.overEnvelopeTip' : 'category.overTip')
    + pill(review, isEnvelope ? 'pill--warn' : 'pill--action', '#icon-alert',
      tx(isEnvelope ? 'category.drawdownCount' : 'category.noBudgetCount', { count: review }),
      isEnvelope ? 'category.drawdownTip' : 'category.noBudgetTip');
}

/** Cabeçalho e corpo de um grupo de categorias, recolhível.
 * @param {{key: string, dobra: string, name: string, extra: string, total: string,
 *   rows: string, tip?: string}} group */
function _groupHtml(group) {
  const tip = group.tip ? ` data-tooltip="${esc(group.tip)}"` : '';
  return `
      <div class="cat-group" data-group-key="${esc(group.key)}" data-dobra-container>
        <div class="cat-hdr" tabindex="0" role="button" aria-expanded="false"
             data-dobra="${esc(group.dobra)}" data-dobra-padrao="fechado"${tip}>
          <span class="cat-gname">${esc(group.name)}</span>
          <div class="cat-gright">
            ${group.extra}
            <span class="cat-gtotal prv">${group.total}</span>
            <svg class="chev" aria-hidden="true"><use href="#chev-icon"/></svg>
          </div>
        </div>
        <div class="cat-body">${group.rows}</div>
      </div>`;
}

/** Os descontos do holerite que são despesa, para os grupos de Fixos somarem o pilar. Não é
 * categoria do orçamento: sem orçado, sem selo de revisão e fora de "O que ajustar".
 * @param {any} data */
function _payslipGroupHtml(data) {
  const view = PlanoModel.payslipExpenses(data);
  if (!view) return '';
  const rows = view.items.map(item => `
          <div class="cat-row cat-row--plan">
            <div class="c-name"><span${item.tip ? ` tabindex="0" data-tooltip="${esc(item.tip)}"` : ''}>`
    + `${esc(item.label)}</span></div>
            <div class="c-val prv">${fmtSigned(item.amount)}</div>
          </div>`).join('');
  return _groupHtml({ key: 'fixed\u001fholerite', dobra: 'plano.holerite',
    name: tr('payslipExpenses.title'), tip: tr('payslipExpenses.tip'), extra: payslipBadge(),
    total: fmtSigned(view.total), rows });
}

/** Alvo que tinha o foco antes de regerar as categorias: o redesenho troca o
 * DOM, e o mesmo alvo é reencontrado depois pelo seletor e pela chave estável.
 * @returns {{selector: string, key: string}|null} */
function _captureCatFocus() {
  const active = document.activeElement;
  if (!active || !plCats.contains(active)) return null;
  const focusedRow = active.closest('.cat-row--toggle');
  const focusedHeader = active.closest('.cat-hdr');
  const focusedExpandAll = active.closest('.sec-expand-all');
  if (focusedExpandAll) {
    const column = /** @type {HTMLElement|null} */ (focusedExpandAll.closest('.pl-cat-col'));
    return { selector: '.sec-expand-all', key: column?.dataset.colKey || '' };
  }
  if (focusedRow) return { selector: '.cat-row--toggle', key: /** @type {HTMLElement} */ (focusedRow).dataset.catKey || '' };
  if (focusedHeader) {
    const group = focusedHeader.closest('.cat-group');
    return { selector: '.cat-hdr', key: group ? /** @type {HTMLElement} */ (group).dataset.groupKey || '' : '' };
  }
  return null;
}

/** Devolve o foco ao alvo capturado por `_captureCatFocus`, se ele ainda existir.
 * @param {{selector: string, key: string}|null} focused */
function _restoreCatFocus(focused) {
  if (!focused || !focused.key) return;
  const match = [...plCats.querySelectorAll(focused.selector)].find(function (el) {
    if (focused.selector === '.sec-expand-all')
      return /** @type {HTMLElement|null} */ (el.closest('.pl-cat-col'))?.dataset.colKey === focused.key;
    const key = focused.selector === '.cat-row--toggle'
      ? /** @type {HTMLElement} */ (el).dataset.catKey
      : /** @type {HTMLElement} */ (el.closest('.cat-group') || el).dataset.groupKey;
    return key === focused.key;
  });
  if (match) /** @type {HTMLElement} */ (match).focus();
}

function renderCategories(data) {
  const budgetMode = data?.budgetSemantics?.mode || 'tracking';
  _catTxnsByKey = new Map();

  const focused = _captureCatFocus();
  const openZeros = new Set([...plCats.querySelectorAll('.cat-zeros[open]')]
    .map(node => /** @type {HTMLElement} */ (node.closest('.cat-group')).dataset.groupKey));

  /** @param {any} group @param {string} sectionKey */
  function catGroupHtml(group, sectionKey) {
    if (!group.categories?.length) return '';
    const ctx = { sectionKey, groupName: group.group, budgetMode };
    return _groupHtml({
      key: sectionKey + '\u001f' + group.group, dobra: _groupDobra(sectionKey, group.group),
      name: group.group, extra: _groupPillsHtml(group.categories, ctx),
      total: fmtSigned(group.spent), rows: _catRowsHtml(group.categories, ctx),
    });
  }

  /** @param {any[]} groups @param {string} sectionKey @param {number} total
   * @param {string} [tail] */
  function columnHtml(groups, sectionKey, total, tail = '') {
    const rows = groups.map(group => catGroupHtml(group, sectionKey)).join('') + tail;
    return _categoryColumnHtml(sectionKey, rows,
      `<span class="pl-cat-col-total prv">${fmtSigned(total)}</span>`,
      tail ? tr('category.expandAll') : _expandLabel(groups));
  }

  const payslip = _payslipGroupHtml(data);
  const main = [
    data.fixos?.groups?.length || payslip
      ? columnHtml(data.fixos?.groups ?? [], 'fixed', data.fixos.spent, payslip) : '',
    data.guiltFree?.groups?.length
      ? columnHtml(data.guiltFree.groups, 'guiltFree', data.guiltFree.spent) : '',
  ].join('');
  // Reembolso pode zerar ou negativar o total do grupo: o que decide a coluna é haver categoria
  // com movimento ou orçamento, não o sinal do total.
  const otherGroups = (data.other?.groups ?? []).filter(g => g.categories?.length);
  const otherCtx = { sectionKey: 'other', budgetMode };
  const hasOther = otherGroups.some(g => g.categories.some(c => !_isEmptyCategory(c, otherCtx)));
  const other = hasOther ? columnHtml(otherGroups, 'other', data.other?.spent ?? 0) : '';
  // Sem grupos não há seção nem título vazio.
  plCats.innerHTML = main || other
    ? _categoryShell(main, other, budgetMode === 'envelope') : '';
  plCats.querySelectorAll('.cat-group').forEach(function (group) {
    const zeros = group.querySelector('.cat-zeros');
    if (zeros && openZeros.has(/** @type {HTMLElement} */ (group).dataset.groupKey)) {
      zeros.setAttribute('open', '');
    }
  });

  // As transações só existem no DOM com a linha aberta: reaplica a escolha do aparelho já,
  // sem esperar o observador, e cria as transações das linhas que voltaram abertas.
  Dobras.restore(plCats);
  plCats.querySelectorAll('.pl-cat-col').forEach(function (column) {
    const button = column.querySelector('.sec-expand-all');
    if (button) syncExpandAllLabel(button, [...column.querySelectorAll('.cat-group')]);
  });
  plCats.querySelectorAll('.cat-row--toggle.open').forEach(ensureCatTransactions);
  _restoreCatFocus(focused);
}

function loadPlano(month) {
  viewMonth = month;
  return _loader.load(`/api/plano?month=${month}`, {
    onData: _renderPlano,
    retry: function () { loadPlano(month); },
    // Resposta parcial não serve de cache: o "tentar de novo" vai à rede.
    usable: function (data) { return /** @type {{incomplete?: boolean}} */ (data).incomplete !== true; },
  });
}

/** @typedef {import('./data-contract').DataSuccess<'/api/plano'>} PlanoData */
/** @param {PlanoData} json */
function _renderPlano(json) {
  _plNav.render(viewMonth);
  // Ordem de render = ordem de exibição: a frase fecha a página e é a última.
  // (A Evolução do plano, entre as categorias e a frase, chega por
  // /api/horizonte em paralelo — ver loadHorizonte.)
  // A base é renderizada antes do cabeçalho: o controle "Ver cálculo" restaura a escolha
  // do aparelho sobre o painel, que já precisa existir.
  renderBase(json);
  renderHead(json);
  renderBig4(json);
  // Mês futuro: avisos de não planejado e de estouro são do realizado, e as
  // categorias mostram só o orçado.
  if (json.regime === 'future') {
    plAlerts.innerHTML = '';
    renderPlannedCategories(json);
  } else {
    renderAlerts(json);
    renderCategories(json);
  }
  renderQuote(json.quote);
  revealContent({ loading: plLoading, content: plContent, head: plHead });
  // O conteúdo nasce oculto: preparar antes do reveal não enxerga a caixa dos
  // alvos e os deixa fora do Tab. Depois de visível, eles recebem o foco.
  prepareTooltipTargets(plContent);
}

// ─── INIT / TEARDOWN (Pages registry) ────────────────────────────────────────

/**
 * @param {HTMLElement} _root
 */
function initPlano(_root) {
  plLoading  = document.getElementById('pl-loading');
  plError    = document.getElementById('pl-error');
  plContent  = document.getElementById('pl-content');
  initScrollShadow(plContent);
  plHead     = document.getElementById('pl-head');
  plBase     = document.getElementById('pl-base');
  plBig4Hd   = document.getElementById('pl-big4-hd');
  plBig4     = document.getElementById('pl-big4');
  plBig4Body = document.getElementById('pl-big4-body');
  plQuoteEl  = document.getElementById('pl-quote-el');
  plAlerts   = document.getElementById('pl-alerts');
  plCats     = document.getElementById('pl-cats');
  plB4hChart = document.getElementById('pl-b4h-chart');
  plB4hSummary = document.getElementById('pl-b4h-summary');
  plB4hLegend  = document.getElementById('pl-b4h-legend');
  plB4hStatus  = document.getElementById('pl-b4h-status');
  b4hCanvas  = /** @type {HTMLCanvasElement|null} */ (document.getElementById('b4h-canvas'));

  // Deep link do sino: o alerta do Plano é sempre do mês corrente, mesmo que a
  // última visita SPA tenha deixado outro mês lembrado.
  const requestedMonth = new URLSearchParams(window.location.search).get('month');
  viewMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth || '')
    ? /** @type {string} */ (requestedMonth) : getViewMonth({ future: true });

  _plNav = mountMonthChrome({
    mountEl: document.getElementById('pl-nav-mount'),
    scrollEl: document.getElementById('db-scroll'),
    month: viewMonth,
    // Mês futuro mostra o orçado: o teto é o último mês com orçado.
    page: 'plano',
    urlsFor: _monthUrls,
    onMonth: loadPlano,
    onRefresh: function () { return Promise.all([loadPlano(viewMonth), loadHorizonte()]); },
  });

  setupPlDelegation();
  initTooltip();
  return Promise.all([loadPlano(viewMonth), loadHorizonte()]);
}

function teardownPlano() {
  _loader.invalidate();
  // O Chart.js guarda listeners e animação no canvas: sem destroy, cada visita
  // ao Plano deixa mais uma instância viva. A geração sobe antes para que o
  // desenho ainda pendente de `ensureChartJs` não pinte no canvas novo.
  b4hDrawGen++;
  b4hLoadGen++;
  if (b4hCanvas && window.Chart) Charts.destroyChart(window.Chart.getChart(b4hCanvas));
  plLoading = plError = plContent = plHead = null;
  plBase = plBig4Hd = plBig4 = plBig4Body = plQuoteEl = plAlerts = plCats = null;
  plB4hChart = plB4hSummary = plB4hLegend = plB4hStatus = null;
  b4hCanvas = null;
  if (_plNav) _plNav.destroy();
  _plNav = null;
}

/** URLs que a página busca para um mês — o que o aquecimento deixa no aparelho.
 * @param {string} month @returns {import('./data-contract').CacheUrl[]} */
function _monthUrls(month) {
  return [`/api/plano?month=${month}`];
}

// ─── PAGES REGISTRY ──────────────────────────────────────────────────────────

window.Pages = window.Pages || {};
window.Pages['plano'] = {
  init: initPlano,
  teardown: teardownPlano,
  prefetch: function () {
    return Promise.all([
      prefetchMonths(_monthUrls, 'plano'),
      // Com o histórico já guardado, o Plano fechado não precisa revalidá-lo.
      cachedFetch(_EVOLUCAO_URL, { revalidate: false, usable: data => !_big4Incomplete(data) }),
    ]);
  },
};
})();
