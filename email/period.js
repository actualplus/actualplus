'use strict';
// @ts-check
const { big4ReferenceNote } = require('./big4-reference.js');
const { log }                              = require('../lib/utils.js');
const { pillarStatus, pillarLabel, fmtDayMonth } = require('../lib/format-shared.js');
const dates = require('../lib/dates.js');
const { getTheme, createRenderers, createFormatters, balanceTotals, cardTextLines, fmt, fmtPct, overdraftChangeLines, esc, formatDateBR, FS, LH } = require('./theme.js');
const { createEmailDocument, renderTextDocument }                              = require('./document.js');
const { send }                            = require('./transport.js');
const { makeT, monthName }                = require('./localize.js');

/** Helper local do período: sem contexto, todo literal legado continua igual. */
function _periodHelpers(context) {
  const f = createFormatters(context);
  return {
    context,
    t: makeT(context, 'period'),
    fmt: f.fmt,
    fmtPlain: f.fmtPlain,
    fmtPct,
    formatDate: f.formatDate,
    month: (index, style = 'long') => monthName(context, index, style),
  };
}

// ─── RELATÓRIO DE PERÍODO (diário/semanal) ───────────────────────────────────
// Estrutura de `data` (vinda de fetchDailyReportData/fetchWeeklyReportData):
//   { total, prevTotal, delta, pct, byGroup, byCategory, topTransactions,
//     prev: { byName }, ...rótulos específicos do período }
//
// `variant` ('daily' | 'weekly') separa o conteúdo editorial: os dois ganham
// hero/bullets/saldos resumidos. O diário mostra "Onde foi o dinheiro"
// (categoryBars); o semanal mostra Destino da despesa, Maiores categorias contra
// a semana anterior e o grid Plano Consciente. Nenhum dos dois gera PNG.

// Categoria que explica a variação, usada no hero, no preheader e nos fatos da
// Leitura: em alta, a que mais SUBIU; em queda, a que mais CAIU; estável, nenhuma.
// `categoryChanges` vem completo de `actual/reports.js`; sem ele, sai da união
// de `byCategory` com o período anterior. Empate: a primeira da lista.
/** @param {any} data @returns {{categoria:string, delta:number, fall:boolean}|null} */
function _topDriver(data) {
  const fall = data.delta < 0;
  if (data.delta === 0) return null;
  let best = null;
  for (const change of data.categoryChanges || _categoryChangesFrom(data)) {
    const size = fall ? -change.delta : change.delta;
    if (size > 0 && (!best || size > Math.abs(best.delta))) best = { ...change, fall };
  }
  return best;
}

/** @param {any} data @returns {Array<{categoria:string, delta:number}>} */
function _categoryChangesFrom(data) {
  const previous = { ...data.prev?.byName };
  const changes = (data.byCategory || []).map(row => {
    const delta = row.total - (previous[row.categoria] || 0);
    delete previous[row.categoria];
    return { categoria: row.categoria, delta };
  });
  return changes.concat(Object.entries(previous)
    .map(([categoria, total]) => ({ categoria, delta: -total })));
}

function _driverContext(comparison, driver, m) {
  const values = { comparison, category: driver.categoria };
  return esc(driver.fall
    ? m.t('hero.driverFall', '{{comparison}} · queda maior em {{category}}', values)
    : m.t('hero.driver', '{{comparison}} · puxado por {{category}}', values));
}

// Hero compartilhado por daily/weekly: eyebrow varia por variant, contexto usa
// o mesmo _topDriver + convenção "vs <anterior em minúsculo>" do antigo KPI-row.
function _periodHeroHtml(r, data, { eyebrow, deltaStr, labelPrev, m, note = '' }) {
  const topDriver  = _topDriver(data);
  // O valor em reais mora aqui, ao lado do percentual: era uma Prioridade
  // ("Despesa R$ X acima de ontem") que repetia a mesma comparação logo abaixo.
  const amount = data.pct === null ? '' : ` (${m.context ? _plainAmountLocalized(data.delta, m) : _plainAmount(data.delta)})`;
  const comparison = m.t('hero.comparison', '{{delta}} vs {{previous}}{{amount}}', {
    delta: deltaStr, previous: labelPrev.toLowerCase(), amount,
  });
  const contextHtml = topDriver ? _driverContext(comparison, topDriver, m) : comparison;
  // `fmtPlain`: semana ou dia só com reembolso tem gasto líquido NEGATIVO, e `fmt`
  // (absoluto) imprimia "R$ 40,00" onde a fonte única diz −R$ 40,00.
  return r.renderHero({ eyebrow, value: m.fmtPlain(data.total), contextHtml, note });
}

/** Teto de itens listados. Sem ele, a primeira versão renderizou
 * milhares de linhas num e-mail diário — lista que ninguém lê é o mesmo que lista
 * nenhuma, e ainda esconde o achado verdadeiro no meio. */
const IMPORT_INTEGRITY_MAX_LINES = 10;

/**
 * A seção só existe quando há o que fazer.
 *
 * Ela nasceu imprimindo três estados — conciliado, indisponível, divergente — e
 * os dois primeiros são ruído diário: uma linha dizendo "está tudo bem" todo dia
 * treina o olho a pular o bloco, e aí ele não é lido justamente no dia em que
 * aparece uma divergência. Mesmo raciocínio de "alerta que sempre grita é alerta
 * desligado" (`balance-check.js`).
 *
 * Indisponibilidade também fica de fora: é estado de subsistema, não do
 * orçamento, e tem lugar próprio — o log, a página Automação e o `notify.errors`.
 * No envio forçado (`--force-daily-email`), que pula o bank sync por construção,
 * ela seria a mensagem de todo dia sem significar nada.
 */
function _hasImportIntegrityFindings(integrity) {
  return Boolean(integrity && integrity.status === 'divergent' && (integrity.anomalies || []).length > 0);
}

function _importIntegrityLines(integrity, m = _periodHelpers(null)) {
  const todas = (integrity && integrity.anomalies) || [];
  const linhas = todas.slice(0, IMPORT_INTEGRITY_MAX_LINES).map(a =>
    m.t('importIntegrity.line',
      '{{account}} — {{type}}; local {{local}}, externo {{external}}; ID {{id}}', {
      account: a.accountName || a.accountId || m.t('importIntegrity.account', 'Conta'),
      type: a.type,
      local: a.localDate || '—',
      external: a.externalDate || '—',
      id: (a.externalId || '—').slice(0, 16),
    }));
  const resto = todas.length - linhas.length;
  if (resto > 0) linhas.push(m.t('importIntegrity.more', '… e mais {{count}} — veja Automação → Integridade.', { count: resto }));
  return linhas;
}

function _importIntegrityHtml(r, t, data, m) {
  const integrity = data.importIntegrity;
  if (!_hasImportIntegrityFindings(integrity)) return '';
  return r.sectionCard({
    title: m.t('importIntegrity.title', 'Integridade da importação'),
    content: `<p style="margin:0;color:${t.text.secondary};font-size:${FS.small}px;line-height:${LH.relaxed}">${_importIntegrityLines(integrity, m).map(esc).join('<br>')}</p>`,
  });
}

/** Pilar de gasto tem teto; pilar de aporte tem alvo. */
function _pillarKindLabel(mode, m) {
  return mode === 'cap' ? m.t('pillarKind.cap', 'teto') : m.t('pillarKind.target', 'alvo');
}

// Bullets "warn" por pilar Plano Consciente fora da meta (item.ok === false) — substitui
// o grid de cards para o variant daily (bullets são mais compactos que 4
// cards de card por dia).
function _big4Bullets(snap, m) {
  if (!snap) return [];
  const hasGF = snap.guiltFree != null;
  const pillars = [
    { key: 'fixed', label: (m.context?.t('common:pillars.fixed') ?? pillarLabel('fixed')) },
    ...(hasGF ? [{ key: 'guiltFree', label: (m.context?.t('common:pillars.guiltFree') ?? pillarLabel('guiltFree')) }] : []),
    { key: 'savings', label: (m.context?.t('common:pillars.savings') ?? pillarLabel('savings')) },
    { key: 'investment', label: (m.context?.t('common:pillars.investment') ?? pillarLabel('investment')) },
  ];
  return pillars
    .filter(p => snap[p.key] && snap[p.key].ok === false)
    .map(p => {
      const text = m.t('big4.bullet', '{{label}} em {{pct}} ({{kind}} {{target}}%).', {
        label: p.label, pct: fmtPct(snap[p.key].pct), target: snap[p.key].target,
        kind: _pillarKindLabel(p.key === 'fixed' || p.key === 'guiltFree' ? 'cap' : 'floor', m),
      });
      return { severity: 'warn', html: text, text };
    });
}

// Card "Onde foi o dinheiro" (daily): top 6 categorias via categoryBars.
// Agregar por categoria só informa quando ALGUMA categoria junta mais de uma
// transação. Num dia 1:1 este card é a lista de transações relabelada — os
// mesmos valores, trocando o favorecido pelo nome da categoria, e as duas seções
// repetem os mesmos valores uma embaixo da outra.
// Quando não há agregação, quem fica é "Maiores transações", que carrega o
// favorecido além do valor e da categoria.
//
// A contagem vem de `txCount` (período inteiro), nunca de `topTransactions`,
// que é truncado em 10. `byCategory.length` é o universo completo de categorias
// do período — `items` abaixo é o corte de 6 para exibição.
function _categoryAggregationInforms(data) {
  if (!data.byCategory || data.byCategory.length === 0) return false;
  return data.txCount == null || data.txCount > data.byCategory.length;
}

function _categoryBarsCardHtml(r, t, data, m) {
  if (!_categoryAggregationInforms(data)) return '';
  const items = data.byCategory.slice(0, 6).map(row => ({
    label:     row.categoria,
    valueHtml: m.fmtPlain(row.total),
    pct:       data.total > 0 ? row.total / data.total * 100 : 0,
    color:     r.bucketColor((data.buckets || {})[row.grupo]),
  }));
  // Escopo diz o que ficou de fora do corte de 6 — o total de categorias já
  // está aqui, não precisa de dado novo. "hoje" não serve: o e-mail inteiro é
  // de hoje, e repeti-lo no cabeçalho da seção não informa nada.
  const scope = data.byCategory.length > items.length
    ? m.t('categories.scope', '{{shown}} de {{total}}', { shown: items.length, total: data.byCategory.length })
    : undefined;
  return r.sectionCard({ title: m.t('categories.title', 'Onde foi o dinheiro'), scope, content: r.categoryBars(items) });
}

// Prioridades do semanal. Semana zerada é anomalia — o sinal provável é sync
// quebrado, não frugalidade. O diário não tem Prioridades: a alta contra ontem
// já está no topo (percentual e reais), o cheque especial é da Agenda do dia
// (7h) e do alerta por push, e os pilares não mudam de um dia para o outro.
function _weeklyBullets(data, m) {
  if (data.total !== 0) return [];
  const text = m.t('weekly.noSpending', 'Sem despesas registradas na semana.');
  return [{ severity: 'warn', html: text, text }];
}

function _balanceTotals(data) {
  return balanceTotals(data.accountBalances);
}

function _balancesSummaryHtml(r, data, m) {
  const totals = _balanceTotals(data);
  if (!totals) return '';
  return r.renderBalancesSummary({
    title: m.t('balances.title', 'Saldos'),
    onBudgetTotal: totals.onBudgetTotal,
    cardsTotal: totals.cardsTotal,
    cardLines: totals.cardLines,
  });
}

// Indicadores do mercado no Resumo diário (decisão de 19/09/2026). Só o DIÁRIO
// carrega: o semanal é sobre a semana do orçamento, e o indicador macro não tem
// recorte semanal. A regra (e só mudança entra) mora em `./indicadores.js`,
// compartilhada com o Executivo mensal.
const Indicadores = require('./indicadores.js');
const DashboardModel = require('../web/dashboard-model.js');

// Maiores categorias da semana: só o que foi GASTO. Categoria com reembolso
// maior que o gasto fica negativa e não é "maior" de nada — ela aparece na nota
// do Destino. HTML e texto leem daqui, com o mesmo corte de seis.
function _weeklyCategoryRows(data) {
  return (data.byCategory || [])
    .filter(row => row.total > 0)
    .slice(0, 6)
    .map(row => ({ name: row.categoria, curr: row.total, prev: data.prev?.byName?.[row.categoria] || 0 }));
}

function _weeklyTrendCardsHtml(r, data, labelCurr, labelPrev, m) {
  const destination = r.renderDestinoSection({ groups: data.byGroup, buckets: data.buckets, periodPhrase: m.t('weekly.periodPhrase', 'na semana') });
  const comparison = r.renderCategoryComparison({ rows: _weeklyCategoryRows(data), labelCurr, labelPrev });
  const categories = comparison
    ? r.sectionCard({ title: m.t('weekly.topCategories', 'Maiores categorias'), content: comparison })
    : '';
  return [destination, categories];
}

// Monta o corpo do variant weekly: hero, Leitura, Plano Consciente do mês em
// andamento, Destino, Maiores categorias e transações. Cheque especial e
// saldos ficam com a Agenda do dia, que sai no mesmo domingo de manhã.
function _buildWeeklyBody({ r, t, data, labelCurr, labelPrev, deltaStr, hasGroups, bullets, m }) {
  const hero = _periodHeroHtml(r, data, { eyebrow: m.t('weekly.hero', 'Gasto da semana'), deltaStr, labelPrev, m,
    note: m.t('weekly.note', 'Despesa operacional da semana, líquida de abatimentos e sem transferências. É o realizado; agendamentos futuros não entram.') });

  let big4SnapshotHtml = '';
  if (data.big4Snapshot) {
    const snap = data.big4Snapshot;
    const [sy, sm] = snap.currentMonth.split('-').map(Number);
    const monthLabel = m.month(sm) + ' ' + sy;
    const hasGF = snap.guiltFree != null;

    // Card por pilar: `renderPillarCard` (email/theme.js), o mesmo do Executivo.
    // Mês do snapshot é o corrente (`partial`), e a base é a renda de referência.
    const b4Card = ({ label, item, segColor, mode = 'cap' }) => r.renderPillarCard({
      label, item, segColor, mode,
      isCurrent: snap.partial !== false,
      income: snap.projectedIncome,
    });

    // Um pilar por linha no telefone (`email-stack`), como no Executivo e no
    // Orçado vs Realizado: dois a dois, o card tinha ~170 px e o rótulo "sem
    // aporte agendado" levava a folha a 460 px.
    const labels = {
      fixed: m.context?.t('common:pillars.fixed') ?? 'Fixos',
      guiltFree: m.context?.t('common:pillars.guiltFree') ?? 'Gasto livre',
      savings: m.context?.t('common:pillars.savings') ?? 'Reserva',
      investment: m.context?.t('common:pillars.investment') ?? 'Investimentos',
    };
    const cardsHtml = hasGF
      ? `<table width="100%" cellpadding="0" cellspacing="0" role="presentation">
          <tr>
            <td width="50%" class="email-stack" style="padding-right:8px;vertical-align:top">${b4Card({ label: labels.fixed, item: snap.fixed, segColor: t.seg.fixos })}</td>
            <td width="50%" class="email-stack" style="padding-left:8px;vertical-align:top">${b4Card({ label: labels.guiltFree, item: snap.guiltFree, segColor: t.seg.guilt })}</td>
          </tr><tr><td colspan="2" style="height:10px"></td></tr>
          <tr>
            <td width="50%" class="email-stack" style="padding-right:8px;vertical-align:top">${b4Card({ label: labels.savings, item: snap.savings, segColor: t.seg.res, mode: 'floor' })}</td>
            <td width="50%" class="email-stack" style="padding-left:8px;vertical-align:top">${b4Card({ label: labels.investment, item: snap.investment, segColor: t.seg.inv, mode: 'floor' })}</td>
          </tr>
        </table>`
      : `<table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr>
          <td width="33%" class="email-stack" style="padding-right:8px;vertical-align:top">${b4Card({ label: labels.fixed, item: snap.fixed, segColor: t.seg.fixos })}</td>
          <td width="33%" class="email-stack" style="padding:0 4px;vertical-align:top">${b4Card({ label: labels.savings, item: snap.savings, segColor: t.seg.res, mode: 'floor' })}</td>
          <td width="33%" class="email-stack" style="padding-left:8px;vertical-align:top">${b4Card({ label: labels.investment, item: snap.investment, segColor: t.seg.inv, mode: 'floor' })}</td>
        </tr></table>`;

    const incomeNote = big4ReferenceNote(snap, m.context);

    big4SnapshotHtml = r.sectionCard({
      title: m.t('weekly.plan', 'Plano Consciente'),
      scope: m.t('weekly.accumulated', '{{month}} · acumulado', { month: monthLabel }),
      content: `<p style="margin:-6px 0 14px;font-size:${FS.small}px;color:${t.text.muted}">${incomeNote}</p>${cardsHtml}`,
    });
  }

  const topTxHtml = r.renderTopTransactions(data.topTransactions, m.t('transactions.title', 'Maiores transações'));
  const trendCards = hasGroups
    ? _weeklyTrendCardsHtml(r, data, labelCurr, labelPrev, m)
    : [];

  const readingHtml = r.renderReading(m.t('reading.title', READING_TITLE), data.reading);

  return [
    hero,
    readingHtml,
    r.renderPriorityList(bullets),
    big4SnapshotHtml,
    ...trendCards,
    topTxHtml,
    // O rótulo promete o que a tela entrega. "Abrir relatório semanal" apontava
    // para /relatorios, que desde o rearranjo de 11/09/2026 é só histórico de
    // meses FECHADOS — não há nada semanal lá. Já "da semana" voltou a ser
    // verdade quando /transacoes passou a aceitar `?de=&ate=`.
    r.renderLinks([
      { path: '/relatorios', label: m.t('links.reports', 'Abrir Relatórios') },
      { path: '/transacoes' + _txnRangeQuery(data, 'weekly'), label: m.t('links.weekTransactions', 'Ver transações da semana') },
    ]),
  ];
}

// Monta o corpo específico do variant daily (hero + bullets + cards) — extraído
// para manter buildPeriodEmailHtml legível com os dois variants lado a lado.
function _buildDailyBody({ r, t, data, deltaStr, labelPrev, m }) {
  const hero = _periodHeroHtml(r, data, { eyebrow: m.t('daily.hero', 'Gasto de hoje'), deltaStr, labelPrev, m,
    note: m.t('daily.note', 'Despesa operacional do dia, líquida de abatimentos e sem transferências. É o realizado; agendamentos futuros não entram.') });

  const topTxHtml = r.renderTopTransactions(data.topTransactions, m.t('transactions.title', 'Maiores transações'));

  return [
    hero,
    _categoryBarsCardHtml(r, t, data, m),
    topTxHtml,
    _importIntegrityHtml(r, t, data, m),
    _balancesSummaryHtml(r, data, m),
    Indicadores.mercadoHtml(r, t, data, m.t, { context: m.context }),
    r.renderLinks([
      { path: '/transacoes' + _txnRangeQuery(data, 'daily'), label: m.t('links.dayTransactions', 'Ver transações de hoje') },
      ...(Indicadores.mercadoRows(data, { context: m.context }).length > 0 ? [{ path: '/mercado', label: m.t('links.indicators', 'Ver indicadores') }] : []),
    ]),
  ];
}

function buildPeriodEmailHtml({ data, kicker = '', title, labelCurr, labelPrev, theme, variant = 'weekly', publicUrl = '', preheader = undefined, context = null }) {
  void kicker; // argumento legado aceito durante a migração dos callers
  const r = createRenderers(theme, { publicUrl, context });
  const m = _periodHelpers(context);
  const t = theme;
  const isDaily = variant === 'daily';

  const pct      = data.pct;
  const deltaStr = pct === null
    ? m.t('hero.noComparison', 'sem comparação')
    : `${pct > 0 ? '+' : pct < 0 ? '−' : ''}${Math.abs(pct)}%`;

  const hasGroups = data.byGroup.filter(g => !g.name.toLowerCase().includes('xfer')).length > 0;

  // Severidade do bullet substitui o glifo de emoji antigo (ℹ️/⚠️) como
  // codificação visual — cor do marcador em vez de caractere. Compartilhado
  // pelos dois variants (spike e zero-despesas fazem sentido em ambos).
  // Cada variant tem a SUA composição de prioridades, e cada uma nasce num
  // lugar só — o mesmo que a versão texto consome (ver buildPeriodEmailDocument).
  const bodyMiddle = isDaily
    ? _buildDailyBody({ r, t, data, deltaStr, labelPrev, m })
    : _buildWeeklyBody({
        r, t, data, labelCurr, labelPrev, deltaStr, hasGroups,
        bullets: _weeklyBullets(data, m), m,
      });

  const body = [
    r.renderCompactHeader({
      reportName: isDaily ? m.t('report.daily', 'Resumo diário') : m.t('report.weekly', 'Resumo semanal'),
      period: title,
    }),
    r.renderDataNotice(data.dataNotice),
    r.renderRaiseBadge(data.raise),
    ...bodyMiddle,
    r.renderFooter(),
  ];

  return r.renderEmailWrapper({ title, preheader, blocks: body, lang: context?.locale || 'pt-BR' });
}

/** Recorte de data que o link leva para a página de Transações. O e-mail fala de
 * um dia (diário) ou de uma semana (semanal), e sem os parâmetros a página abria
 * no mês inteiro — o rótulo prometia um recorte que a tela não fazia.
 * `endDate` do semanal é EXCLUSIVO; o link usa o último dia INCLUSIVO, o mesmo
 * que o cabeçalho imprime.
 * @param {any} data @param {'daily'|'weekly'} variant @returns {string} */
function _txnRangeQuery(data, variant) {
  if (variant === 'daily') return data.date ? `?de=${data.date}` : '';
  if (!data.startDate || !data.endDate) return '';
  return `?de=${data.startDate}&ate=${dates.addDays(data.endDate, -1)}`;
}

function _periodLabels(data, variant, m = _periodHelpers(null)) {
  if (variant === 'daily') {
    const dateBR = m.formatDate(data.date);
    const legacy = formatDateBR(data.date);
    const short = m.context ? m.context.fmt.fmtDayMonth(data.date) : legacy.slice(0, 5);
    return {
      reportName: m.t('report.daily', 'Resumo diário'),
      subject: m.t('subject.daily', 'Resumo diário — {{date}}', { date: short }),
      title: dateBR,
      labelCurr: m.t('label.today', 'Hoje'),
      labelPrev: m.t('label.yesterday', 'Ontem'),
    };
  }
  if (variant === 'weekly') {
    // `endDate` é EXCLUSIVO (fetchWeeklyReportData soma [endDate − 7, endDate)): o
    // último dia somado é a véspera. Imprimir `endDate` anunciava um dia que o
    // total não tem.
    const startBR = m.formatDate(data.startDate);
    const endBR = m.formatDate(dates.addDays(data.endDate, -1));
    const startShort = m.context ? m.context.fmt.fmtDayMonth(data.startDate) : startBR.slice(0, 5);
    const endShort = m.context ? m.context.fmt.fmtDayMonth(dates.addDays(data.endDate, -1)) : endBR.slice(0, 5);
    return {
      reportName: m.t('report.weekly', 'Resumo semanal'),
      subject: m.t('subject.weekly', 'Resumo semanal — {{start}}–{{end}}', { start: startShort, end: endShort }),
      title: `${startBR}–${endBR}`,
      labelCurr: m.t('label.week', 'Semana'),
      labelPrev: m.t('label.previousWeek', 'Sem. anterior'),
    };
  }
  throw new TypeError('variant must be "daily" or "weekly"');
}

function _preheaderDriver(data, m) {
  const driver = _topDriver(data);
  if (!driver) return '';
  return driver.fall
    ? m.t('preheader.driverFall', ', queda maior em {{category}}', { category: driver.categoria })
    : m.t('preheader.driver', ', puxados por {{category}}', { category: driver.categoria });
}

function _dailyPreheader(data, m) {
  let comparison;
  if (data.pct === null) {
    comparison = m.t('preheader.dailyNone', 'Sem comparação com ontem');
  } else if (data.delta > 0) {
    comparison = m.t('preheader.dailyUp', 'Gastos aumentaram {{pct}}% em relação a ontem', { pct: Math.abs(data.pct) });
  } else if (data.delta < 0) {
    comparison = m.t('preheader.dailyDown', 'Gastos diminuíram {{pct}}% em relação a ontem', { pct: Math.abs(data.pct) });
  } else {
    comparison = m.t('preheader.dailyStable', 'Gastos ficaram estáveis em relação a ontem');
  }
  return m.t('preheader.daily', '{{comparison}}{{driver}}.', {
    comparison,
    driver: _preheaderDriver(data, m),
  });
}

// Assina os dois lados. Só o negativo ganhava sinal, então o mesmo campo saía
// como "+N% vs ontem (R$ X)" e "-N% vs ontem (−R$ Y)" — o
// percentual assinado ao lado de um valor que não diz para que lado foi.
function _plainAmount(amount) {
  return `${amount < 0 ? '−' : '+'}${fmt(Math.abs(amount))}`;
}

function _plainAmountLocalized(amount, m) {
  return `${amount < 0 ? '−' : '+'}${m.fmt(Math.abs(amount))}`;
}

function _transactionTextLines(transactions, m) {
  return (transactions || []).map(tx => {
    const rawDate = String(tx.date || '');
    const iso = /^\d{8}$/.test(rawDate) ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}` : null;
    const date = iso
      ? (m.context ? m.context.fmt.fmtDayMonth(iso) : `${rawDate.slice(6, 8)}/${rawDate.slice(4, 6)}`)
      : rawDate;
    // Sem o fallback, `${tx.payee}` imprimia a string literal "null" — 24% das
    // despesas operacionais não têm payee vinculado. A cadeia payee→notes→
    // imported_description vive na query (actual/reports.js); aqui sobra o
    // último degrau, para o texto empatar com o `—` que `esc(null)` já dá ao
    // HTML.
    const payee = tx.payee || '—';
    return `${date} — ${payee}: ${m.fmt(tx.valor)} (${tx.categoria})`;
  });
}

function _big4TextLines(snapshot, m) {
  if (!snapshot) return [m.t('weekly.noPlanData', 'Sem dados do Plano Consciente neste período.')];
  const pillarLabelFor = key => m.context?.t('common:pillars.' + key) ?? pillarLabel(key);
  const f = m.context ? createFormatters(m.context) : null;
  const pillars = [
    { label: pillarLabelFor('fixed'), item: snapshot.fixed, mode: 'cap' },
    ...(snapshot.guiltFree ? [{ label: pillarLabelFor('guiltFree'), item: snapshot.guiltFree, mode: 'cap' }] : []),
    { label: pillarLabelFor('savings'), item: snapshot.savings, mode: 'floor' },
    { label: pillarLabelFor('investment'), item: snapshot.investment, mode: 'floor' },
  ];
  return [big4ReferenceNote(snapshot, m.context), ...pillars
    .filter(pillar => pillar.item)
    .map(pillar => {
      // Mesma regra do card: `ok === null` é indisponível, não meta furada.
      // Imprimir a meta de um pilar não-mensurável sugere que ele foi medido.
      if (pillar.item.ok == null) {
        const key = {
          unsupported_currency: 'unsupportedCurrency',
          account_missing: 'accountMissing',
          categories_not_configured: 'categoriesMissing',
          categories_not_found: 'categoriesMissing',
          no_income: 'noIncome',
          not_configured: 'notConfigured',
        }[pillar.item.unavailableReason];
        const reason = key && m.context ? m.context.t('common:pillars.' + key) : null;
        return `${pillar.label}: ${reason || pillar.item.detail || m.t('weekly.unavailable', 'indisponível')}`;
      }
      const status = (f?.pillarStatus || pillarStatus)(pillar.item, {
        mode: pillar.mode, isCurrent: snapshot.partial !== false, income: snapshot.projectedIncome,
      });
      if (status.tone === 'mute') return `${pillar.label}: ${status.text} — ${m.fmtPlain(pillar.item.amount)}`;
      return m.t('weekly.pillarLine', '{{label}}: {{pct}} ({{kind}} {{target}}%) — {{amount}}; {{status}}', {
        label: pillar.label, pct: fmtPct(pillar.item.pct), target: pillar.item.target,
        kind: _pillarKindLabel(pillar.mode, m),
        amount: m.fmtPlain(pillar.item.amount), status: status.text,
      });
    })];
}

function _categoryTextLines(data, variant, m) {
  const rows = (data.byCategory || []).slice(0, 6);
  if (rows.length === 0) return [m.t('categories.empty', 'Sem despesas por categoria neste período.')];
  if (variant === 'daily') {
    return rows.map(row => `${row.categoria}: ${m.fmtPlain(row.total)}`);
  }
  return _weeklyCategoryRows(data).map(row => {
    // Sem gasto na semana anterior, a diferença É o total, e o parêntese vira
    // um eco: "R$ X (+R$ X vs semana anterior)". Tem forma de
    // comparação e não carrega nenhuma.
    if (row.prev === 0) return m.t('categories.noPreviousSpending', '{{name}}: {{value}} (sem gasto na semana anterior)', { name: row.name, value: m.fmt(row.curr) });
    const difference = row.curr - row.prev;
    return m.t('categories.compare', '{{name}}: {{value}} ({{sign}}{{difference}} vs semana anterior)', {
      name: row.name, value: m.fmt(row.curr), sign: difference >= 0 ? '+' : '−',
      difference: m.fmt(Math.abs(difference)),
    });
  });
}

function _balanceTextLines(data, m) {
  const totals = _balanceTotals(data);
  if (!totals) return [m.t('balances.empty', 'Sem saldos disponíveis.')];
  const plain = totals.onBudgetTotal < 0 ? '−' : '+';
  return [
    m.t('balances.accountsLine', 'Contas: {{amount}}', { amount: `${plain}${m.fmt(Math.abs(totals.onBudgetTotal))}` }),
    ...(totals.cardLines ? cardTextLines(totals.cardLines, m.context)
      : totals.cardsTotal === undefined ? [] : [m.t('balances.cardsLine', 'Cartões: {{amount}}', {
        amount: `${totals.cardsTotal < 0 ? '−' : '+'}${m.fmt(Math.abs(totals.cardsTotal))}`,
      })]),
  ];
}

/**
 * Seções da versão texto, sem título nem links. Fonte única da versão texto do
 * e-mail e dos fatos da Leitura da semana (`weeklyReadingFacts`): o LLM lê
 * exatamente as linhas que o e-mail imprime.
 * @param {any} data @param {'daily'|'weekly'} variant
 * @param {ReturnType<typeof _periodLabels>} labels
 * @returns {Array<{heading: string, lines: string[]}>}
 */
function _periodTextSections(data, variant, labels, m) {
  const priorityLines = variant === 'daily' ? [] : _weeklyBullets(data, m).map(bullet => bullet.text);
  const resultLines = [
    m.t(variant === 'daily' ? 'text.todaySpending' : 'text.weekSpending',
      variant === 'daily' ? 'Gasto de hoje: {{amount}}' : 'Gasto da semana: {{amount}}',
      { amount: m.fmtPlain(data.total) }),
    data.pct === null
      ? m.t('text.noComparison', 'Sem comparação com {{previous}}.', { previous: labels.labelPrev.toLowerCase() })
      : m.t('text.vsPrevious', '{{pct}}% vs {{previous}} ({{amount}}).', {
        pct: `${data.pct > 0 ? '+' : data.pct < 0 ? '−' : ''}${Math.abs(data.pct)}`,
        previous: labels.labelPrev.toLowerCase(),
        amount: m.context ? _plainAmountLocalized(data.delta, m) : _plainAmount(data.delta),
      }),
  ];
  // Seção sem conteúdo não existe — o HTML já omitia (renderPriorityList
  // devolve '' para lista vazia) e o texto imprimia "Nenhuma prioridade de
  // tendência.", então as duas superfícies discordavam sobre a existência da
  // seção. A única prioridade do semanal é a semana zerada.
  const prioritySection = priorityLines.length > 0
    ? [{ heading: m.t('text.priorities', 'Prioridades'), lines: priorityLines }]
    : [];
  // Rótulos espelham o HTML: o card do diário se chama "Onde foi o dinheiro",
  // o do semanal "Maiores categorias", e o do Plano Consciente "Plano Consciente Ramit". O texto
  // chamava os três de outra coisa.
  const txLines = _transactionTextLines(data.topTransactions, m);
  // Mesmo gate do HTML: sem agregação, a seção não existe em superfície nenhuma.
  // Aplicá-lo só no card faria o texto listar categorias que o HTML escondeu.
  const categorySection = _categoryAggregationInforms(data)
    ? [{ heading: variant === 'daily' ? m.t('categories.title', 'Onde foi o dinheiro') : m.t('weekly.topCategories', 'Maiores categorias'), lines: _categoryTextLines(data, variant, m) }]
    : [];
  const noTransactions = [m.t('text.noTransactions', 'Sem transações no período.')];
  return variant === 'daily'
    ? [
        { heading: m.t('text.result', 'Resultado'), lines: resultLines },
        ...categorySection,
        { heading: m.t('transactions.title', 'Maiores transações'), lines: txLines.length > 0 ? txLines : noTransactions },
        ...(_hasImportIntegrityFindings(data.importIntegrity) ? [{ heading: m.t('importIntegrity.title', 'Integridade da importação'), lines: _importIntegrityLines(data.importIntegrity, m) }] : []),
        { heading: m.t('balances.title', 'Saldos'), lines: _balanceTextLines(data, m) },
        ...(Indicadores.mercadoTextLines(data, { context: m.context }).length > 0 ? [{ heading: m.t('mercado.title', 'Indicadores'), lines: Indicadores.mercadoTextLines(data, { context: m.context }) }] : []),
      ]
    : [
        { heading: m.t('text.result', 'Resultado'), lines: resultLines },
        ...prioritySection,
        { heading: m.t('weekly.plan', 'Plano Consciente'), lines: _big4TextLines(data.big4Snapshot, m) },
        ...categorySection,
        { heading: m.t('transactions.title', 'Maiores transações'), lines: txLines.length > 0 ? txLines : noTransactions },
      ];
}

function buildPeriodEmailDocument({ data, theme, variant = undefined, publicUrl = '', context = null }) {
  const m = _periodHelpers(context);
  const labels = _periodLabels(data, variant, m);
  const preheader = variant === 'daily'
    ? _dailyPreheader(data, m)
    : m.t('preheader.weekly', 'Tendência da semana, desvios e próximos ajustes.');
  const links = publicUrl
    ? variant === 'daily'
      ? [{ label: m.t('links.dayTransactions', 'Ver transações de hoje'), url: `${publicUrl}/transacoes${_txnRangeQuery(data, 'daily')}` }]
      : [
          { label: m.t('links.reports', 'Abrir Relatórios'), url: `${publicUrl}/relatorios` },
          { label: m.t('links.weekTransactions', 'Ver transações da semana'), url: `${publicUrl}/transacoes${_txnRangeQuery(data, 'weekly')}` },
        ]
    : [];
  const sections = _periodTextSections(data, variant, labels, m);
  // Mesma posição do HTML: logo depois do resultado, antes das prioridades.
  if (variant !== 'daily' && data.reading) {
    sections.splice(1, 0, { heading: m.t('reading.title', READING_TITLE), lines: [data.reading] });
  }
  if (links.length === 0) sections.push({ heading: m.t('text.links', 'Links'), lines: [m.t('text.noLinks', 'Nenhum link configurado.')] });
  const text = renderTextDocument({
    title: labels.subject,
    preheader,
    sections,
    links,
  });

  return createEmailDocument({
    subject: labels.subject,
    preheader,
    html: buildPeriodEmailHtml({
      data,
      title: labels.title,
      labelCurr: labels.labelCurr,
      labelPrev: labels.labelPrev,
      theme,
      variant,
      publicUrl,
      preheader,
      context,
    }),
    text,
  });
}

const READING_TITLE = 'Leitura da semana';

/** Compras fora do padrão datadas dentro da semana do e-mail (`endDate` exclusivo).
 * @param {any} data @returns {string[]} */
function _weekOutlierLines(data, m) {
  return (data.outliers || [])
    .filter(o => o.date >= data.startDate && o.date < data.endDate)
    .map(o => m.t('reading.outlier', '{{date}} — {{description}}: {{amount}} em {{category}} (mediana da categoria: {{median}})', {
      date: m.context ? m.context.fmt.fmtDayMonth(o.date) : fmtDayMonth(o.date),
      description: o.description, amount: m.fmt(o.amount), category: o.category, median: m.fmt(o.median),
    }));
}

/** Folga até o salário, com a regra da manchete do Dashboard: teto diário só com
 * folga positiva; sem folga, o que falta. Envelope (`available` booleano) fica
 * de fora: a folga dele é a do pool, dita em outro lugar.
 * @param {any} dailyBudget @param {any} m @returns {string[]} */
function _dailyBudgetLines(dailyBudget, m) {
  if (!dailyBudget || !Number.isFinite(dailyBudget.available) || !dailyBudget.until) return [];
  const date = m.context ? m.context.fmt.fmtDayMonth(dailyBudget.until) : fmtDayMonth(dailyBudget.until);
  if (dailyBudget.available > 0 && Number.isFinite(dailyBudget.perDay)) {
    const key = dailyBudget.untilSalary ? 'reading.dailyBudgetUntilSalary' : 'reading.dailyBudgetUntil';
    const legacy = dailyBudget.untilSalary
      ? '{{perDay}}/dia pelos próximos {{days}} dias ({{available}} até o salário, em {{date}}; não conta receita a receber nem cheque especial)'
      : '{{perDay}}/dia pelos próximos {{days}} dias ({{available}} até {{date}}, sem salário agendado antes; não conta receita a receber nem cheque especial)';
    const params = { perDay: m.fmt(dailyBudget.perDay), days: dailyBudget.daysRemaining, available: m.fmt(dailyBudget.available), date };
    // Salário depois do fim do mês: a mesma parte do mês que a manchete da tela.
    const month = DashboardModel.folgaMonthPart(dailyBudget);
    if (month) {
      return [m.t('reading.dailyBudgetMonthPart',
        '{{perDay}}/dia pelos próximos {{days}} dias ({{available}} até o salário, em {{date}}; {{monthAmount}} até {{monthEnd}} e {{reserved}} reservados até o salário; não conta receita a receber nem cheque especial)',
        { ...params, monthAmount: m.fmt(month.amount), reserved: m.fmt(month.reserved),
          monthEnd: m.context ? m.context.fmt.fmtDayMonth(month.end) : fmtDayMonth(month.end) })];
    }
    return [m.t(key, legacy, params)];
  }
  const key = dailyBudget.untilSalary ? 'reading.noAllowanceUntilSalary' : 'reading.noAllowanceUntil';
  const legacy = dailyBudget.untilSalary
    ? 'Sem folga até o salário, em {{date}}: faltam {{amount}} no saldo bancário para o que já tem destino, sem contar receita a receber nem cheque especial'
    : 'Sem folga até {{date}}, sem salário agendado antes: faltam {{amount}} no saldo bancário para o que já tem destino, sem contar receita a receber nem cheque especial';
  return [m.t(key, legacy, {
    amount: m.fmt(-dailyBudget.available), date,
  })];
}

/** Agendamentos atrasados e a próxima receita do mês: o que decide se a folga
 * aperta ou alivia nos próximos dias. @param {any} data @param {any} m @returns {string[]} */
function _agendaLines(data, m) {
  const lines = (data.overdueSchedules || []).map(s =>
    m.t('reading.overdue', 'Atrasado: {{name}} — {{amount}}, venceu em {{date}}', {
      name: s.name, amount: m.fmtPlain(s.amount),
      date: m.context ? m.context.fmt.fmtDayMonth(s.dueDate) : fmtDayMonth(s.dueDate),
    }));
  const income = data.nextIncome;
  if (income) lines.push(m.t('reading.nextIncome', 'Próxima receita agendada: {{name}} — {{amount}} em {{date}}', {
    name: income.name, amount: m.fmt(income.amount),
    date: m.context ? m.context.fmt.fmtDayMonth(income.date) : fmtDayMonth(income.date),
  }));
  return lines;
}

function _driverFact(driver, m) {
  const values = { category: driver.categoria, amount: m.fmt(Math.abs(driver.delta)) };
  return driver.fall
    ? m.t('reading.topFall', 'Maior queda vs semana anterior: {{category}} (−{{amount}})', values)
    : m.t('reading.topRise', 'Maior alta vs semana anterior: {{category}} (+{{amount}})', values);
}

/**
 * Fatos da Leitura da semana: as seções que a versão texto do e-mail imprime,
 * mais Compras fora do padrão da semana, a folga diária, a agenda (atrasados e
 * próxima receita) e a mudança do cheque especial na semana. Valores já formatados
 * — o LLM copia, não calcula.
 * @param {any} data  `fetchWeeklyReportData` + `outliers` + `dailyBudget`
 * @returns {string}
 */
function weeklyReadingFacts(data, context = null) {
  const m = _periodHelpers(context);
  const labels = _periodLabels(data, 'weekly', m);
  const outliers = _weekOutlierLines(data, m);
  const folga = _dailyBudgetLines(data.dailyBudget, m);
  const agenda = _agendaLines(data, m);
  // Fora do e-mail (o estado é da Agenda do dia); a Leitura recebe só a mudança.
  const overdraft = overdraftChangeLines(data.overdraftInUse, data.overdraftAtStart, context);
  // A categoria do topo do e-mail só existe no HTML; sem ele nos fatos, o
  // LLM elegia outra categoria e o texto contradizia a linha logo acima.
  const driver = _topDriver(data);
  const [result, ...rest] = _periodTextSections(data, 'weekly', labels, m);
  const sections = [
    { heading: m.t('reading.week', 'Semana'), lines: [labels.title] },
    driver
      ? { ...result, lines: [...result.lines, _driverFact(driver, m)] }
      : result,
    ...rest,
    ...(outliers.length > 0 ? [{ heading: m.t('reading.outliers', 'Compras fora do padrão'), lines: outliers }] : []),
    ...(folga.length > 0 ? [{ heading: m.t('reading.dailyAllowance', 'Folga diária'), lines: folga }] : []),
    ...(agenda.length > 0 ? [{ heading: m.t('reading.agenda', 'Agenda'), lines: agenda }] : []),
    ...(overdraft.length > 0 ? [{ heading: m.t('reading.overdraft', 'Cheque especial (mudança na semana)'), lines: overdraft }] : []),
  ];
  return sections.map(section => `${section.heading}:\n${section.lines.map(line => `- ${line}`).join('\n')}`)
    .join('\n\n');
}

/** Contexto explícito do pipeline; sem ele, a preferência confirmada. */
function resolveEmailContext(context) {
  if (context) return context;
  const { emailLocaleContext } = require('./context.js');
  return emailLocaleContext();
}

async function _sendPeriodReport(emailConfig, opts) {
  const theme = getTheme();
  const context = resolveEmailContext(opts.context);
  const m = _periodHelpers(context);
  const labels = _periodLabels(opts.data, opts.variant, m);
  log(`\n📧 Gerando ${labels.reportName.toLowerCase()}...`);
  const document = buildPeriodEmailDocument({
    data: opts.data,
    theme,
    variant: opts.variant,
    publicUrl: emailConfig.publicUrl,
    context,
  });
  await send(emailConfig, document);
}

async function sendDailyReport(emailConfig, data, context = null) {
  await _sendPeriodReport(emailConfig, {
    data,
    variant: 'daily',
    context,
  });
}

async function sendWeeklyReport(emailConfig, data, context = null) {
  await _sendPeriodReport(emailConfig, {
    data,
    variant: 'weekly',
    context,
  });
}

module.exports = { buildPeriodEmailHtml, buildPeriodEmailDocument, sendDailyReport, sendWeeklyReport, weeklyReadingFacts, resolveEmailContext, _topDriver, _importIntegrityLines, _hasImportIntegrityFindings, IMPORT_INTEGRITY_MAX_LINES };
