/* dashboard.js — renderização do Dashboard, a página do mês. */
/* Depende de app.js: esc e os formatadores globais já estão em escopo. */
(function () {
'use strict';
// @ts-check

var Charts = window.Charts;
const context = /** @type {any} */ (globalThis).Locale;
const DM = globalThis.DashboardModel.createForLocale(context);
const tr = (key, params = {}) => context.t('dashboard:' + key, params);
const tx = (key, params = {}) => esc(tr(key, params));

// ─── DOM REFS ─────────────────────────────────────────────────────────────────

/** @type {HTMLElement|null} */ let dashLoading      = null;
/** @type {HTMLElement|null} */ let dashError        = null;
/** @type {HTMLElement|null} */ let dashContent      = null;
/** @type {HTMLElement|null} */ let dashHead         = null;
/** @type {HTMLElement|null} */ let dashHorizonteEl  = null;
/** @type {HTMLElement|null} */ let dashNavMount     = null;

// ─── STATE ─────────────────────────────────────────────────────────────────────────────────

let viewMonth = todayMonth();
/** @type {{ render: (month: string) => void, destroy: () => void } | null} */ let _dashNav = null;
const _loader = createPageLoader({
  loading: () => dashLoading, error: () => dashError, content: () => dashContent,
  errorMessage: json => DM.responseError(json),
});
// Segurança (/api/seguranca) é o recorte leve do mês ativo — carregada só
// quando o mês exibido é o corrente do servidor, reaproveitada ao voltar de
// outro mês e revalidada no refresh.
/** @type {any} */ let _horizonte = null;
/** Mês e dia de referência informados pelo servidor: o relógio do aparelho
 * pode estar em outro fuso/mês. Só o /api/dashboard escreve neste par.
 * @type {string|null} */
let _serverMonth = null;
/** @type {string|null} */ let _serverToday = null;
/** Época da montagem: callback de uma montagem encerrada não repovoa o par. */
let _serverRefEpoch = 0;
/** A resposta de rede do Dashboard já confirmou o par nesta montagem? */
let _serverRefConfirmed = false;
/** A entrada abriu no mês padrão (relógio do aparelho): na primeira resposta
 * fresca, o mês do servidor manda. Navegação explícita nunca é corrigida. */
let _initialMonthAuto = false;
/** A correção de entrada só vale na primeira montagem do documento: voltar à
 * página nesta SPA preserva o mês lembrado, mesmo que seja o do aparelho. */
let _mountedOnce = false;
/** @type {'idle'|'loading'|'ready'|'error'} */ let _safetyState = 'idle';
let _safetyGeneration = 0;
// O Dashboard já pintou? Só então a Segurança que chega depois tem onde se renderizar.
let _dashRendered = false;
/** Três linhas do mês (`allocation.monthResult`) — a MESMA summary alimenta a
 * manchete e o cabeçalho do Destino. @type {any|null} */
let _monthResult = null;
/** Alocação e KPI de despesa média/dia do /api/dashboard, usados pelo Sankey e
 * pelo Resumo renderizados a partir do /api/mes (que não os carrega).
 * @type {any|null} */
let _dashAllocation = null;
/** @type {any|null} */
// O reveal do Dashboard espera o /api/mes, que corre EM PARALELO com
// /api/dashboard. Sem isso o topo (Destino/Fluxo/Calendário) só entrava depois
// do reveal e "pipocava" por cima de Últimas/Agendamentos. Os quatro estados:
//   _mesPayload        — último payload de /api/mes (só o do mês exibido é usado);
//   _mesSettledMonth   — mês cujo /api/mes TERMINOU (ok ou falha), destrava o reveal;
//   _contentMonth      — mês que _renderDashboard pintou e aguarda reveal;
//   _revealedMonth     — mês cujo conteúdo já está visível (re-render no SWR);
//   _chartsReady       — Chart.js + fontes prontos (o render do Fluxo mede texto).
/** @type {{month: string, data: any}|null} */ let _mesPayload = null;
/** @type {string|null} */ let _mesSettledMonth = null;
/** @type {string|null} */ let _contentMonth = null;
/** Mês cujo erro está na tela: o reveal não pode apagá-lo (o pedido já terminou). */
/** @type {string|null} */ let _mesErrorMonth = null;
/** @type {string|null} */ let _revealedMonth = null;
let _chartsReady = false;
/** Respostas de /api/mes carregam a geração do load que as pediu: uma resposta
 * de mês antigo que chega depois não pode sobrescrever o payload nem destravar
 * o reveal do mês atual. */
let _mesGeneration = 0;
/** Assinatura do último desenho de /api/mes (mês + payload + Chart.js): a
 * mesma resposta não redesenha duas vezes quando os gráficos já estão prontos. */
/** @type {string|null} */ let _mesRenderSig = null;
/** @type {ReturnType<typeof setTimeout>|null} */ let _revealTimer = null;
/** Teto para o reveal não ficar refém de um /api/mes travado. */
const MES_REVEAL_TIMEOUT_MS = 1200;

// ─── HELPERS DE APRESENTAÇÃO ─────────────────────────────────────────────────

/** Manchete de caixa do cabeçalho. Em Tracking é a folga até o salário
 * (`DashboardModel.folgaView`, com a decomposição no tooltip). Em Envelope, a
 * cota diária do pool até o fim do mês; com o pool negativo a manchete é o
 * próprio buraco — dividir um descoberto pelos dias restantes produz um
 * "−R$ 1.500,00/dia" que não quer dizer nada. O juízo fica na borda do
 * cabeçalho (`DM.cashJudgment`), não no número.
 * @param {any} dailyBudget @param {string} month
 * @returns {{label: string, value: string, valueTone?: 'neg', unit?: string, ctx?: string, tooltip: string,
 *   forecastIncome?: {label: string, value: string, tooltip: string}|null}|null} */
function _cashHeadline(dailyBudget, month) {
  if (!dailyBudget) return null;
  if (dailyBudget.mode !== 'envelope') return DM.folgaView(dailyBudget);
  const dLast = String(_lastDayOfMonth(month)).padStart(2, '0');
  const end = tr('head.until', { date: fmtDayMonth(month + '-' + dLast) });
  const tooltip = DM.envelopeTip(dailyBudget, month);
  if (dailyBudget.available !== true) {
    return { label: tr('head.available'), value: tr('head.unavailable'), unit: tr('head.perDay'), ctx: end, tooltip };
  }
  const c = dailyBudget.components;
  if ((c.available ?? 0) < 0) {
    return { label: tr('head.shortfall', { date: fmtDayMonth(month + '-' + dLast) }), value: context.fmt.signedValue('short', c.available).text, tooltip };
  }
  const perDay = dailyBudget.perDay;
  return { label: tr('head.available'), value: (perDay < 0 ? '−' : '') + fmtBRL(Math.abs(perDay)), unit: tr('head.perDay'),
    ctx: end, tooltip };
}

/** @param {string} monthStr YYYY-MM @returns {number} */
function _lastDayOfMonth(monthStr) {
  const [y, m] = monthStr.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}

/** @param {string} isoA @param {string} isoB @returns {number} dias de A até B (ambos YYYY-MM-DD, comparados em UTC p/ evitar deslocamento de fuso). */
function _daysBetween(isoA, isoB) {
  const a = new Date(isoA + 'T00:00:00Z');
  const b = new Date(isoB + 'T00:00:00Z');
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

/** Dias até o domingo da semana de `iso`, inclusive (0 quando já é domingo).
 * @param {string} iso @returns {number} */
function _daysUntilSunday(iso) {
  return (7 - new Date(iso + 'T00:00:00Z').getUTCDay()) % 7;
}

/** @param {unknown} value @returns {value is string} */
function _isMonthKey(value) {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/** Mês em andamento de referência: o do servidor quando conhecido. */
function _currentMonth() { return _serverMonth || todayMonth(); }

/** Hoje de referência (YYYY-MM-DD): o do servidor quando conhecido. */
function _currentToday() { return _serverToday || todayISO(); }

/** @param {unknown} value @returns {value is string} */
function _isDateKey(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** Par mês/data do Dashboard. Os dois campos precisam ser válidos e do mesmo
 * mês; payload legado sem `today` continua aceito só pelo mês.
 * @param {any} json @returns {{month: string, today: string|null}|null} */
function _dashboardServerRef(json) {
  const month = _isMonthKey(json?.currentMonth) ? json.currentMonth : null;
  const today = _isDateKey(json?.today) ? json.today : null;
  if (month && today && today.slice(0, 7) !== month) return null;
  if (!month && !today) return null;
  return { month: month || today.slice(0, 7), today };
}

/** A candidata é mais nova (ou igual) à referência vigente? Datas ISO comparam
 * em ordem lexicográfica; payload sem data só vence se não houver data vigente.
 * @param {{month: string, today: string|null}} next
 * @param {{month: string, today: string|null}|null} current */
function _refWins(next, current) {
  if (!current) return true;
  if (next.today && current.today) return next.today >= current.today;
  if (next.today) return true;
  if (current.today) return false;
  return next.month >= current.month;
}

/**
 * Atualiza o par mês/data exclusivamente a partir do /api/dashboard.
 * Cache válido só inicializa a referência provisória; a resposta de rede da
 * geração ativa confirma o par e nunca rebaixa a maior data já vista.
 * @param {any} json @param {boolean} fresh @param {number} epoch
 * @returns {{applied: boolean, changed: boolean, monthChanged: boolean}}
 */
function _applyDashboardRef(json, fresh, epoch) {
  const none = { applied: false, changed: false, monthChanged: false };
  if (epoch !== _serverRefEpoch) return none;
  const next = _dashboardServerRef(json);
  if (!next) return none;
  const hasCurrent = _serverMonth !== null || _serverToday !== null;
  const previousMonth = _serverMonth;
  const previousToday = _serverToday;
  const current = hasCurrent
    ? { month: _serverMonth || next.month, today: _serverToday }
    : null;
  if (!fresh) {
    // Cache válido só inicializa a referência provisória; depois de uma
    // resposta de rede da montagem (ou de outra inicialização) não escreve.
    if (_serverRefConfirmed || hasCurrent) return none;
    _serverMonth = next.month;
    _serverToday = next.today;
    return { applied: true, changed: true, monthChanged: false };
  }
  _serverRefConfirmed = true;
  if (!_refWins(next, current)) return none;
  _serverMonth = next.month;
  // Mantém o dia quando o payload legado traz só o mês e o mês não mudou.
  if (next.today !== null) _serverToday = next.today;
  else if (previousMonth !== next.month) _serverToday = null;
  const changed = previousMonth !== _serverMonth || previousToday !== _serverToday;
  const monthChanged = previousMonth !== null && previousMonth !== _serverMonth;
  return { applied: true, changed, monthChanged };
}

/** @param {string} month */
function _monthRegime(month) { return monthRegime(month, _currentMonth()); }

// ─── CABEÇALHO DE PÁGINA ─────────────────────────────────────────────────────

/** Segunda linha da manchete futura: transferências, o orçado que ainda não tem
 * data e o saldo previsto; sem orçado, o aviso de que ele falta.
 * @param {ReturnType<typeof DM.futureBalanceItems>} view */
function _futureBalanceHtml(view) {
  const html = view.items.map(item => '<span class="phead-item">' + esc(item.label)
    + ' <b class="prv">' + esc(item.value) + '</b></span>');
  if (view.missing) html.push('<span>' + tx('future.noBudget') + '</span>');
  return html.length ? '<div class="phead-sum">' + html.join(' · ') + '</div>' : '';
}

/** Manchete de mês futuro: o resultado do que já está agendado ou lançado nele
 * (receita − despesa, sem transferências). O saldo previsto vem na linha de
 * baixo, e a manchete não recebe cor de juízo.
 * @param {{income: number, expense: number, net: number, technical?: number}|null|undefined} scheduled
 * @param {Parameters<typeof DM.futureBalanceItems>[1]} forecast */
function renderFutureHead(scheduled, forecast) {
  if (!dashHead || !scheduled) return;
  mountPageHead(dashHead, {
    label: tr('future.label'),
    value: fmtSigned(scheduled.net, { plus: true }),
    tooltip: DM.futureTip(scheduled, viewMonth, forecast),
    ctxHtml: tx('future.income') + ' <span class="prv">' + esc(fmtBRL(scheduled.income)) + '</span>'
      + ' · ' + tx('future.expense') + ' <span class="prv">' + esc(fmtBRL(scheduled.expense)) + '</span>'
      + _futureBalanceHtml(DM.futureBalanceItems(scheduled, forecast)),
    judgment: null,
  });
  prepareTooltipTargets(dashHead);
}

function renderHead(data, dailyBudget, salary) {
  if (!dashHead) return;
  const allocation = data.allocation;
  if (!allocation) return;
  const isCurrentMonth = allocation.mode === 'projected';
  // Resultado do mês = receita − despesa operacional, sem aportes nem
  // transferências. O número de caixa (resultado − aportes − amortização do
  // consignado) não é este. Ausência é `—`, nunca R$ 0,00.
  const monthResult = allocation.monthResult || null;
  _monthResult = monthResult;
  const result = monthResult ? monthResult.result : (allocation.result ?? allocation.balance);
  const resultKnown = Number.isFinite(result);
  const resultView = monthResult ? DM.monthResultView(monthResult) : null;

  // A manchete é o número acionável de caixa. `dailyBudget` só existe no mês
  // corrente — em mês fechado cai para o resultado.
  const cash = isCurrentMonth ? _cashHeadline(dailyBudget, viewMonth) : null;

  // A sobra projetada NÃO entra no contexto: é o mesmo allocation.balance da
  // fatia "Não alocado" da composição do Plano.
  const ctx = [];
  if (cash && cash.ctx) ctx.push(cash.ctx);
  // Receitas agendadas até a véspera do salário: informação à parte, o valor leva o tooltip.
  const forecast = cash && 'forecastIncome' in cash ? cash.forecastIncome : null;
  if (forecast) {
    ctx.push(esc(forecast.label) + ' <span class="prv" data-tooltip="' + esc(forecast.tooltip) + '">'
      + esc(forecast.value) + '</span>');
  }
  // Salário pela MESMA regra da Agenda ("Até o salário": categoria de
  // `categorias.receitaRecorrente`, por ID) — a maior receita pendente chamava
  // de salário um abono que vencesse no mesmo mês. Em Tracking a folga já diz
  // o salário no próprio horizonte; a linha fica para o Envelope.
  if (isCurrentMonth && salary && dailyBudget?.mode === 'envelope') {
    const days = _daysBetween(_currentToday(), salary.date);
    if (days === 0) ctx.push(tx('head.salaryToday'));
    else if (days > 0) ctx.push(tx('head.salaryDays', { count: days }));
  }

  mountPageHead(dashHead, {
    label: cash ? cash.label : (resultView ? resultView.label : tr('head.result')),
    value: cash ? cash.value
      : (resultView ? resultView.value : (resultKnown ? fmtSigned(result) : '—')),
    valueTone: cash && 'valueTone' in cash ? cash.valueTone : undefined,
    unit: cash ? cash.unit : undefined,
    tooltip: cash ? cash.tooltip : DM.monthResultTip(monthResult),
    ctxHtml: ctx.join(' · '),
    // No mês corrente a borda julga o número exibido (a folga); em mês fechado,
    // o resultado. Sem resultado não há juízo.
    judgment: DM.cashJudgment({ isCurrentMonth, dailyBudget, result: resultKnown ? result : null }),
  });
  prepareTooltipTargets(dashHead);
}

/** Some com uma seção do corpo. `innerHTML = ''` não basta: a seção continua
 * sendo item da coluna e o `gap` vira espaço morto embaixo do último card.
 * `hidden` a tira do layout.
 * @param {HTMLElement|null} el */
function _hideSection(el) {
  if (!el) return;
  el.innerHTML = '';
  el.hidden = true;
}

// ─── RENDER HORIZONTE ─────────────────────────────────────────────────────────

/** "Mês à frente": valor e tooltip, com a pergunta que explica o cálculo.
 * @param {any} oma saída de /api/horizonte
 * @returns {{kicker: string, value: string, tone: string, tip: string}} */
function _oneMonthAheadView(oma) {
  const tip = DM.oneMonthAheadTip(oma);
  if (!oma || !oma.hasData) return { kicker: '', value: '—', tone: '', tip };
  if (oma.achieved) {
    return { kicker: '', value: tr('safety.aheadAchieved'), tone: 'pos', tip };
  }
  return { kicker: tr('safety.aheadRemaining'), value: fmtBRL(oma.shortfall), tone: 'neg', tip };
}

/** Linha de cobertura da Reserva em duas formas: a longa (desktop) e a curta do
 * telefone, onde sobe para a linha do rótulo. O plural segue a meta em meses.
 * @param {{currentMonths: number, targetMonths: number}} reserve
 * @param {string} current @param {string} target
 * @returns {{long: string, short: string}} */
function _reserveMeta(reserve, current, target) {
  return DM.reserveCoverage(reserve, current, target);
}

function _safetyHeadHtml() {
  return '<div class="dash-safety-hd">'
    + cardHeading(tr('safety.title'), `<a class="dash-safety-link" href="/plano">${tx('safety.plan')}<svg class="link-chev" aria-hidden="true"><use href="#chev-icon"/></svg></a>`)
    + '</div>';
}

/** Estado sem dados ainda (primeiro carregamento ou falha total recuperável). */
function _renderSafetyState(month) {
  if (!dashHorizonteEl) return;
  if (month !== _currentMonth() || dashContent?.dataset.scope !== 'current') {
    _hideSection(dashHorizonteEl); _safetyPane = null; _syncResumoSafety(); return;
  }
  if (_safetyState === 'error') {
    dashHorizonteEl.hidden = false;
    dashHorizonteEl.innerHTML = `<div class="card dash-horiz-card dash-safety-state" data-safety-state="error">${_safetyHeadHtml()}`
      + '<div class="dash-safety-failure" data-safety-error="all"></div></div>';
    mountErrorState(dashHorizonteEl.querySelector('[data-safety-error="all"]'),
      tr('safety.loadError'), function () { loadSeguranca(); });
    _safetyPane = /** @type {any} */ ({ loading: false, fullError: true });
    _syncResumoSafety();
    return;
  }
  dashHorizonteEl.hidden = false;
  dashHorizonteEl.innerHTML = `<div class="card dash-horiz-card dash-safety-state" data-safety-state="loading" aria-busy="true">`
    + `${_safetyHeadHtml()}<div class="dash-safety-loading" role="status">${tx('safety.loading')}</div></div>`;
  _safetyPane = /** @type {any} */ ({ loading: true, fullError: false });
  _syncResumoSafety();
}

function renderHorizonte(horizonte, month) {
  if (!dashHorizonteEl) return;
  // Segurança é um retrato de HOJE: reserva e "mês à frente" saem do recorte
  // /api/seguranca, que não segue o month-nav e não tem versão histórica.
  // Exibi-lo sobre um mês passado carimbava o número de hoje como se fosse
  // daquele mês. Mesma razão de Agendamentos, que já some fora do mês corrente.
  if (month !== _currentMonth() || dashContent?.dataset.scope !== 'current') {
    _hideSection(dashHorizonteEl); _safetyPane = null; _syncResumoSafety(); return;
  }
  if (!horizonte) { _renderSafetyState(month); return; }
  const reserve = horizonte?.reserve;
  const reserveView = DM.reserveView(reserve);
  const incompleteBlocks = Array.isArray(horizonte?.incompleteBlocks)
    ? new Set(horizonte.incompleteBlocks) : new Set();
  const reserveError = incompleteBlocks.has('reserve');
  const aheadError = incompleteBlocks.has('oneMonthAhead');

  // "Mês à frente" (one month ahead): o CAIXA que existia antes do mês começar
  // cobre a despesa deste mês? Sempre o mês em andamento — o Horizonte não segue
  // o month-nav. O cálculo inteiro mora no backend; aqui só se pinta.
  const oma = horizonte?.oneMonthAhead ?? null;
  const omaView = _oneMonthAheadView(oma);
  const hasReserve = Number.isFinite(reserve?.currentMonths) && Number.isFinite(reserve?.targetMonths);
  const currentMonths = hasReserve ? context.fmt.fmtMonths(reserve.currentMonths) : '—';
  // Na linha de cobertura a unidade aparece uma vez só, no fim ("cobre 2,6 de
  // 6 meses"): os números vão sem o sufixo e a meta inteira perde o ",0".
  const currentMonthsValue = hasReserve ? context.fmt.fmtMonthsNumber(reserve.currentMonths) : '—';
  const targetMonthsValue = hasReserve
    ? context.fmt.fmtMonthsNumber(reserve.targetMonths, { trimZero: true }) : '';
  // O número grande é o SALDO da reserva (o que a pessoa tem hoje); os meses
  // seguem na meta e no tooltip. É a leitura do card aprovado, e não troca a
  // conta: o progresso continua sendo currentMonths ÷ targetMonths.
  const reserveConfig = horizonte?.reserveNotConfigured
    ? `<a href="/configuracao?aba=contas">${esc(context.t('pillars.notConfigured'))}</a>` : '';
  const reserveValue = reserve && Number.isFinite(reserve.currentBalance)
    ? context.fmt.fmtBRL(reserve.currentBalance)
    : currentMonths;
  // Reserva em meses de cobertura: o saldo é o número grande e a meta mensal
  // vira a barra segmentada logo abaixo. Meta atingida não estoura os blocos.
  const reserveMonths = hasReserve && reserve.targetMonths > 0
    ? {
      current: reserve.currentMonths, target: reserve.targetMonths,
      meta: _reserveMeta(reserve, currentMonthsValue, targetMonthsValue),
    }
    : null;
  // Liquidez não confirmada é estado, não falha: pílula âmbar ao lado do
  // rótulo, com o motivo no tooltip. Confirmada ou sem conta de reserva, nada.
  const liquidity = reserve?.liquidity;
  const liquidityPending = !!(liquidity && liquidity.state !== 'confirmed' && liquidity.reason !== 'no-account');
  const liquidityTip = DM.reserveLiquidityText(reserve);
  const liquidityHtml = liquidityPending
    ? `<span class="pill pill--warn dash-safety-liquidity" data-tooltip="${esc(liquidityTip)}">${tx('safety.liquidityUnconfirmed')}</span>`
    : '';

  dashHorizonteEl.hidden = false;
  dashHorizonteEl.innerHTML = `
    <div class="card dash-horiz-card dash-safety-card">
      ${_safetyHeadHtml()}
      <div class="dash-safety-reserve">
        <div class="dash-safety-row">
          <span class="dash-safety-lbl">${tx('safety.reserve')}${infoIcon(reserveView.tooltip, tr('safety.reserveInfo'))}</span>
          ${liquidityHtml}
        </div>
        ${reserveError
          ? '<div class="dash-safety-value" data-safety-error="reserve"></div>'
          : `<div class="dash-safety-value">${reserveConfig || esc(reserveValue)}</div>${_reserveMonthsHtml(reserveMonths)}`}
      </div>
      <div class="dash-safety-ahead">
        <div class="dash-safety-lbl">${tx('safety.ahead')}${infoIcon(omaView.tip, tr('safety.aheadInfo'))}</div>
        ${aheadError
          ? '<div class="dash-safety-ahead-value" data-safety-error="oneMonthAhead"></div>'
          : `<div class="dash-safety-ahead-value${omaView.tone ? ' ' + omaView.tone : ''}">
          ${omaView.kicker ? `<span class="dash-safety-kicker">${esc(omaView.kicker)}</span>` : ''}
          <strong class="dash-safety-amount">${esc(omaView.value)}</strong>
        </div>`}
      </div>
    </div>`;
  // Falha de um bloco não vira "—" silencioso: mostra o erro e o "tentar de
  // novo", que busca o recorte de novo (resposta parcial não fica em cache).
  for (const [block, selector] of [['reserve', '[data-safety-error="reserve"]'],
    ['oneMonthAhead', '[data-safety-error="oneMonthAhead"]']]) {
    if (!incompleteBlocks.has(block)) continue;
    mountErrorState(dashHorizonteEl.querySelector(selector),
      tr('safety.loadError'), function () { loadSeguranca(); });
  }
  // Telefone: a mesma leitura vai para dentro do card do Resumo (seletor),
  // inclusive o erro do bloco que falhou — o Resumo não pode sumir por isso.
  _safetyPane = {
    reserveConfig, reserveInfo: reserveView.tooltip, aheadInfo: omaView.tip, value: reserveValue,
    months: reserveMonths, kicker: omaView.kicker, ahead: omaView.value, tone: omaView.tone,
    liquidity: liquidityPending ? liquidityTip : '',
    reserveError, aheadError, loading: false, fullError: false,
  };
  _syncResumoSafety();
}

// ─── SELETOR MÊS | SEGURANÇA (Resumo, telefone) ──────────────────────────────
// No telefone a Segurança não é um card próprio: vive dentro do card do Resumo,
// atrás do mesmo seletor `.flow-tabs` do Fluxo. As duas leituras ficam
// empilhadas na mesma célula da grade (web/app.css), então alternar não muda a
// altura do card. No desktop o seletor e o painel ficam ocultos e o card
// Segurança segue ao lado do Resumo. Fora do mês corrente ou sem dado de
// horizonte não há painel e o Resumo aparece normal, mesmo com "Segurança" salva.
const RESUMO_VIEW_STORE = 'actualplus-dash-resumo-view';
/** @type {'month'|'safety'} */ let _resumoView = 'month';
try { if (globalThis.localStorage?.getItem(RESUMO_VIEW_STORE) === 'safety') _resumoView = 'safety'; } catch { /* sem armazenamento: vale só a sessão */ }
/** @type {any} */
let _safetyPane = null;

/** Barra de cobertura da Reserva (card de Segurança do desktop): um bloco por
 * mês da meta, preenchido proporcionalmente ao que já foi coberto. Acima de 12
 * meses os blocos ficariam estreitos demais para ler, então vira uma barra
 * contínua.
 * @param {{current: number, target: number}} months
 * @returns {string} */
function _reserveMonthsBar(months) {
  const pct = Math.max(0, Math.min(100, (months.current / months.target) * 100));
  if (months.target > 12) {
    return `<span class="dash-sum-months dash-sum-months--cont" aria-hidden="true"><span style="width:${pct}%"></span></span>`;
  }
  const blocks = Math.max(1, Math.ceil(months.target));
  const reached = months.current >= months.target;
  const parts = Array.from({ length: blocks }, (_, i) =>
    `<span class="dash-sum-seg"><span style="width:${reached ? 100 : Math.max(0, Math.min(1, months.current - i)) * 100}%"></span></span>`);
  return `<span class="dash-sum-months" aria-hidden="true">${parts.join('')}</span>`;
}

/** Barra + linha de cobertura da Reserva no card de Segurança do desktop. O
 * telefone não usa a barra: a cobertura vai na linha do rótulo (`_safetyPaneHtml`).
 * @param {{current: number, target: number, meta: {long: string, short: string}}|null} months
 * @returns {string} */
function _reserveMonthsHtml(months) {
  if (!months) return '';
  return `${_reserveMonthsBar(months)}<div class="dash-sum-meta">${esc(months.meta.long)}</div>`;
}

/** @param {'reserve'|'oneMonthAhead'} block */
function _safetyPaneErrorHtml(block) {
  return `<div class="dash-sum-val dash-sum-error" data-safety-error="${block}"></div>`;
}

/** @param {NonNullable<typeof _safetyPane>} p */
function _safetyPaneHtml(p) {
  if (p.fullError) {
    return '<div class="dash-sum-safety-state" data-safety-state="error">'
      + '<div class="dash-sum-val dash-sum-error" data-safety-error="all"></div></div>';
  }
  if (p.loading) {
    const loading = tx('safety.loading');
    return `<div class="dash-sum-safety-state" data-safety-state="loading" aria-busy="true">
      <div class="dash-sum-res">
        <div class="dash-sum-lbl"><span class="dash-sum-name">${tx('safety.reserve')}</span></div>
        <div class="dash-sum-val dash-sum-loading" role="status">${loading}</div>
      </div>
      <div class="dash-sum-ahead">
        <div class="dash-sum-lbl"><span class="dash-sum-name">${tx('safety.ahead')}</span></div>
        <div class="dash-sum-val dash-sum-loading" role="status">${loading}</div>
      </div>
    </div>`;
  }
  const liq = p.liquidity
    ? `<span class="pill pill--warn dash-sum-liq" role="img" aria-label="${tx('safety.liquidityUnconfirmed')}" data-tooltip="${esc(p.liquidity)}">!</span>`
    : '';
  const cover = p.months && !p.reserveError
    ? `<span class="dash-sum-cover">${esc(p.months.meta.short)}</span>` : '';
  return `<div class="dash-sum-safety">
      <div class="dash-sum-res">
        <div class="dash-sum-lbl"><span class="dash-sum-name">${tx('safety.reserve')}${infoIcon(p.reserveInfo, tr('safety.reserveInfo'))}</span>${cover}</div>
        ${p.reserveError ? _safetyPaneErrorHtml('reserve')
          : `<div class="dash-sum-val">${p.reserveConfig || esc(p.value)}${liq}</div>`}
      </div>
      <div class="dash-sum-ahead">
        <div class="dash-sum-lbl"><span class="dash-sum-name">${tx('safety.ahead')}${infoIcon(p.aheadInfo, tr('safety.aheadInfo'))}</span></div>
        ${p.aheadError ? _safetyPaneErrorHtml('oneMonthAhead')
          : `<div class="dash-sum-val${p.tone ? ' ' + p.tone : ''}">${p.kicker ? `<span class="dash-sum-kicker">${esc(p.kicker)}</span>` : ''}<span class="dash-sum-amount">${esc(p.ahead)}</span></div>`}
      </div>
    </div>`;
}

/** Aplica a aba no card do Resumo (atributo + aria-pressed). */
function _applyResumoView(card) {
  const view = _safetyPane ? _resumoView : 'month';
  card.dataset.sumView = view;
  for (const btn of card.querySelectorAll('.dash-sum-tab')) {
    btn.setAttribute('aria-pressed', String(/** @type {HTMLElement} */ (btn).dataset.sumView === view));
  }
}

/** O painel de Segurança mora no card do Resumo e depende da análise mensal
 * (`/api/mes` monta `.dash-summary`/`.dash-sum-panes`). Enquanto ele não existe
 * — mês que falhou, ainda não chegou ou fora do mês corrente — o card próprio
 * de Segurança volta a ocupar a área no telefone; sem isto a seção some sem
 * substituto quando só o `/api/mes` falha. */
function _syncSafetyFallback() {
  if (!dashContent) return;
  const card = document.querySelector('#dash-mes-resumo .dash-summary');
  const hosted = !!(card && card.querySelector('.dash-sum-safety, .dash-sum-safety-state'));
  const own = !!(dashHorizonteEl && dashHorizonteEl.querySelector('.dash-safety-card, .dash-safety-state'));
  if (!hosted && own) dashContent.dataset.safetyFallback = 'on';
  else delete dashContent.dataset.safetyFallback;
}

/** (Re)monta seletor e painel no card do Resumo; chamada após cada render do
 * Resumo (web/mes.js) e do Horizonte, pois qualquer um dos dois pode vir antes.
 * O título visível "Resumo" sai quando o seletor Mês | Segurança está à vista:
 * ele, na posição do título, já nomeia a leitura, e o `h2` fica só com o nome
 * acessível (o mês incluído). O título "Segurança" segue no `h2` como texto
 * apenas para leitor de tela, sem controle focável dentro do recorte `.sr-only`
 * (o caminho para o Plano no telefone é a navegação inferior; no desktop o link
 * visível é o do card de Segurança). O ⓘ da folha é do Resumo e mora no canto
 * direito do mesmo cabeçalho. */
function _syncResumoSafety() {
  const card = /** @type {HTMLElement|null} */ (document.querySelector('#dash-mes-resumo .dash-summary'));
  if (card) {
    const title = /** @type {HTMLElement|null} */ (card.querySelector('.dash-summary-title'));
    const head = /** @type {HTMLElement|null} */ (card.querySelector('.dash-card-hd'));
    const body = /** @type {HTMLElement|null} */ (card.querySelector('.dash-sum-panes'));
    const tabs = /** @type {HTMLElement|null} */ (card.querySelector('.dash-sum-tabs'));
    const pane = /** @type {HTMLElement|null} */ (card.querySelector('.dash-sum-safety, .dash-sum-safety-state'));
    if (!_safetyPane) {
      for (const el of card.querySelectorAll('.dash-sum-tabs, .dash-sum-safety, .dash-sum-safety-state, .dash-sum-title')) el.remove();
      // Sem seletor o h2 "Resumo" volta a nomear o card também no telefone.
      if (title) title.classList.remove('sr-only');
      delete card.dataset.sumTabs; delete card.dataset.sumView;
    }
    else if (head && body) {
      card.dataset.sumTabs = 'on';
      // Com o seletor Mês | Segurança à vista, é ele que nomeia a leitura:
      // o título usa o padrão `.sr-only` do projeto (o T7/SC 1.4.12 ignora
      // caixa que já nasce recortada) e volta a aparecer no desktop pelo
      // override `@container dash` do CSS.
      if (title) title.classList.add('sr-only');
      // Atualiza o painel sem desmontar os botões: o foco e a aba escolhida
      // sobrevivem à revalidação/tentativa de novo da Segurança.
      if (!tabs) {
        head.insertAdjacentHTML('afterbegin',
          `<div class="flow-tabs dash-sum-tabs" role="group" aria-label="${tx('safety.views')}">`
          + ['month', 'safety'].map(v => `<button type="button" class="flow-tab dash-sum-tab" data-sum-view="${v}" aria-pressed="false">${tx(v === 'month' ? 'safety.tabMonth' : 'safety.tabSafety')}</button>`).join('')
          + '</div>'
          + `<h2 class="rpt-title dash-sum-title sr-only">${tx('safety.title')}</h2>`);
      } else if (!card.querySelector('.dash-sum-title')) {
        tabs.insertAdjacentHTML('afterend', `<h2 class="rpt-title dash-sum-title sr-only">${tx('safety.title')}</h2>`);
      }
      const html = _safetyPaneHtml(_safetyPane);
      if (!pane) body.insertAdjacentHTML('beforeend', html);
      else if (pane.outerHTML !== html) pane.outerHTML = html;
      for (const slot of body.querySelectorAll('.dash-sum-safety [data-safety-error], .dash-sum-safety-state [data-safety-error]')) {
        mountErrorState(/** @type {HTMLElement} */ (slot),
          tr('safety.loadError'), function () { loadSeguranca(); });
      }
      _applyResumoView(card);
      prepareTooltipTargets(card);
    }
  }
  _syncSafetyFallback();
}

/** @param {Event} e */
function _onResumoTabClick(e) {
  const btn = /** @type {HTMLElement|null} */ (/** @type {Element} */ (e.target).closest?.('.dash-sum-tab'));
  if (!btn) return;
  _resumoView = btn.dataset.sumView === 'safety' ? 'safety' : 'month';
  try { globalThis.localStorage?.setItem(RESUMO_VIEW_STORE, _resumoView); } catch { /* idem */ }
  const card = btn.closest('.dash-summary');
  if (card) _applyResumoView(/** @type {HTMLElement} */ (card));
}

// ─── CARD Despesas | Fluxo (alternador Grupos | Fluxo) ───────────────────────
// O card de Despesas por grupo e o Sankey do dinheiro são UM card (mesmo
// componente `.flow-tabs` do Gráfico | Calendário). A leitura escolhida fica
// no aparelho, como as abas do Resumo e do hub do telefone.
const DESTINO_VIEW_STORE = 'actualplus-dash-destino-view';
/** @type {'groups'|'flow'} */ let _destinoView = 'groups';
try { if (globalThis.localStorage?.getItem(DESTINO_VIEW_STORE) === 'flow') _destinoView = 'flow'; } catch { /* sem armazenamento: vale só a sessão */ }

/** Aplica a leitura no card e nos dois botões ⇄ (o do card no desktop, o da
 * linha do hub no telefone). `aria-pressed` marca a leitura alternativa (Fluxo)
 * e o rótulo sempre diz a ação do próximo toque. O Chart.js da rosca nasce
 * oculto quando o padrão é Fluxo: ao voltar, ele remede. */
function _applyDestinoView() {
  const card = /** @type {HTMLElement|null} */ (document.querySelector('#dash-mes-destino .dash-dest-card'));
  // O ⇄ da linha do hub só existe se houver card alternável: no mês sem
  // despesa o destino vira `chartCardEmpty` (sem `.dash-dest-card`) e o botão
  // que sobrou do mês anterior não teria o que trocar. A sincronia vem ANTES
  // do retorno antecipado, senão o botão guarda rótulo e estado do mês cheio.
  const hubBtn = /** @type {HTMLElement|null} */ (document.getElementById('dash-hub-dest-toggle'));
  if (hubBtn) hubBtn.hidden = !card;
  if (!card) return;
  const flow = _destinoView === 'flow';
  card.dataset.destView = _destinoView;
  const label = context.t('mes:' + (flow ? 'destination.toggleToGroups' : 'destination.toggleToFlow'));
  for (const btn of document.querySelectorAll('.dash-dest-toggle')) {
    btn.setAttribute('aria-pressed', String(flow));
    btn.setAttribute('aria-label', label);
    btn.setAttribute('data-tooltip', label);
    if (/** @type {HTMLElement} */ (btn).hidden) /** @type {HTMLElement} */ (btn).hidden = false;
  }
  window.MesView?.resizeDestino?.();
}

/** @param {Event} e */
function _onDestinoTabClick(e) {
  const btn = /** @type {Element|null} */ (/** @type {any} */ (e.target).closest?.('.dash-dest-toggle'));
  if (!btn) return;
  _destinoView = _destinoView === 'flow' ? 'groups' : 'flow';
  try { globalThis.localStorage?.setItem(DESTINO_VIEW_STORE, _destinoView); } catch { /* idem */ }
  _applyDestinoView();
}

// ─── CARD ÚNICO Despesas | Fluxo | Calendário (telefone) ─────────────────────
// No telefone Despesas e Fluxo são UM card com o seletor no topo (`.flow-tabs`,
// o mesmo componente do Resumo); uma vista por vez, escolhida por
// `data-hub` no `#dash-hub` (web/app.css). No desktop o seletor fica oculto e
// os dois cards seguem lado a lado. Mês futuro não tem Despesas: só Fluxo |
// Calendário, e a aba salva "Despesas" cai em Fluxo.
const HUB_VIEW_STORE = 'actualplus-dash-hub-view';
const HUB_VIEWS = ['expenses', 'flow', 'calendar'];
/** @type {'expenses'|'flow'|'calendar'} */ let _hubView = 'expenses';
try {
  const saved = globalThis.localStorage?.getItem(HUB_VIEW_STORE);
  if (saved === 'flow' || saved === 'calendar') _hubView = saved;
} catch { /* sem armazenamento: vale só a sessão */ }

/** Aplica a vista no card e no seletor (aria-pressed). `show` informa se o
 * Gráfico precisa medir de novo: o canvas estava oculto. */
function _applyHub() {
  const hub = document.getElementById('dash-hub');
  const tabs = document.getElementById('dash-hub-tabs');
  if (!hub || !tabs) return;
  const noExpenses = viewMonth > _currentMonth();
  const hasChart = Boolean(window.Chart);
  // Despesas (rosca) e Fluxo (linha do tempo) são gráficos: sem Chart.js só resta o Calendário.
  const views = HUB_VIEWS.filter(v => !(noExpenses && v === 'expenses') && !(!hasChart && v !== 'calendar'));
  const wanted = noExpenses && _hubView === 'expenses' ? 'flow' : _hubView;
  const view = views.includes(wanted) ? wanted : views[0];
  hub.dataset.hub = view;
  const key = views.join();
  if (tabs.dataset.views !== key) {
    tabs.dataset.views = key;
    const label = { expenses: 'hub.tabExpenses', flow: 'hub.tabFlow', calendar: 'hub.tabCalendar' };
    tabs.innerHTML = views.map(v => `<button type="button" class="flow-tab dash-hub-tab" data-hub-view="${v}" aria-pressed="false">${tx(label[v])}</button>`).join('');
  }
  for (const btn of tabs.querySelectorAll('.dash-hub-tab')) {
    btn.setAttribute('aria-pressed', String(/** @type {HTMLElement} */ (btn).dataset.hubView === view));
  }
  if (view === 'flow') window.MesView?.resizeFlow?.();
}

/** @param {Event} e */
function _onHubTabClick(e) {
  const btn = /** @type {HTMLElement|null} */ (/** @type {Element} */ (e.target).closest?.('.dash-hub-tab'));
  if (!btn) return;
  const view = btn.dataset.hubView;
  if (view !== 'expenses' && view !== 'flow' && view !== 'calendar') return;
  _hubView = view;
  try { globalThis.localStorage?.setItem(HUB_VIEW_STORE, _hubView); } catch { /* idem */ }
  _applyHub();
}

// ─── RENDER UPCOMING BILLS ────────────────────────────────────────────────────
// A Agenda vive aqui (era duplicada em Relatórios): atrasados + hoje + os
// próximos. A versão compacta mostra até três próximos e o resto abre no
// próprio card ("mostrar mais N"); o "Ver todos" do cabeçalho continua levando
// à página Agendamentos. Nunca esconde atrasados nem o que vence hoje.

/** Linha de fechamento da Agenda: o saldo de tudo que o card lista. O horizonte
 * vai no rótulo porque a lista tem um corte próprio (domingo da semana, no
 * máximo o último dia do mês) — sem ele, o nome do popover do Fluxo (só o mês)
 * nomearia outro número. A soma mora em `agendaTotals` — a página não soma.
 * @param {{net: number, count: number, inflow: number, outflow: number, until: string|null}} totals
 * @param {number} restCount quantos estão em "mostrar os outros" (o tooltip diz que entram)
 * @param {boolean} [future] lista de mês futuro: sem atrasado nem "pago hoje"
 * @returns {string} */
function _schedTotalHtml(totals, restCount, future) {
  if (totals.count === 0) return '';
  const tip = DM.agendaTotalsTip(totals, { restCount, future });
  const netCls = globalThis.TransacoesModel.signedValueClass(totals.net);
  const until = totals.until ? tr('agenda.until', { date: fmtDayMonth(totals.until) }) : '';
  return `<div class="sched-total">
      <span class="sched-total-lbl">${tx('agenda.total', { until })}${
        infoIcon(tip, tr('agenda.totalInfo'))}</span>
      <span class="sched-total-val ${netCls} prv">${esc(fmtSigned(totals.net, { plus: true }))}</span>
    </div>`;
}

/** Linha "Até o salário": o saldo do que a Agenda pede antes de o salário
 * cair. Fica antes do expansor porque o salário pode estar atrás dele. Quando
 * parte da soma está em "mostrar os outros", uma segunda linha a decompõe (na
 * lista · nos outros): sem ela a linha parece parcela do saldo do card e as três
 * não fecham. A soma e as partes moram em `agendaUntilSalary` — a página não soma.
 * @param {{net: number, count: number, date: string, shown: {net: number, count: number},
 *   hidden: {net: number, count: number, until: string|null}}|null} untilSalary
 * @returns {string} */
function _salaryLineHtml(untilSalary) {
  if (!untilSalary) return '';
  const day = fmtDayMonth(untilSalary.date);
  const { shown, hidden } = untilSalary;
  const tip = DM.agendaSalaryTip(untilSalary);
  const value = untilSalary.count === 0
    ? '<span class="sched-salary-val sched-salary-none">' + tx('salary.none') + '</span>'
    : `<span class="sched-salary-val ${globalThis.TransacoesModel.signedValueClass(untilSalary.net)} prv">${
      esc(fmtSigned(untilSalary.net, { plus: true }))}</span>`;
  const parts = [];
  if (hidden.count > 0 && shown.count > 0) {
    parts.push(` ${tx('salary.inList')} <span class="prv">${esc(fmtSigned(shown.net, { plus: true }))}</span>`);
  }
  if (hidden.count > 0) {
    parts.push(`${tx('salary.inOthers', { date: fmtDayMonth(/** @type {string} */ (hidden.until)) })} `
      + `<span class="prv">${esc(fmtSigned(hidden.net, { plus: true }))}</span>`);
  }
  const partsHtml = parts.length > 0
    ? `<span class="sched-salary-parts">${parts.join(' · ')}</span>`
    : '';
  return `<div class="sched-salary">
      <span class="sched-salary-lbl">${tx('salary.label', { date: day })}${
        infoIcon(tip, tr('salary.info'))}</span>
      ${value}${partsHtml}
    </div>`;
}


// "Ver todos" leva à página Agendamentos (o cadastro inteiro e o custo mensal),
// como "Ver todas" de Últimas transações leva a Transações.
const AGENDA_HEAD = `<h2 class="upc-hd">${tx('agenda.title')}<a href="/agendamentos" class="upc-link">${tx('agenda.viewAll')}`
  + '<svg class="link-chev" aria-hidden="true"><use href="#chev-icon"/></svg></a></h2>';

/** Cabeçalho das colunas das listas empilhadas (Transações e Agendamentos): as
 * mesmas quatro trilhas (Data+Descrição · Conta · Categoria · Valor) nas duas, só no desktop — no telefone a linha já traz os
 * metadados e o cabeçalho some (`.dash-list-head`, web/app.css). */
function _listHeadHtml() {
  return '<div class="dash-list-head" aria-hidden="true"><span class="dash-list-head-main">'
    + `<span class="dash-list-head-date">${tx('list.date')}</span><span>${tx('list.description')}</span></span>`
    + `<span class="dash-list-head-account">${tx('list.account')}</span>`
    + `<span class="dash-list-head-category">${tx('list.category')}</span>`
    + `<span class="dash-list-head-val">${tx('list.value')}</span></div>`;
}

/** Linhas que são a PRÓXIMA ocorrência pendente do agendamento: a primeira não
 * paga de cada id, na ordem da tela (atrasados, hoje, próximos). O backend sempre
 * pula a próxima real; ocorrência posterior, paga, lançamento futuro e linha de
 * projeção sem id ficam sem botão.
 * @param {Array<Array<any>>} groups em ordem de exibição @returns {Set<any>} */
function _skippableRows(groups) {
  const seen = new Set();
  const out = new Set();
  for (const r of groups.flat()) {
    if (!r.id || r.kind === 'future-transaction' || r.status === 'paid') continue;
    if (r.divergence) { out.add(r); continue; }
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    out.add(r);
  }
  return out;
}

/** Nome como a tela e os diálogos o mostram (documento mascarado).
 * @param {any} r @returns {string} */
function _shownName(r) {
  return /** @type {any} */ (globalThis).Fmt.maskDocuments(r.name || '');
}

/** @param {any} r */
function _skipButtonHtml(r) {
  const label = tr('agenda.skipLabel', { name: _shownName(r) });
  return `<button type="button" class="sched-skip" data-skip-id="${esc(r.id)}" data-skip-name="${esc(_shownName(r))}"`
    + ` data-skip-date="${esc(r.originalDueDate || r.date || '')}"${r.divergence ? ' data-skip-inferred="true"' : ''}`
    + ` aria-label="${esc(label)}">${tx('agenda.skip')}</button>`;
}

/** "Pagar" (ou "Receber", na entrada) da linha elegível. Sem conta não há onde
 * lançar, e a divergência tem "Já paga", salvo a que um pagamento deixou
 * pendente (`payable`): nas demais fica só o espaço.
 * @param {any} r */
function _payButtonHtml(r) {
  if ((r.divergence && !r.payable) || !r.accountName) return _paySlotHtml();
  const verb = r.amount > 0 ? 'receive' : 'pay';
  return `<button type="button" class="sched-pay" data-pay-id="${esc(r.id)}" data-pay-date="${esc(r.originalDueDate || r.date || '')}"`
    + ` data-pay-verb="${verb}" aria-label="${esc(tr(`agenda.${verb}Label`, { name: _shownName(r) }))}">${tx(`agenda.${verb}`)}</button>`;
}

/** @returns {string} */
function _paySlotHtml() {
  return `<span class="sched-pay sched-pay--slot" aria-hidden="true">${tx('agenda.pay')}</span>`;
}

/** Espaço do "Pular" nas linhas da Agenda que não têm o botão: mesma largura,
 * invisível e fora da tabulação, para o selo de atraso ficar na mesma coluna.
 * @returns {string} */
function _skipSlotHtml() {
  return `<span class="sched-skip sched-skip--slot" aria-hidden="true">${tx('agenda.skip')}</span>`;
}

/** Ações do fim do nome. `undefined` é a lista sem ações (mês futuro).
 * @param {any} r @param {boolean|undefined} skippable */
function _rowActionsHtml(r, skippable) {
  if (skippable === undefined) return '';
  return skippable ? _payButtonHtml(r) + _skipButtonHtml(r) : _paySlotHtml() + _skipSlotHtml();
}

// Linha selecionada (id do agendamento): só nela o "Pular" aparece. Sobrevive ao
// re-render se a linha ainda for elegível; senão cai para nenhuma.
/** @type {string|null} */
let _selectedSchedId = null;

/** Nome exibido da linha. Lançamento futuro sem descrição chega com o nome vazio
 * do servidor e ganha o texto no idioma da tela; os demais caem em "—".
 * @param {any} r @returns {string} */
function _schedName(r) {
  if (r.name) return _shownName(r);
  return r.kind === 'future-transaction' ? tr('agenda.futureName') : '—';
}

/** Nome da linha elegível como botão de alternância (único foco da seleção; o
 * Pular é irmão dele, nunca filho). Enter/Espaço viram clique nativamente.
 * @param {any} r @returns {string} */
function _selectButtonHtml(r) {
  return `<button type="button" class="sched-name-text sched-select" data-sched-select="${esc(r.id)}"`
    + ` aria-pressed="${r.id === _selectedSchedId}">${esc(_schedName(r))}</button>`;
}

/** @param {string|null} id */
function _setSchedSelection(id) {
  _selectedSchedId = id;
  document.querySelectorAll('#dash-upcoming button.sched-select').forEach(function (btn) {
    btn.setAttribute('aria-pressed', String(id !== null && /** @type {HTMLElement} */ (btn).dataset.schedSelect === id));
  });
}

/** Tooltip da fonte do valor previsto pelo holerite: salário, abono separado ou abono que já está
 * incluído no líquido do mensal (só detalhe informativo, sem somar de novo).
 * @param {any} r @returns {string|null} */
function _payslipSourceTip(r) {
  if (r.source !== 'holerite' || !r.sourceMonth) return null;
  const month = context.fmt.monthLabel(r.sourceMonth);
  if (r.sourceDetail === 'abono') return tr('agenda.payslipAbono', { month });
  if (r.sourceAbonoIncluded > 0) {
    return tr('agenda.payslipAbonoIncluded', { month, value: fmtBRL(r.sourceAbonoIncluded) });
  }
  return tr('agenda.payslipSalary', { month });
}

/** Linha de agendamento do card: data, nome (com o selo de estado), conta,
 * ícone da categoria e valor. Uma função para a Agenda e para o mês futuro.
 * @param {any} r @param {string} [cls] @param {string} [labelHtml] @param {boolean} [skippable] */
function _schedRowHtml(r, cls, labelHtml, skippable) {
  const val      = context.fmt.signedValue('flow', r.amount, { transfer: globalThis.TransacoesModel.isTransferRow(r) });
  const valStr   = val.text;
  const valCls   = val.cls;
  const sourceTip = _payslipSourceTip(r);
  // Ícone da categoria (emoji do nome, tooltip com o nome completo). Sem
  // emoji, a inicial ocupa o lugar do emoji no telefone e o nome completo fica
  // no aria-label/tooltip; no desktop o próprio badge mostra o nome. Sem
  // categoria o span fica vazio — a coluna existe para o grid não desalinhar.
  const ico = (r.category
    ? categoryIconHtml(r.category, 'sched-ico') || categoryInitialHtml(r.category, 'sched-ico')
    : '') || '<span class="sched-ico"></span>';
  // Conta prevista: logo + nome, o MESMO componente de Últimas transações.
  // Sem conta (schedule sem `_account`, ou o fallback de fim de mês, que vem da
  // projeção de caixa) a célula fica vazia — nunca um "Conta" inventado.
  const acct = r.accountName
    ? txnAccountHtml({ accountName: r.accountName, accountType: r.accountType })
    : '<span class="sched-acct"></span>';
  const divergence = r.divergence
    ? ` ` + `<span class="sched-label sched-label--divergence" role="img" aria-label="${esc(DM.agendaDivergenceTip(r))}"`
      + ` data-tooltip="${esc(DM.agendaDivergenceTip(r))}">${tx('agenda.divergence')}</span>`
      + `<button type="button" class="sched-paid" data-paid-id="${esc(r.id)}" data-paid-name="${esc(_shownName(r))}"`
      + ` data-paid-date="${esc(r.originalDueDate || r.date || '')}" aria-label="${esc(tr('agenda.paidLabel', { name: _shownName(r) }))}">${tx('agenda.paid')}</button>`
    : '';
  // Compra parcelada leva o número da parcela na célula do nome, como em
  // Transações. A linha do Dashboard não edita, então o painel é só leitura.
  const installment = installmentChipHtml(r, { readOnly: true });
  return `
    <div class="sched-row ${cls || ''}"${skippable ? ` data-sched-id="${esc(r.id)}"` : ''}>
      <span class="sched-main">
        ${dateCellHtml(r.date, 'sched-date')}
        <span class="sched-name">${skippable ? _selectButtonHtml(r) : `<span class="sched-name-text">${esc(_schedName(r))}</span>`}${installment}${labelHtml || ''}${divergence}${_rowActionsHtml(r, skippable)}</span>
      </span>
      <span class="sched-meta">${acct}${ico}</span>
      <span class="sched-val ${valCls} prv"${sourceTip ? ` data-tooltip="${esc(sourceTip)}"` : ''}>${valStr}</span>
    </div>`;
}

// Lançamento futuro já existe no orçamento; o agendamento ainda é promessa. O
// selo separa os dois na mesma lista. Parcela de cartão com parcelamento
// conhecido leva o número dela, como em Transações, e dispensa o selo (o chip
// é renderizado na linha base, junto do nome).
const FUTURE_TXN_TAG = '<span class="sched-label sched-label--down">' + tx('agenda.futureTag') + '</span>';

/** @param {any} r @returns {string} */
function _futureRowLabelHtml(r) {
  if (r.kind !== 'future-transaction' || r.installment) return '';
  return FUTURE_TXN_TAG;
}

/** Mês futuro: tudo o que já está agendado ou lançado nele, por data, com o
 * saldo. Sem Atrasados, Hoje e horizonte — são leituras de hoje.
 * @param {Array<any>} rows */
function renderFutureSchedule(rows) {
  const el = document.getElementById('dash-upcoming');
  if (!el) return;
  el.hidden = false;
  const visible = (rows || []).filter(r => r.status !== 'paid');
  if (!visible.length) {
    el.innerHTML = `<div class="card upc-card dash-agenda-card">${AGENDA_HEAD}` + emptyState(tr('agenda.emptyFuture')) + '</div>';
    return;
  }
  const body = visible.map(function (r) {
    return _schedRowHtml(r, 'sched-row--week', _futureRowLabelHtml(r));
  }).join('');
  const total = _schedTotalHtml(DM.agendaTotals([], [], visible), 0, true);
  el.innerHTML = `
    <div class="card upc-card dash-agenda-card">
      ${AGENDA_HEAD}
      ${_listHeadHtml()}
      <div class="dash-agenda-grid">${body}</div>
      ${total ? `<div class="dash-agenda-footer">${total}</div>` : ''}
    </div>`;
}

/** Pula a próxima ocorrência (confirmação, POST e avisos em web/lib/schedule-skip.js) e recarrega a lista.
 * @param {HTMLButtonElement} button */
async function _skipSchedule(button) {
  const { skipId: id = '', skipName: name = '', skipDate: date = '' } = button.dataset;
  await skipScheduleOccurrence({
    id, name, date, button, inferred: button.dataset.skipInferred === 'true',
    // A ocorrência pulada também alimenta "Este mês" (/api/mes) e a Segurança
    // (/api/seguranca): recarregar só o /api/dashboard deixaria os dois com a
    // data antiga.
    reload: () => {
      _selectedSchedId = null;
      return Promise.all([loadDashboard(viewMonth), loadMes(viewMonth), loadSeguranca()]);
    },
  });
}

/** "Pagar"/"Receber" (web/lib/schedule-pay.js) e recarrega o que o lançamento muda.
 * @param {HTMLButtonElement} button */
async function _paySchedule(button) {
  const { payId: id = '', payDate: date = '', payVerb: verb = '' } = button.dataset;
  await payScheduleOccurrence({
    id, date, receive: verb === 'receive', button,
    // O lançamento novo também entra em "Últimas transações".
    reload: () => {
      _selectedSchedId = null;
      return Promise.all([loadDashboard(viewMonth), loadMes(viewMonth), loadSeguranca(),
        loadTodayTransactions(viewMonth)]);
    },
  });
}

/** @param {Event} event */
function _onUpcomingClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  const paid = target ? target.closest('button[data-paid-id]') : null;
  if (paid) { _markPaid(/** @type {HTMLButtonElement} */ (paid)); return; }
  const pay = target ? target.closest('button.sched-pay') : null;
  if (pay) { _paySchedule(/** @type {HTMLButtonElement} */ (pay)); return; }
  const button = target ? target.closest('button.sched-skip') : null;
  if (button) { _skipSchedule(/** @type {HTMLButtonElement} */ (button)); return; }
  const row = target ? /** @type {HTMLElement|null} */ (target.closest('.sched-row')) : null;
  if (row) _toggleSchedRow(row);
}

/** "Já paga" da ocorrência inferida na Agenda (registro compartilhado com a página). */
async function _markPaid(button) {
  const { paidId: id = '', paidName: name = '', paidDate: date = '' } = button.dataset;
  await markScheduleOccurrencePaid({ id, name, date, button,
    reload: () => Promise.all([loadDashboard(viewMonth), loadMes(viewMonth), loadSeguranca()]) });
}

/** Linha elegível alterna a seleção; qualquer outra só limpa a anterior.
 * @param {HTMLElement} row */
function _toggleSchedRow(row) {
  const id = row.dataset.schedId || null;
  _setSchedSelection(id && id !== _selectedSchedId ? id : null);
}

/** Clique fora das linhas (e fora do diálogo de confirmação) desseleciona.
 * @param {Event} event */
function _onDocumentClick(event) {
  if (_selectedSchedId === null || !(event.target instanceof Element)) return;
  if (event.target.closest('#dash-upcoming .sched-row, .overlay-card')) return;
  _setSchedSelection(null);
}
let _docClickBound = false;

/** Falha nos buckets da agenda: aviso acionável em vez de "sem compromissos".
 * @param {HTMLElement} el @param {boolean} incomplete */
function _mountAgendaWarning(el, incomplete) {
  if (!incomplete) return;
  const warning = /** @type {HTMLElement|null} */ (el.querySelector('#dash-agenda-warning'));
  if (warning) mountErrorState(warning, tr('agenda.unavailable'), function () { loadDashboard(viewMonth); });
}

/** Agenda compacta: Atrasados / Hoje / Próximos, só pendentes, numa lista
 * contínua. "Próximos" vai até domingo da semana (inclusive), nunca além do
 * último dia do mês corrente: a semana que vira o mês não lista o mês seguinte.
 * O resto abre no expansor do card, com as mesmas linhas e o mesmo "Pular" — a
 * página Agendamentos continua no cabeçalho. No desktop as linhas usam as mesmas
 * trilhas do card de Últimas transações; no telefone ficam compactas.
 * @param {Array<any>} upcoming @param {Array<any>} overdue @param {Array<any>} today
 * @param {{id: string, date: string}|null} salary @param {boolean} agendaIncomplete */
function renderUpcoming(upcoming, overdue, today, salary, agendaIncomplete) {
  const el = document.getElementById('dash-upcoming');
  if (!el) return;
  const warning = agendaIncomplete ? '<div id="dash-agenda-warning"></div>' : '';
  const pendentes = rows => (rows || []).filter(r => r && r.status !== 'paid');
  const overdueRows = pendentes(overdue);
  const todayRows = DM.agendaTodayOrder(pendentes(today));
  // O limite entra antes do corte até domingo, do expansor, da seleção e dos
  // totais: o card inteiro enxerga só até o último dia do mês de hoje.
  const monthEnd = DM.agendaMonthEnd(_currentToday());
  const upcomingRows = pendentes(upcoming).filter(r => !!r && (!r.date || r.date <= monthEnd));
  const hasAny = overdueRows.length > 0 || todayRows.length > 0 || upcomingRows.length > 0;
  if (!hasAny) {
    el.innerHTML = `<div class="card upc-card dash-agenda-card">${AGENDA_HEAD}` +
      (agendaIncomplete ? warning : emptyState(tr('agenda.empty'))) + `</div>`;
    _selectedSchedId = null;
    _mountAgendaWarning(el, agendaIncomplete);
    return;
  }

  const skippable = _skippableRows([overdueRows, todayRows, upcomingRows]);
  if (![...skippable].some(r => r.id === _selectedSchedId)) _selectedSchedId = null;
  const renderRows = function (rows, status) {
    return rows.map(function (r) {
      // Só "Atrasado · N dias" fica na linha: "Hoje" e "Próximo" já são os
      // cabeçalhos das seções e não se repetem em cada linha.
      return _schedRowHtml(r, 'sched-row--week', status && r.daysLate != null ? schedStatusBadge(r) : '', skippable.has(r));
    }).join('');
  };
  const section = function (label, rows, status) {
    if (!rows.length) return '';
    return '<div class="glist-sec">' + esc(label) + '</div>' + renderRows(rows, status);
  };

  const horizon = DM.agendaHorizon(upcomingRows, _currentToday(), _daysUntilSunday(_currentToday()));
  const upcomingVisible = horizon.near;
  const upcomingRest = horizon.rest;
  // Só Atrasados leva contagem: a lista é completa. O cabeçalho de Próximos
  // aparece mesmo quando todas as linhas já nascem recolhidas, para o expansor
  // não ficar solto abaixo de Hoje.
  const overdueLabel = tr('agenda.overdue') + (overdueRows.length ? ` (${overdueRows.length})` : '');
  const upcomingSection = upcomingRows.length
    ? '<div class="glist-sec">' + esc(tr('agenda.upcoming')) + '</div>' + renderRows(upcomingVisible, false)
    : '';
  const more = upcomingRest.length > 0
    ? listMoreHtml({
      open: tr('agenda.moreOpen', { count: upcomingRest.length }),
      close: tr('agenda.showLess'),
      dobra: 'dashboard.agenda-proximos',
      body: renderRows(upcomingRest, false),
    })
    : '';
  const list = section(overdueLabel, overdueRows, true)
    + section(tr('agenda.today'), todayRows, false) + upcomingSection + more;

  const footer = _salaryLineHtml(DM.agendaUntilSalary(overdueRows, todayRows, upcomingRows, salary,
    { todayIso: _currentToday(), horizonUntil: horizon.until }))
    + _schedTotalHtml(DM.agendaTotals(overdueRows, todayRows, upcomingRows), upcomingRest.length);

  el.innerHTML = `
    <div class="card upc-card dash-agenda-card">
      ${AGENDA_HEAD}
      ${warning}
      ${_listHeadHtml()}
      <div class="dash-agenda-grid">${list}</div>
      ${footer ? `<div class="dash-agenda-footer">${footer}</div>` : ''}
    </div>`;
  _mountAgendaWarning(el, agendaIncomplete);
}

// Transações lançadas são independentes dos compromissos pendentes da Agenda.
// No mês corrente o recorte é o mesmo do servidor (`recent=1`): todas as de
// hoje + o complemento até cinco, sem as revisões de Transações. Num mês
// encerrado a origem continua sendo o mês COMPLETO da tela Transações.
let _todayGeneration = 0;
/** Último payload ativo de Transações para redesenhar quando o Dashboard muda o par.
 * @type {{el: HTMLElement, month: string, json: any, generation: number}|null} */
let _todayLast = null;

/** Últimas transações: todas as de hoje (sem limite) e, com menos de cinco,
 * completa com as dos dias anteriores DO MÊS EXIBIDO até cinco — nunca com o
 * mês anterior; sem nenhuma, o estado vazio. Num mês encerrado, o mês inteiro
 * em oito linhas com expansão. Mês futuro não tem lançamento. */
const RECENT_MINIMUM = 5;
const HISTORY_VISIBLE = 8;

/** Mês corrente pede o recorte leve; mês encerrado precisa do mês inteiro.
 * @param {string} month @returns {`/api/transacoes?${string}`} */
function _transacoesUrl(month) {
  return /** @type {`/api/transacoes?${string}`} */ (
    '/api/transacoes?month=' + month + (month === _currentMonth() ? '&recent=1' : ''));
}

/** @param {string} month */
function _txnTitle(month) {
  if (month === _currentMonth()) return tr('today.title');
  return tr('history.title', { month: context.fmt.monthLabel(month) });
}

/** @param {string} month */
function _todayHead(month) {
  return `<h2 class="upc-hd">${esc(_txnTitle(month))}<a class="upc-link" href="/transacoes">${tx('today.viewAll')}`
    + '<svg class="link-chev" aria-hidden="true"><use href="#chev-icon"/></svg></a></h2>';
}

function _todayRow(row) {
  const tone = globalThis.TransacoesModel.rowValueClass(row);
  // Conta e categoria têm UMA instância no DOM: no desktop a conta vira a
  // coluna própria e a categoria a coluna dela; no telefone as duas formam a
  // faixa sob a descrição, só com os ícones (web/app.css).
  const acct = row.accountName
    ? txnAccountHtml({ accountName: row.accountName, accountType: row.accountType })
    : '';
  // Mesmo badge de Transações (emoji, transferência, bandeira ou aviso); sem
  // emoji, a inicial com o nome completo no aria-label/tooltip. O CSS mostra o
  // nome por extenso no desktop e só o ícone no telefone.
  const badge = txnLineBadge(row, { cls: 'dash-today-icon', initial: true });
  const category = `<span class="dash-today-category">${badge}</span>`;
  const meta = '<span class="dash-today-meta">' + acct + category + '</span>';
  // Cada transação mantém a própria moeda (`fmtForCurrency`): nada é somado entre moedas.
  const description = txnDescription(row, { payeeFallback: true });
  const scope = txnScopeHtml(row);
  // Mesmo chip de Transações na célula da descrição; o card não edita a linha.
  const installment = installmentChipHtml(row, { readOnly: true });
  return `<div class="dash-today-row" role="listitem">
    <div class="dash-today-description"><span class="dash-today-main">${dateCellHtml(row.date, 'dash-today-date')}`
    + `<span class="dash-today-text trunc" data-tooltip="${esc(description)}">${esc(description)}</span>${scope}</span>${installment}</div>
    ${meta}
    <span class="prv ${tone}">${fmtSigned(row.amount, { plus: true, fmt: fmtForCurrency(row.currency) })}</span>
  </div>`;
}

/** Monta, ao abrir o expansor do histórico, as linhas que ele esconde: um mês
 * longo não põe dezenas de linhas no DOM só para mostrar oito. O expansor pode
 * já nascer aberto (estado lembrado), então confere na montagem.
 * @param {HTMLElement} el @param {any[]} rest */
function _mountHistoryRest(el, rest) {
  const more = /** @type {HTMLDetailsElement|null} */ (el.querySelector('details.glist-more'));
  const body = more?.querySelector('[data-today-rest]');
  if (!more || !body) return;
  const fill = () => {
    if (!more.open || body.childElementCount) return;
    body.innerHTML = rest.map(_todayRow).join('');
    prepareTooltipTargets(body);
  };
  more.addEventListener('toggle', fill);
  fill();
}

/** @param {HTMLElement} el @param {any[]} transactions @param {string} month
 * @param {string} [today] data de referência do recorte, a do servidor */
function _renderTodayTransactions(el, transactions, month, today) {
  const current = month === _currentMonth();
  const rows = current
    ? DM.recentTransactions(transactions, month, today || _currentToday(), RECENT_MINIMUM)
    : transactions.filter(row => typeof row.date === 'string' && row.date.startsWith(month))
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const visible = current ? rows.length : HISTORY_VISIBLE;
  const rest = current ? [] : rows.slice(HISTORY_VISIBLE);
  const list = _listHeadHtml() + `<div role="list">${rows.slice(0, visible).map(_todayRow).join('')}</div>` + (rest.length ? listMoreHtml({
    open: tr('today.more', { count: rest.length }), close: tr('agenda.showLess'),
    dobra: 'dashboard.transacoes-anteriores',
    body: '<div role="list" data-today-rest></div>',
  }) : '');
  el.dataset.month = month;
  el.innerHTML = `<div class="card upc-card">${_todayHead(month)}`
    + (rows.length ? list : emptyState(tr(current ? 'today.empty' : 'history.empty'))) + '</div>';
  if (rest.length) _mountHistoryRest(el, rest);
}

/** Redesenha o card de Transações com o par de referência vigente quando o
 * Dashboard confirma/atualiza o mês ou o dia — a resposta de Transações pode
 * ter chegado antes ou vir de um cache antigo. */
function _rerenderTodayWithRef() {
  const last = _todayLast;
  if (!last || last.generation !== _todayGeneration || last.month !== viewMonth) return;
  if (!last.el || !last.el.isConnected) return;
  keepViewState(last.el, () => _renderTodayTransactions(last.el, last.json.transactions, last.month,
    _currentToday()));
  prepareTooltipTargets(last.el);
}

async function loadTodayTransactions(month) {
  const generation = ++_todayGeneration;
  _todayLast = null;
  const el = document.getElementById('dash-today');
  if (!el) return;
  if (_monthRegime(month) === 'future') { _hideSection(el); return; }
  el.hidden = false;
  // Releitura do mesmo mês: a lista fica na tela até a resposta.
  if (el.dataset.month !== month || !el.querySelector('[role="list"]')) {
    el.innerHTML = `<div class="card upc-card">${_todayHead(month)}<div class="dash-today-status"></div></div>`;
  }
  const current = month === _currentMonth();
  const active = () => generation === _todayGeneration && month === viewMonth;
  const showError = () => {
    if (!active()) return;
    mountErrorState(el.querySelector('.dash-today-status') || el,
      tr(current ? 'today.unavailable' : 'history.unavailable'), () => loadTodayTransactions(viewMonth));
  };
  // No mês em andamento o card é "Últimas transações" e lista todas as de hoje
  // e, com menos de cinco, completa com dias anteriores DO MÊS até cinco; sem
  // nenhuma, o estado vazio. Um mês encerrado continua mostrando apenas os lançamentos dele.
  /** @param {import('./data-contract').DataResponse<'/api/transacoes'>|null} json */
  const apply = json => {
    if (!active()) return;
    if (!json?.ok || !Array.isArray(json.transactions)) { showError(); return; }
    // A referência é a do Dashboard; `json.today` só cobre a corrida em que
    // Transações chega antes dele, e o Dashboard redesenha ao confirmar o par.
    const today = _serverToday
      || (_isDateKey(json?.today) && (!_serverMonth || json.today.slice(0, 7) === _serverMonth)
        ? json.today : _currentToday());
    _todayLast = { el, month, json, generation };
    keepViewState(el, () => _renderTodayTransactions(el, json.transactions, month, today));
    // Esta resposta pode chegar depois do reveal (que já preparou o documento): os
    // alvos de tooltip novos precisam de foco por Tab como os das outras seções.
    prepareTooltipTargets(el);
  };
  try {
    const result = await cachedFetch(_transacoesUrl(month), { onUpdate: apply });
    await apply(result.data);
  } catch {
    showError();
  }
}

// ─── SEGURANÇA FETCH (recorte de hoje, só no mês ativo) ──────────────────────

/** Recorte leve da Segurança: só reserva e mês à frente, no mês ativo. Não é
 * chamado ao abrir meses passados ou futuros. */
async function loadSeguranca() {
  if (viewMonth !== _currentMonth()) {
    _safetyGeneration++;
    if (_dashRendered) renderHorizonte(_horizonte, viewMonth);
    return;
  }
  const generation = ++_safetyGeneration;
  const month = viewMonth;
  const current = () => generation === _safetyGeneration && month === viewMonth && month === _currentMonth();
  // O cache de /api/seguranca não é indexado por mês: na virada, a resposta
  // guardada ainda traz o currentMonth anterior. Ela não pode rebaixar a
  // referência que o /api/dashboard fresco acabou de estabelecer.
  const monthPayload = json => !_isMonthKey(json?.currentMonth) || json.currentMonth === month;
  const apply = json => {
    if (!current() || !json || !json.ok || !monthPayload(json)) return false;
    _horizonte = json;
    _safetyState = 'ready';
    if (_dashRendered && month === _currentMonth()) {
      renderHorizonte(_horizonte, month);
      if (dashHorizonteEl) prepareTooltipTargets(dashHorizonteEl);
    }
    return true;
  };
  // Falha de rede ou `ok:false`: sem payload vira erro recuperável; com
  // payload anterior (parcial), remonta os blocos para o "tentar de novo"
  // continuar funcional — `mountErrorState` usa listener `{ once: true }`.
  const failed = () => {
    if (!current()) return;
    if (_horizonte) {
      _safetyState = 'ready';
      if (_dashRendered) {
        renderHorizonte(_horizonte, month);
        if (dashHorizonteEl) prepareTooltipTargets(dashHorizonteEl);
      }
      return;
    }
    _safetyState = 'error';
    if (_dashRendered) {
      renderHorizonte(null, month);
      if (dashHorizonteEl) prepareTooltipTargets(dashHorizonteEl);
    }
  };
  if (!_horizonte) {
    _safetyState = 'loading';
    if (_dashRendered) renderHorizonte(null, month);
  }
  try {
    for (let attempt = 0; ; attempt++) {
      var result = await cachedFetch('/api/seguranca', {
        onUpdate: function (fresh) {
          if (!current()) return;
          // Revalidação com recorte do mês anterior não é falha do mês atual.
          if (fresh && fresh.ok === true && !monthPayload(fresh)) return;
          if (!apply(fresh)) failed();
        },
        // Resposta parcial ou com falha não serve de cache: o "tentar de novo"
        // vai à rede em vez de reapresentar o bloco que falhou.
        usable: function (data) {
          return !!data && data.ok !== false && data.incomplete !== true && monthPayload(data);
        },
      });
      if (!current()) return;
      // Uma leitura em voo iniciada antes da virada devolve o mês anterior.
      // Depois que ela sai do mapa de buscas compartilhadas, uma nova tentativa
      // pede o recorte do mês confirmado.
      if (result?.data?.ok === true && !monthPayload(result.data)) {
        if (attempt === 0) { await Promise.resolve(); continue; }
        failed();
        return;
      }
      if (!result || !apply(result.data)) failed();
      return;
    }
  } catch {
    failed();
  }
}

// ─── BLOCOS DO MÊS (fluxo, calendário, destino) ──────────────────────────────
// Movidos de Relatórios (web/mes.js · PLAN.md). Disparado ao fim de
// _renderDashboard — depois do revealContent —, nunca em paralelo: o gráfico
// de Fluxo construído num contêiner escondido nasce 0×0. A análise preditiva
// do mês saiu da página (PLAN.md, revisão 3) — segue só na Agenda do dia.

/** Esconde os blocos do mês. Sem Chart.js só somem os que o desenham (linha do
 * tempo e destino); resumo, calendário e abas seguem úteis.
 * @param {boolean} hidden @param {{chartless?: boolean}} [opts] */
function _setMesHidden(hidden, { chartless = false } = {}) {
  const chartIds = ['dash-mes-destino', 'dash-mes-timeline'];
  for (const id of ['dash-mes-resumo', ...chartIds, 'dash-mes-calendario']) {
    const el = document.getElementById(id);
    if (el) el.hidden = hidden || (chartless && chartIds.includes(id));
  }
  const tabs = document.getElementById('dash-hub-tabs');
  if (tabs) tabs.hidden = hidden;
  // O ⇄ da linha do hub também some enquanto os blocos estão ocultos (troca de
  // mês, `/api/mes` em voo ou falho). Ao revelar, quem decide é
  // `_applyDestinoView()`: o botão só volta se houver card de destino alternável.
  const hubToggle = document.getElementById('dash-hub-dest-toggle');
  if (hubToggle && hidden) hubToggle.hidden = true;
}

function _renderMes(json, month) {
  if (month !== viewMonth || !window.MesView) return;
  var regime = _monthRegime(month);
  var hasMes = !!(json.timeline || json.expenseFlow);
  // Revelar ANTES de renderizar: Chart.js num contêiner hidden nasce sem largura.
  var chartless = !window.Chart;
  var sig = month + '|' + (chartless ? '0' : '1') + '|' + JSON.stringify(json);
  if (_mesRenderSig === sig) return;
  _setMesHidden(!hasMes, { chartless: chartless });
  var destino = document.getElementById('dash-mes-destino');
  var resumo = document.getElementById('dash-mes-resumo');
  window.MesView.render({
    resumo:     resumo,
    destino:    chartless ? null : destino,
    timeline:   chartless ? null : document.getElementById('dash-mes-timeline'),
    calendario: document.getElementById('dash-mes-calendario'),
  }, json, { regime: regime, month: month, monthResult: _monthResult,
    allocation: _dashAllocation, destinoView: _destinoView });
  // Resumo e rosca são do realizado: em mês futuro a seção não tem área na grade.
  if (regime === 'future') { if (destino) destino.hidden = true; if (resumo) resumo.hidden = true; }
  _syncResumoSafety();
  _applyDestinoView();
  _applyHub();
  prepareTooltipTargets(document);
  _mesRenderSig = sig;
}

/** Revela o conteúdo e, no MESMO frame, desenha os blocos do mês — o contêiner
 * precisa estar visível para o Chart.js medir largura (por isso revelar ANTES
 * de renderizar). Se o `/api/mes` do mês ainda não chegou, o teto do timer
 * libera a página e o topo entra quando ele resolver. */
function _doReveal() {
  if (_contentMonth === null) return;
  const month = _contentMonth;
  _contentMonth = null;
  clearTimeout(_revealTimer);
  _revealTimer = null;
  _revealedMonth = month;
  revealContent({ loading: dashLoading, content: dashContent, head: dashHead });
  if (_mesPayload && _mesPayload.month === month && (_chartsReady || _mesSettledMonth === month)) {
    _renderMes(_mesPayload.data, month);
  } else _setMesHidden(true);
  _syncResumoSafety();
  prepareTooltipTargets(document);
}

/** O reveal só espera o mês cujo /api/mes já terminou (ou o timer). */
function _tryReveal() {
  if (_contentMonth === null || _mesSettledMonth !== _contentMonth) return;
  _doReveal();
}

/** Chamado quando o payload do mês chega (primeira resposta ou SWR): se o
 * conteúdo já está visível, re-renderiza; senão deixa o reveal acontecer. */
function _afterMesData() {
  if (_revealedMonth !== null && _mesPayload && _mesPayload.month === _revealedMonth) {
    _renderMes(_mesPayload.data, _revealedMonth);
  } else {
    _tryReveal();
  }
}

/** Estado de erro dos blocos do mês: mensagem + "Tentar novamente", no
 * cabeçalho. Vale para falha de rede, `ok:false` e resposta parcial (um bloco
 * que o servidor não conseguiu montar); o resto do dashboard segue de pé.
 * @param {string} month @param {boolean} failed */
function _setMesError(month, failed) {
  const el = document.getElementById('dash-mes-erro');
  if (!el) return;
  el.hidden = !failed;
  _mesErrorMonth = failed ? month : null;
  if (!failed) { el.textContent = ''; return; }
  mountErrorState(el, tr('mes.loadError'), () => { loadMes(month); });
}

async function loadMes(month) {
  // O fetch começa JUNTO com o Chart.js e o /api/dashboard — só o desenho
  // espera as fontes, senão os rótulos do gráfico medem errado.
  const generation = ++_mesGeneration;
  const ready = Charts.ensureChartJs().catch(() => {});
  _setMesError(month, false);
  function apply(json) {
    if (generation !== _mesGeneration || month !== viewMonth) return;
    if (!json || !json.ok) { _setMesError(month, true); return; }
    _setMesError(month, json.incomplete === true);
    _mesPayload = { month: month, data: json };
    if (_chartsReady) _afterMesData();
  }
  try {
    // Resposta parcial não serve de cache: o "tentar de novo" vai à rede.
    var result = await cachedFetch(`/api/mes?month=${encodeURIComponent(month)}`, {
      onUpdate: apply, usable: function (data) { return !/** @type {{incomplete?: boolean}} */ (data).incomplete; },
    });
    if (result && result.data) apply(result.data);
  } catch {
    if (generation !== _mesGeneration || month !== viewMonth) return;
    _setMesError(month, true);
  }
  await ready;
  if (generation !== _mesGeneration || month !== viewMonth) return;
  _chartsReady = !!window.Chart;
  _mesSettledMonth = month;
  _afterMesData();
}

// ─── MONTH NAV ────────────────────────────────────────────────────────────────

/** Carrega o mês inteiro: dashboard (manda no regime/agenda), blocos do mês e
 * Últimas transações. A Segurança é disparada quando o dashboard confirma que
 * o mês é o ativo do servidor. */
function loadMonth(month) {
  return Promise.all([loadDashboard(month), loadMes(month), loadTodayTransactions(month)]);
}

function loadDashboard(month) {
  // Trocar de mês (clique ou swipe) descarta a seleção: em mês não corrente a
  // lista de agendamentos nem é renderizada, então nada a reconciliaria na volta.
  if (month !== viewMonth) _setSchedSelection(null);
  viewMonth = month;
  const epoch = _serverRefEpoch;
  return _loader.load(`/api/dashboard?month=${month}`, {
    onData: function (json, fresh) { _renderDashboard(json, month, fresh, epoch); },
    retry: function () { loadDashboard(month); },
  });
}

/** Mês que ainda não começou: só o que já se sabe dele. A grade fica com Fluxo |
 * Calendário e a lista do que está agendado; Segurança, alertas, pendências e
 * "Para onde foi" são de hoje ou do realizado e somem.
 * @param {any} json @param {string} month */
/** @param {Extract<DashboardData, {regime: 'future'}>} json @param {string} month */
function _renderFutureDashboard(json, month) {
  _dashRendered = false;
  _monthResult = null;
  _dashAllocation = null;
  _safetyGeneration++;
  if (_safetyState === 'loading') _safetyState = 'idle';
  if (dashContent) dashContent.dataset.scope = 'future';
  _dashNav.render(month);
  renderFutureHead(json.scheduled, json.forecastBalance);
  _hideSection(dashHorizonteEl);
  _safetyPane = null;
  _syncResumoSafety();
  renderFutureSchedule(json.upcoming || []);
  _awaitMesReveal(month);
}

/** @typedef {import('./data-contract').DataSuccess<'/api/dashboard'>} DashboardData */
/** @param {DashboardData} json */
function _renderDashboard(json, month, fresh, epoch) {
  if (!json || epoch !== _serverRefEpoch) return;
  const ref = _applyDashboardRef(json, fresh, epoch);
  if (ref.monthChanged) {
    // Mês confirmado mudou: o retrato de Segurança e qualquer leitura em voo
    // do mês anterior deixam de valer para o mês ativo.
    _horizonte = null;
    _safetyPane = null;
    _safetyState = 'idle';
    _safetyGeneration++;
  }
  if (_initialMonthAuto && fresh) {
    _initialMonthAuto = false;
    const serverMonth = _serverMonth;
    if (_isMonthKey(serverMonth) && serverMonth !== month) {
      _selectedSchedId = null;
      loadMonth(serverMonth);
      return;
    }
  }
  if (json.regime === 'future') { _renderFutureDashboard(json, month); return; }
  // Caches antigos traziam a alocação em `spending`.
  const legacy = /** @type {{spending?: {allocation?: typeof json.allocation}}} */ (json);
  var allocation = json.allocation || legacy.spending?.allocation || null;
  var upcoming = json.upcoming;
  var dailyBudget = json.dailyBudget;
  var todaySchedules = json.todaySchedules;
  var overdueSchedules = json.overdueSchedules;
  var salary = json.salary || null;

  _dashRendered = true;
  _dashAllocation = allocation;

  // O mês em andamento vem do par confirmado pelo Dashboard, não de um flag
  // isolado do payload: a visão ativa é corrente quando coincide com ele.
  const isCurrentMonth = month === _currentMonth();
  // Mês passado troca a grade (web/app.css): só Fluxo, Calendário e Destino
  // ficam. Estado explícito em vez de `:has()` no CSS.
  if (dashContent) dashContent.dataset.scope = isCurrentMonth ? 'current' : 'past';

  _dashNav.render(month);
  renderHead({ allocation }, dailyBudget, salary);
  let startSafety = false;
  if (isCurrentMonth) {
    if (!_horizonte && _safetyState === 'idle') { _safetyState = 'loading'; startSafety = true; }
    else if (_horizonte && _safetyState === 'idle') _safetyState = 'ready';
  } else {
    _safetyGeneration++;
    if (_safetyState === 'loading') _safetyState = 'idle';
  }
  renderHorizonte(_horizonte, month);
  // Agendamentos é âncora de "hoje" — não faz sentido dentro da visão de um mês
  // passado (o backend já zera a lista em pagedata.js quando !isCurrentMonth;
  // aqui só ocultamos o card).
  if (isCurrentMonth) {
    const upcomingEl = document.getElementById('dash-upcoming');
    if (upcomingEl) upcomingEl.hidden = false;
    renderUpcoming(upcoming || [], overdueSchedules || [], todaySchedules || [], salary, json.agendaIncomplete === true);
  } else {
    _setSchedSelection(null);
    _hideSection(document.getElementById('dash-upcoming'));
  }

  _awaitMesReveal(month);
  if (ref.changed) _rerenderTodayWithRef();
  if (startSafety) loadSeguranca();
}

/** Esconde a análise do mês ANTERIOR antes de pintar a do mês novo — sem isto,
 * uma resposta lenta (ou que falha; o catch de loadMes é mudo) deixa "Este mês"
 * de um mês diferente visível sob o cabeçalho do mês corrente. O fetch de
 * /api/mes já está em voo desde `loadMonth`: o reveal espera o mês dele
 * terminar (`_tryReveal`) para o topo (Destino/Fluxo/Calendário) entrar junto
 * com o resto, e o teto do timer libera a página se ele atrasar.
 * @param {string} month */
function _awaitMesReveal(month) {
  _revealedMonth = null;
  _mesRenderSig = null;
  _setMesHidden(true);
  if (_mesErrorMonth !== month) _setMesError(month, false);
  _contentMonth = month;
  clearTimeout(_revealTimer);
  _revealTimer = setTimeout(_doReveal, MES_REVEAL_TIMEOUT_MS);
  _tryReveal();
}

// ─── INIT / TEARDOWN (Pages registry) ────────────────────────────────────────

async function _loadInitialMonth() {
  const epoch = _serverRefEpoch;
  const status = document.getElementById('dash-preparing');
  while (epoch === _serverRefEpoch) {
    const data = await apiJson('/api/dashboard/preparacao', { cache: 'no-store' })
      .catch(error => { console.warn(error); return null; });
    if (epoch !== _serverRefEpoch) return;
    if (status) status.hidden = data?.preparing !== true;
    if (!data?.preparing) return loadMonth(viewMonth);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}

/** @param {HTMLElement} _root */
function initDashboard(_root) {
  // Re-acquire DOM refs from the (possibly freshly swapped) #page-content
  dashLoading     = document.getElementById('dash-loading');
  dashError       = document.getElementById('dash-error');
  dashContent     = document.getElementById('dash-content');
  dashHead        = document.getElementById('dash-head');
  dashHorizonteEl = document.getElementById('dash-horizonte');
  dashNavMount    = document.getElementById('dash-nav-mount');

  document.getElementById('dash-mes-resumo')?.addEventListener('click', _onResumoTabClick);
  // O card do Destino vive dentro do hub; um único listener delegado no hub
  // atende o ⇄ do cabeçalho (desktop) e o da linha do seletor (telefone).
  document.getElementById('dash-hub')?.addEventListener('click', _onDestinoTabClick);
  document.getElementById('dash-hub-tabs')?.addEventListener('click', _onHubTabClick);
  const upcomingEl = document.getElementById('dash-upcoming');
  if (upcomingEl) {
    upcomingEl.addEventListener('click', _onUpcomingClick);
  }
  if (!_docClickBound) {
    _docClickBound = true;
    document.addEventListener('click', _onDocumentClick);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') _setSchedSelection(null); });
  }
  _selectedSchedId = null;

  // O alerta de agendamentos atrasados (`?mes=`) fala de HOJE: reabre o mês
  // corrente mesmo que o seletor tenha ficado em outro.
  const linkedMonth = new URLSearchParams(window.location.search).get('mes') || '';
  const hasLinkedMonth = _isMonthKey(linkedMonth);
  const rememberedMonth = getViewMonth({ future: true });
  viewMonth = hasLinkedMonth ? linkedMonth : rememberedMonth;
  _initialMonthAuto = !_mountedOnce && !hasLinkedMonth && rememberedMonth === todayMonth();
  _mountedOnce = true;
  _serverRefEpoch++;
  _serverRefConfirmed = false;
  _serverMonth = null;
  _serverToday = null;
  _todayLast = null;
  _horizonte = null;
  _safetyPane = null;
  _safetyState = 'idle';
  _safetyGeneration++;
  _dashRendered = false;
  _mesGeneration++;
  _mesRenderSig = null;
  _mesPayload = null;
  _mesSettledMonth = null;
  _mesErrorMonth = null;
  _contentMonth = null;
  _revealedMonth = null;
  _chartsReady = false;
  clearTimeout(_revealTimer);
  _revealTimer = null;

  _dashNav = mountMonthChrome({
    mountEl: dashNavMount,
    scrollEl: document.getElementById('db-scroll'),
    month: viewMonth,
    currentMonth: function () { return _serverMonth || todayMonth(); },
    // Mês futuro mostra o que está agendado: o teto vem de `/api/month-range`.
    page: 'dashboard',
    urlsFor: _monthUrls,
    onMonth: function (month) { _initialMonthAuto = false; return loadMonth(month); },
    onRefresh: function () { return Promise.all([loadMonth(viewMonth), loadSeguranca()]); },
  });

  initTooltip();

  return _loadInitialMonth();
}

function teardownDashboard() {
  _todayGeneration++;
  _loader.invalidate();
  if (window.MesView) window.MesView.destroy();
  if (_dashNav) _dashNav.destroy();
  _dashNav = null;
  dashLoading = dashError = dashContent = dashHead = null;
  dashHorizonteEl = dashNavMount = null;
  _horizonte = null;
  _safetyPane = null;
  _safetyState = 'idle';
  _safetyGeneration++;
  _serverRefEpoch++;
  _serverRefConfirmed = false;
  _serverMonth = null;
  _serverToday = null;
  _todayLast = null;
  _initialMonthAuto = false;
  _dashRendered = false;
  _mesGeneration++;
  _mesRenderSig = null;
  _mesPayload = null;
  _mesSettledMonth = null;
  _mesErrorMonth = null;
  _contentMonth = null;
  _revealedMonth = null;
  clearTimeout(_revealTimer);
  _revealTimer = null;
}

/** URLs que a página busca para um mês — o que o aquecimento deixa no aparelho.
 * @param {string} month @returns {import('./data-contract').CacheUrl[]} */
function _monthUrls(month) {
  /** @type {import('./data-contract').CacheUrl[]} */
  const urls = [`/api/dashboard?month=${month}`, `/api/mes?month=${month}`];
  return urls.concat(_monthRegime(month) !== 'future' ? [_transacoesUrl(month)] : []);
}

// ─── PAGES REGISTRY ──────────────────────────────────────────────────────────

window.Pages = window.Pages || {};
window.Pages['dashboard'] = {
  init: initDashboard,
  teardown: teardownDashboard,
  prefetch: function () {
    // O recorte de Segurança é só do mês ativo: ao navegar por um mês passado
    // ou futuro no Dashboard, o aquecimento não o busca.
    const safety = _dashNav && viewMonth !== _currentMonth()
      ? Promise.resolve() : cachedFetch('/api/seguranca');
    return Promise.all([
      prefetchMonths(_monthUrls, 'dashboard'),
      safety,
    ]);
  },
};
})();
