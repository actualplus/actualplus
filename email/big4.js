'use strict';
// @ts-check
const { log }                                   = require('../lib/utils.js');
const config                                    = require('../config/config.js');
const { createRenderers, createFormatters, fmtPct, fmtPp, esc, getTheme, FS, FW, isPillarUnavailable, fmtReserveCoverage } = require('./theme.js');
const FormatShared = require('../lib/format-shared.js');
const { adherenceStanding, isNoCommitmentPillar, pillarLabel } = FormatShared;
const { BIG4_COLORS, generateBig4ChartImages, monthsWithData } = require('./charts.js');
const { send }                                  = require('./transport.js');
const { createEmailDocument, renderTextDocument } = require('./document.js');
const { big4ReferenceNote } = require('./big4-reference.js');
const { reserveLiquidityText } = require('../web/dashboard-model.js');
const { makeT, monthName } = require('./localize.js');
const { resolveEmailContext } = require('./period.js');

// ─── BIG 4 RAMIT — RELATÓRIO HISTÓRICO ──────────────────────────────────────

const BIG4_PREHEADER = 'Pilares, pontuação e evolução da reserva.';

function _big4Helpers(context) {
  const f = createFormatters(context);
  const shared = context ? FormatShared.createForLocale(context) : FormatShared;
  return {
    context,
    t: makeT(context, 'big4'),
    f,
    fmt: f.fmt,
    fmtPlain: f.fmtPlain,
    fmtPct,
    month: index => monthName(context, index),
    monthShort: index => monthName(context, index, 'short'),
    pillar: key => context?.t('common:pillars.' + key) ?? pillarLabel(key),
    pillarStatus: shared.pillarStatus,
    fmtReserveCoverage: (current, target) => fmtReserveCoverage(current, target, context),
  };
}

function _pillarDefinitions(hasGuiltFree, m = _big4Helpers(null)) {
  return [
    { key: 'fixed',      label: m.pillar('fixed'),      dir: '≤', avgKey: 'avgFixed' },
    ...(hasGuiltFree ? [{ key: 'guiltFree', label: m.pillar('guiltFree'), dir: '≤', avgKey: 'avgGuiltFree' }] : []),
    { key: 'savings',    label: m.pillar('savings'),    dir: '≥', avgKey: 'avgSavings' },
    { key: 'investment', label: m.pillar('investment'), dir: '≥', avgKey: 'avgInvestment' },
  ];
}

function _shortPeriodLabel(month, m = _big4Helpers(null)) {
  return month
    ? `${m.monthShort(month.month)}/${String(month.year).slice(2)}`
    : '—';
}

function _historyPeriodLabel(months, m = _big4Helpers(null)) {
  const first = months[0];
  const last = months[months.length - 1];
  if (!first || !last) return m.t('period.year', 'ano {{year}}', { year: new Date().getFullYear() });
  return first.year === last.year
    ? m.t('period.year', 'ano {{year}}', { year: first.year })
    : `${_shortPeriodLabel(first, m)}–${_shortPeriodLabel(last, m)}`;
}

function _periodContext(data, m = _big4Helpers(null)) {
  const months = monthsWithData(data.history);
  const curr = months.find(month => month.partial) || months[months.length - 1] || null;
  const prev = curr
    ? months.slice(0, months.indexOf(curr)).reverse().find(month => !month.partial) || null
    : null;
  return {
    months,
    curr,
    prev,
    currShort: _shortPeriodLabel(curr, m),
    prevShort: _shortPeriodLabel(prev, m),
  };
}

function _validCompletePeriods(months) {
  return (months || []).filter(month => !month.partial && month.income > 0);
}

function _isEvaluablePeriod(period) {
  return Boolean(period && period.income > 0);
}

function _usesConfiguredInvestmentGate(pillar) {
  return pillar.key === 'investment';
}

function _targetLabel(pillar, m = _big4Helpers(null), capitalized = false) {
  if (_usesConfiguredInvestmentGate(pillar)) {
    return capitalized ? m.t('target.configuredCap', 'Alvo configurado') : m.t('target.configured', 'alvo configurado');
  }
  if (_pillarMode(pillar) === 'cap') return capitalized ? m.t('target.capCap', 'Teto') : m.t('target.cap', 'teto');
  return capitalized ? m.t('target.floorCap', 'Alvo') : m.t('target.floor', 'alvo');
}

/** @param {{dir: string}} pillar @returns {'floor'|'cap'} */
const _pillarMode = pillar => (pillar.dir === '≥' ? 'floor' : 'cap');

// `okRate` nulo é pilar sem nenhum mês com meta na janela (`_aggregateBig4`):
// "0% dos meses na meta" acusaria falha onde não houve compromisso.
const NO_COMMITMENT_PERIOD = 'sem aporte agendado no período';

function _goalStatus(pillar, item, m) {
  if (item.ok) return m.t('verdict.onTrack', 'em dia');
  const fora = _pillarMode(pillar) === 'cap' ? m.t('verdict.overCap', 'fora do teto') : m.t('verdict.underTarget', 'fora do alvo');
  return _usesConfiguredInvestmentGate(pillar) ? m.t('verdict.configured', '{{state}} configurado', { state: fora }) : fora;
}

function _mainDeviation(pillarDefinitions, period, m = _big4Helpers(null)) {
  if (!period) return null;
  if (period.income <= 0) return { kind: period.incomeReference ? 'no-reference' : 'no-income' };
  const failures = pillarDefinitions.flatMap(pillar => {
    const item = period[pillar.key];
    if (!item || item.ok || isPillarUnavailable(item)) return [];
    const distance = pillar.dir === '≤'
      ? item.pct - item.target
      : item.target - item.pct;
    return [{
      kind: _usesConfiguredInvestmentGate(pillar) || distance <= 0 ? 'configured' : 'ratio',
      label: pillar.label,
      pp: distance,
      cap: pillar.dir === '≤',
      direction: m.t(pillar.dir === '≤' ? 'direction.above' : 'direction.below', pillar.dir === '≤' ? 'acima' : 'abaixo'),
    }];
  });
  const configured = failures.find(deviation => deviation.kind === 'configured');
  if (configured) return configured;
  return failures.reduce((main, deviation) =>
    !main || deviation.pp > main.pp ? deviation : main, null);
}

// Sem desvio não há frase: "4/4" logo acima já diz que todos estão em dia.
function _mainDeviationText(deviation, m) {
  if (!deviation) return '';
  if (deviation.kind === 'no-reference') return m.t('deviation.noReference', 'Sem receita-base positiva para avaliar os pilares.');
  if (deviation.kind === 'no-income') return m.t('deviation.noIncome', 'Sem receita no período para avaliar os pilares.');
  if (deviation.kind === 'configured') return m.t('deviation.configured', '{{label}} fora do alvo configurado.', { label: deviation.label });
  return m.t('deviation.main', 'Maior desvio: {{label}}, {{pp}} p.p. {{direction}} do {{target}}.', {
    label: deviation.label, pp: deviation.pp, direction: deviation.direction,
    target: deviation.cap ? m.t('target.cap', 'teto') : m.t('target.floor', 'alvo'),
  });
}

function _big4Subject(data, m) {
  const { curr } = _periodContext(data, m);
  const date = curr || { month: new Date().getMonth() + 1, year: new Date().getFullYear() };
  return m.t('subject', 'Plano Consciente — {{month}}/{{year}}', {
    month: m.context?.locale === 'en' ? m.month(date.month) : m.month(date.month).toLocaleLowerCase('pt-BR'),
    year: date.year,
  });
}

// Veredito curto do pilar num período, para caber na coluna da comparação: a folga
// em reais ("R$ X abaixo do limite") mora no Orçado vs Realizado. Mês em andamento
// não tem veredito; piso sem aporte agendado é neutro; Investimentos fala da meta
// CONFIGURADA, porque o percentual ali é só referência.
function _periodVerdict(r, pd, p, partial, m) {
  if (!p || isPillarUnavailable(p)) return r.pill(m.t('verdict.noData', 'Sem dado'), 'mute');
  if (partial) return r.pill(m.t('verdict.partial', 'Parcial'), 'info');
  if (isNoCommitmentPillar(p, _pillarMode(pd))) return r.pill(m.t('verdict.noCommitment', 'Sem aporte agendado'), 'mute');
  const word = p.ok ? m.t('verdict.onTrackCap', 'Em dia') : (_pillarMode(pd) === 'cap' ? m.t('verdict.overCapCap', 'Fora do teto') : m.t('verdict.underTargetCap', 'Fora do alvo'));
  return r.pill(_usesConfiguredInvestmentGate(pd) && !p.ok ? m.t('verdict.configured', '{{state}} configurado', { state: word }) : word, p.ok ? 'ok' : 'bad');
}

// Comparação de um pilar: lê da esquerda (anterior) para a direita (atual), valor
// em --text, veredito no badge e a variação em texto neutro. Antes o atual vinha
// à esquerda e um triângulo verde/vermelho codificava "melhorou", não a direção —
// "▼ +3pp" (prova de 15/09/2026, P5).
function _buildBig4CompCard(t, r, pd, cp, pp, currLbl, prevLbl, avg, curr, m) {
  if (!cp && !pp) return '';
  const cor    = BIG4_COLORS[pd.key];   // = theme.seg (cor segue a entidade)
  const delta  = cp && pp && !isPillarUnavailable(cp) && !isPillarUnavailable(pp) ? cp.pct - pp.pct : null;
  const target = cp?.target ?? pp?.target ?? avg?.target ?? 0;
  // Um período por linha — anterior em cima, atual embaixo —, cada um com rótulo,
  // valor e badge lado a lado. Em colunas, o badge "Fora do alvo configurado" não cabia
  // na metade do card de ~250 px e invadia a coluna vizinha; empilhado, o badge
  // tem a largura do card inteira e a leitura segue a ordem do tempo. Layout fixo:
  // sem ele o valor começava em x diferente em cada card, empurrado pelo rótulo.
  const row = (p, lbl, partial) => `<tr>
      <td width="52" style="width:52px;padding:6px 0 0;vertical-align:middle;font-size:${FS.caption}px;color:${t.text.muted};white-space:nowrap">${lbl}</td>
      <td width="56" style="width:56px;padding:6px 6px 0 0;vertical-align:middle;font-size:${FS.title}px;font-weight:${FW.extrabold};color:${p && !isPillarUnavailable(p) ? t.text.primary : t.text.muted};font-variant-numeric:tabular-nums;white-space:nowrap">${p && !isPillarUnavailable(p) ? fmtPct(p.pct) : '—'}</td>
      <td style="padding:6px 0 0;vertical-align:middle">${_periodVerdict(r, pd, p, partial, m)}</td>
    </tr>`;
  const avgText = avg
    ? m.t('comparison.average', ' · média {{pct}} · {{status}}', {
      pct: fmtPct(avg.pct),
      status: avg.okRate == null ? m.t('verdict.noCommitmentPeriod', NO_COMMITMENT_PERIOD)
        : m.t('comparison.onTrackMonths', '{{state}} em {{rate}}% dos meses', {
          state: _usesConfiguredInvestmentGate(pd) ? m.t('verdict.onTrackConfigured', 'em dia no alvo configurado') : m.t('verdict.onTrack', 'em dia'),
          rate: avg.okRate,
        }),
    })
    : '';
  return `<div style="border-left:3px solid ${cor};padding:1px 0 1px 12px">
    <p style="margin:0 0 2px;font-size:${FS.caption}px;font-weight:${FW.extrabold};color:${t.text.primary};text-transform:uppercase;letter-spacing:0.08em">${pd.label}</p>
    <p style="margin:0 0 10px;font-size:${FS.caption}px;color:${t.text.muted}">${_targetLabel(pd, m, true)}: ${pd.dir}${target}%${avgText}</p>
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="table-layout:fixed">
      ${row(pp, prevLbl, false)}
      ${row(cp, currLbl + (curr?.partial ? '*' : ''), !!curr?.partial)}
    </table>
    ${delta === null ? '' : `<p style="margin:8px 0 0;font-size:${FS.caption}px;color:${t.text.muted}">${m.t('comparison.since', '{{delta}} desde {{period}}', { delta: fmtPp(delta), period: prevLbl })}</p>`}
  </div>`;
}


function _buildBig4CompGrid(t, compCells, hasGuiltFree, _currLbl, _prevLbl) {
  if (hasGuiltFree)
    return `<table width="100%" cellpadding="0" cellspacing="0" role="presentation">
      <tr>
        <td width="50%" class="email-stack" style="padding-right:8px">${compCells[0]}</td>
        <td width="50%" class="email-stack" style="padding-left:8px">${compCells[1]}</td>
      </tr><tr><td colspan="2" style="height:10px"></td></tr>
      <tr>
        <td width="50%" class="email-stack" style="padding-right:8px">${compCells[2]}</td>
        <td width="50%" class="email-stack" style="padding-left:8px">${compCells[3]}</td>
      </tr>
    </table>`;
  return `<table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr>
    <td width="33%" class="email-stack" style="padding-right:8px">${compCells[0]}</td>
    <td width="33%" class="email-stack" style="padding:0 4px">${compCells[1]}</td>
    <td width="33%" class="email-stack" style="padding-left:8px">${compCells[2]}</td>
  </tr></table>`;
}

// Transposta (meses como linhas, pilares como colunas): 12+ meses como
// colunas estouram os 608px do email — a série temporal lê de cima p/ baixo.
function _buildBig4YtdTable(r, t, months, PILLAR_DEF, data, periodLbl, curr, m) {
  // Célula de matriz, não chip: sem raio nem calha; o gap de 2px na cor da folha
  // separa sem desenhar caixa. A varredura por coluna — enxergar qual pilar falha
  // há meses sem ler 24 números — sai do GLIFO colorido (✓ verde, ✕ vermelho),
  // não do fundo: o preenchimento antigo tinha 1,07–1,18:1 contra a folha e quem
  // de fato fazia a varredura era a cor do texto, que pintava de vermelho um
  // "138%" sem sinal (prova de 15/09/2026, P4). Valor em --text; o glifo é a
  // codificação de status, com a cor como reforço.
  //
  // Mês em andamento não recebe glifo: o rótulo da linha traz "*" e a nota explica.
  const cell = (p, pd, partial) => {
    const base = `padding:6px 4px;text-align:center;border:2px solid ${t.card}`;
    if (!p) return `<td style="${base};font-size:${FS.caption}px;color:${t.text.faint}">—</td>`;
    if (isNoCommitmentPillar(p, _pillarMode(pd))) return `<td style="${base};font-size:${FS.caption}px;color:${t.text.muted}">${m.t('verdict.noCommitmentCell', 'sem aporte agendado')}</td>`;
    const glyph = partial ? ''
      : ` <span style="font-weight:${FW.bold};color:${p.ok ? t.success.text : t.danger.text}">${p.ok ? '✓' : '✕'}</span>`;
    return `<td style="${base};font-size:${FS.small}px;font-weight:${FW.semibold};color:${t.text.primary}">${fmtPct(p.pct)}${glyph}</td>`;
  };
  const thCells = PILLAR_DEF.map(pd => {
    const avg = data[pd.avgKey];
    return `<th scope="col" style="padding:5px 4px;font-size:${FS.caption}px;font-weight:${FW.semibold};text-align:center;color:${t.text.muted}">${pd.label}<br><span style="font-weight:${FW.normal}">${_targetLabel(pd, m)} ${pd.dir}${avg?.target ?? '?'}%</span></th>`;
  }).join('');
  const monthRows = months.map(month => {
    const lbl   = `${m.monthShort(month.month)}/${String(month.year).slice(2)}`;
    const cells = PILLAR_DEF.map(pd => cell(month.income === 0 ? null : month[pd.key], pd, !!month.partial)).join('');
    return `<tr>
      <td style="padding:4px 10px;font-size:${FS.caption}px;color:${month.partial ? t.text.primary : t.text.secondary};font-weight:${month.partial ? FW.bold : FW.normal};white-space:nowrap">${lbl}${month.partial ? '*' : ''}</td>
      ${cells}
    </tr>`;
  }).join('');
  // A linha "Meses ✓" é agregado, não célula da matriz: taxa dos meses fechados com
  // ✓, em --text e separada por régua (a tabela não diz "meta": em Investimentos o
  // percentual é só referência). A cor de três faixas sobre a taxa saiu —
  // era uma segunda gramática de cor na mesma grade.
  const okCells = PILLAR_DEF.map(pd => {
    const avg = data[pd.avgKey];
    return `<td style="padding:14px 4px 3px;font-size:${FS.caption}px;font-weight:${FW.bold};text-align:center;color:${t.text.primary};">${avg?.okRate == null ? '—' : `${avg.okRate}%`}</td>`;
  }).join('');
  const noteHtml = curr?.partial
    ? `<p style="margin:6px 0 0;font-size:${FS.caption}px;color:${t.text.muted}">${m.t('ytd.partialNote', '* dados parciais até {{date}} · {{note}}', {
      date: t.generatedAt.toLocaleDateString(m.context?.locale === 'en' ? 'en-US' : 'pt-BR'),
      note: big4ReferenceNote(curr, m.context),
    })}</p>` : '';
  const mobileMonthRows = months.map(month => {
    const lbl = `${m.monthShort(month.month)}/${String(month.year).slice(2)}`;
    const evaluable = month.income !== 0;
    // Pilar sem aporte agendado não entra no "N de M": a matriz desktop o mostra
    // neutro, e a aderência (`_aggregateBig4`) também o deixa de fora.
    const present = PILLAR_DEF.filter(pd => month[pd.key] && !isNoCommitmentPillar(month[pd.key], _pillarMode(pd)));
    const okCount = evaluable ? present.filter(pd => month[pd.key].ok).length : 0;
    const total = present.length;
    // Aqui é lista, não matriz: uma linha por mês, um status por linha. Pílula é
    // a forma certa — mas pela primitiva canônica (r.pill), não remontada à mão.
    // O rótulo diz o que a cor diz: "2/4 OK" saía em vermelho, e "OK" lia como
    // veredito oposto ao da cor. Mês em andamento não recebe veredito.
    const variant = !evaluable ? 'mute'
      : month.partial ? 'info'
        : okCount === total ? 'ok'
          : okCount >= total - 1 ? 'warn' : 'bad';
    const status = !evaluable ? m.t('verdict.notEvaluable', 'Não avaliável')
      : month.partial ? m.t('verdict.partial', 'Parcial')
        : m.t('verdict.countOnTrack', '{{ok}} de {{total}} em dia', { ok: okCount, total });
    return `<tr>
      <td style="padding:7px 0;font-size:${FS.caption}px;color:${month.partial ? t.text.primary : t.text.secondary};font-weight:${month.partial ? FW.bold : FW.normal};">${lbl}${month.partial ? '*' : ''}</td>
      <td style="padding:7px 0;text-align:right;">${r.pill(status, variant)}</td>
    </tr>`;
  }).join('');
  const desktopTable = `<table width="100%" class="email-desktop-only" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
    <tr>
      <th scope="col" style="padding:5px 10px;text-align:left;font-size:${FS.caption}px;color:${t.text.muted};font-weight:${FW.semibold}">${m.t('ytd.month', 'Mês')}</th>
      ${thCells}
    </tr>
    ${monthRows}
    <tr>
      <td style="padding:14px 10px 3px;font-size:${FS.caption}px;color:${t.text.muted};font-weight:${FW.semibold};">${m.t('ytd.monthsOk', 'Meses ✓')}</td>
      ${okCells}
    </tr>
  </table>`;
  const mobileTable = `<table width="100%" class="email-mobile-only" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
    <tr>
      <th scope="col" style="padding:6px 0;text-align:left;font-size:${FS.caption}px;color:${t.text.muted};font-weight:${FW.semibold};">${m.t('ytd.month', 'Mês')}</th>
      <th scope="col" style="padding:6px 0;text-align:right;font-size:${FS.caption}px;color:${t.text.muted};font-weight:${FW.semibold};">${m.t('ytd.onTrack', 'Em dia')}</th>
    </tr>
    ${mobileMonthRows}
  </table>`;
  return r.sectionCard({
    title: m.t('ytd.title', 'Últimos 4 períodos'),
    content: `${desktopTable}${mobileTable}${noteHtml}`,
  });
}

// Housel, "razoável > racional": a repetição sustenta o plano. Com sequência
// viva (≥ 1 mês fechado seguido com todos os pilares em dia) a linha é a
// sequência; sem ela, cai na aderência agregada da janela. A regra de qual
// vence mora em `adherenceStanding` (lib/format-shared.js); aqui só se redige a
// frase.
function _adherenceLine(data, m) {
  const standing = adherenceStanding(data);
  if (standing.kind === 'streak') {
    return m.t('adherence.streak', '{{count}} meses seguidos com o Plano Consciente em dia', { count: standing.streak });
  }
  return m.t('adherence.none', 'Sem sequência ativa · {{score}}% de aderência no período', { score: standing.score });
}

function _annualEvolutionLines(data, PILLAR_DEF, periodLbl, m) {
  const completedPeriods = _validCompletePeriods(data.history).length;
  return [
    m.t('evolution.adherence', 'Aderência no período: {{score}}% ({{ok}}/{{max}} meses-pilar em dia).', {
      score: data.adherenceScore, ok: data.okCount, max: data.maxOk,
    }),
    m.t('evolution.periods', '{{period}} · {{count}} períodos completos analisados.', { period: periodLbl, count: completedPeriods }),
    ...PILLAR_DEF.flatMap(pillar => {
      const avg = data[pillar.avgKey];
      return avg
        ? [m.t('evolution.pillar', '{{label}}: média {{pct}} · {{target}} {{dir}}{{value}}% · {{status}}.', {
          label: pillar.label, pct: fmtPct(avg.pct), target: _targetLabel(pillar, m), dir: pillar.dir, value: avg.target,
          status: avg.okRate == null ? m.t('verdict.noCommitmentPeriod', NO_COMMITMENT_PERIOD)
            : m.t('evolution.pillarStatus', '{{rate}}% dos períodos {{state}}', {
              rate: avg.okRate,
              state: _usesConfiguredInvestmentGate(pillar) ? m.t('verdict.onTrackConfigured', 'em dia no alvo configurado') : m.t('verdict.onTrack', 'em dia'),
            }),
        })]
        : [];
    }),
  ];
}

function _buildAnnualEvolutionHtml(r, t, data, PILLAR_DEF, periodLbl, chart, m) {
  // Só a linha-resumo e o período: média, teto e % em dia de cada pilar já
  // estão no cabeçalho do cartão dele, logo acima. A versão texto, que não tem
  // cartões, mantém as linhas por pilar.
  const lines = _annualEvolutionLines(data, PILLAR_DEF, periodLbl, m).slice(0, 2);
  // A nota do "*" só existe quando há mês em andamento no gráfico: o e-mail de
  // fixture sintético manda 12 meses fechados e a nota aparecia sobre nenhum asterisco.
  const hasPartial = (data.history || []).some(month => month.partial);
  const chartHtml = chart
    ? `${r.imgTag(chart, m.t('evolution.chartAlt', 'Alocação da receita por período'))}
      ${hasPartial ? `<p style="margin:8px 0 12px;font-size:${FS.caption}px;color:${t.text.muted};text-align:center">${m.t('evolution.partialNote', '* mês em andamento (dados parciais)')}</p>` : '<div style="height:12px"></div>'}`
    : '';
  const summaryHtml = lines.map((line, index) =>
    `<p style="margin:${index === 0 ? '0' : '5px 0 0'};font-size:${index === 0 ? FS.body : FS.small}px;font-weight:${index === 0 ? FW.bold : FW.normal};color:${index === 0 ? t.text.primary : t.text.secondary}">${esc(line)}</p>`
  ).join('');
  return r.sectionCard({
    title: m.t('evolution.title', 'Evolução anual'),
    scope: periodLbl,
    content: chartHtml + summaryHtml,
  });
}

function _buildBig4ReserveHtml(r, t, rh, m) {
  if (!rh) {
    return r.sectionCard({
      title: m.t('reserve.title', 'Reserva'),
      content: `<p style="margin:0;font-size:${FS.small}px;color:${t.text.secondary}">${m.t('reserve.empty', 'Sem dados de reserva para este período.')}</p>`,
    });
  }
  const status = rh.complete ? 'ok' : 'warn';
  // Três estados: pronta (o que dá para resgatar hoje cobre o alvo), saldo que
  // cobre com a liquidez por confirmar, e em construção.
  const liquidez = reserveLiquidityText(rh);
  const lbl = rh.complete
    ? m.t('reserve.ready', 'reserva pronta — pode escalar investimentos')
    : rh.coveredByBalance
      ? m.t('reserve.coveredByBalance', 'o saldo cobre o alvo; {{liquidity}} — confirme antes de escalar investimentos', {
        liquidity: liquidez || m.t('reserve.unconfirmedLiquidity', 'liquidez não confirmada'),
      })
      : m.t('reserve.gap', 'falta {{amount}} ({{months}}) — prioridade antes de escalar investimentos', {
        amount: m.fmt(rh.gapAmount), months: m.f.fmtMonths(rh.gapMonths),
      });
  const pillLabel = rh.complete
    ? m.t('reserve.readyPill', 'Pronta')
    : rh.coveredByBalance
      ? m.t('reserve.liquidityPill', 'Liquidez a confirmar')
      : m.t('reserve.buildingPill', 'Em construção');
  const meter = r.renderMeter({ pct: Math.max(2, Math.min(100, rh.pct)), color: rh.complete ? t.seg.res : t.warning.accent });
  return r.sectionCard({
    title: m.t('reserve.emergencyTitle', 'Reserva de emergência'),
    content: `<table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr>
        <td style="font-size:${FS.title}px;font-weight:${FW.extrabold};color:${t.text.primary}">${m.fmtReserveCoverage(rh.currentMonths, rh.targetMonths)}</td>
        <td style="text-align:right">${r.pill(pillLabel, status)}</td>
      </tr></table>
      <p style="margin:6px 0 10px;font-size:${FS.small}px;color:${t.text.onMuted}">${m.t('reserve.detail', '{{balance}} de {{target}} · {{pct}}% da meta ({{months}}× despesa média · {{window}}: {{average}}/mês) · {{name}}', {
        balance: m.fmt(rh.currentBalance), target: m.fmt(rh.targetAmount), pct: rh.pct,
        months: rh.targetMonths, average: m.fmt(rh.avgSpending), name: esc(rh.name),
        window: m.f.fmtMonths(config.limits.avgSpendingMonths, { trimZero: true }),
      })}</p>
      ${meter}
      <p style="margin:10px 0 0;font-size:${FS.small}px;font-weight:${FW.semibold};color:${t.text.onMuted}">${lbl}</p>`,
  });
}


function buildBig4ReportHtml(data, charts, theme, { publicUrl = '', preheader = null, context = null } = {}) {
  const r      = createRenderers(theme, { publicUrl, context });
  const t      = theme;
  const m      = _big4Helpers(context);
  const { months, curr, prev, currShort, prevShort } = _periodContext(data, m);
  const currLbl = curr ? m.month(curr.month) + '/' + curr.year : '—';
  const prevLbl = prev ? m.month(prev.month) + '/' + prev.year : '—';
  // Janela de 12 meses pode cruzar a virada do ano — o rótulo de período vira
  // um range ("Ago/25–Jul/26") em vez de um ano-calendário.
  const periodLbl = _historyPeriodLabel(months, m);
  const nComplete = _validCompletePeriods(months).length;

  const PILLAR_DEF = _pillarDefinitions(data.hasGuiltFree, m);
  const totalPillars = PILLAR_DEF.length;
  const currEvaluable = _isEvaluablePeriod(curr);
  const prevEvaluable = _isEvaluablePeriod(prev);
  const hasComparison = currEvaluable && prevEvaluable;
  const currOk   = PILLAR_DEF.filter(pd => curr?.[pd.key]?.ok).length;
  const incomeCurr  = curr?.income ?? 0;
  const incomePrev  = prev?.income ?? 0;
  const mainDeviation = _mainDeviation(PILLAR_DEF, curr, m);
  const mainDeviationText = _mainDeviationText(mainDeviation, m);

  // Atual vs anterior via barCurr/barPrev; status só no valor (valueColor).
  const kpis = r.renderKpiRow([
    { label: curr?.partial ? m.t('kpi.baseIncome', 'Receita-base') : m.t('kpi.income', 'Receita {{period}}', { period: currLbl }), value: curr?.incomeReference?.source === 'unavailable' ? '—' : m.fmt(incomeCurr), color: t.chart.barCurr,
      sublabel: curr?.partial ? m.t('kpi.baseIncomeHint', '{{source}} · entradas {{amount}}', {
        source: curr.incomeReference?.source === 'median' ? m.t('kpi.median', 'mediana {{months}}m', { months: curr.incomeReference.months }) : m.t('kpi.provisional', 'provisória'),
        amount: m.fmt(curr.receivedIncome ?? 0),
      }) : m.t('kpi.fullMonth', 'mês completo') },
    { label: m.t('kpi.income', 'Receita {{period}}', { period: prevLbl }), value: m.fmt(incomePrev), color: t.chart.barPrev, sublabel: prev ? m.t('kpi.previousMonth', 'mês anterior') : '—' },
    // "Pilares OK" e "Pontuação Nm" saíram: o hero já é `${currOk}/${totalPillars}`
    // com a linha de aderência no contexto, e o texto sob o gráfico de evolução
    // repete a pontuação com o mesmo `okCount/maxOk` do sublabel. Eram a segunda
    // e a terceira impressão dos mesmos dois números.
  ]);

  // Rótulos curtos nos cards comparativos — "Julho/2026" × 2 por card × 3
  // cards estoura os 608px do email.
  const compCells = PILLAR_DEF.map(pd => _buildBig4CompCard(t, r, pd, curr?.[pd.key], prev?.[pd.key], currShort, prevShort, data[pd.avgKey], curr, m));
  const compGrid  = _buildBig4CompGrid(t, compCells, data.hasGuiltFree, currLbl, prevLbl);
  // Protagonista do Plano Consciente: é a seção que responde a manchete. Único e-mail que
  // marca `role:'act'` na mão — os outros cinco herdam de renderPriorityList.
  const comparisonHtml = hasComparison
    ? r.sectionCard({ title: m.t('comparison.title', '{{current}} vs {{previous}}', { current: currLbl, previous: prevLbl }), content: compGrid, role: 'act' })
    : r.sectionCard({
        title: m.t('comparison.label', 'Comparação'),
        role: 'act',
        content: `<p style="margin:0;font-size:${FS.small}px;color:${t.text.secondary}">${m.t('comparison.none', 'Sem dois períodos comparáveis.')}</p>`,
      });
  const ytdTable  = _buildBig4YtdTable(r, t, months.slice(-4), PILLAR_DEF, data, periodLbl, curr, m);
  const reserveHtml = _buildBig4ReserveHtml(r, t, data.reserveHealth, m);

  // "Progresso vs metas" saiu inteiro. Diferente do executivo — onde a seção
  // carregava três métricas que o Plano Consciente não mede —, aqui ela era 100% duplicata:
  // as quatro barras de pilar repetiam o grid de comparação (mesmos pct, alvo e
  // médias) e a barra de reserva repetia a seção "Reserva de emergência", que é
  // estritamente mais rica (traz saldo, meta, gap em R$ e em meses).

  const prevCompleteLbl = prev ? m.month(prev.month) + ' ' + prev.year : '';
  // Kicker compacto herda período + comparação; o subtítulo antigo ("em
  // andamento · vs ...") vira parte do rodapé, sem perda de dado.
  const kickerNote = hasComparison
    ? m.t('kicker.compare', 'Plano Consciente — {{current}} · vs {{previous}}', { current: currLbl, previous: prevCompleteLbl })
    : m.t('kicker.single', 'Plano Consciente — {{current}}', { current: currLbl });

  const hero = r.renderHero({
    eyebrow: m.t('hero.eyebrow', 'Pilares em dia'),
    value:   currEvaluable ? `${currOk}/${totalPillars}` : '—',
    contextHtml: currEvaluable
      ? [_adherenceLine(data, m), mainDeviationText].filter(Boolean).join('<br>')
      : mainDeviationText,
  });
  const ctaHtml = r.renderLinks([{ path: '/plano', label: m.t('links.plan', 'Abrir Plano Consciente') }]);
  const footerNote = data.avgIncome > 0
    ? m.t('footer.average', 'Receita média meses completos: {{amount}}/mês · {{count}} meses completos', { amount: m.fmt(data.avgIncome), count: nComplete })
    : m.t('footer.partial', '{{period}} · mês em andamento', { period: periodLbl });

  const body = [
    r.renderCompactHeader({ reportName: m.t('reportName', 'Plano Consciente'), period: kickerNote.replace(/^[^—]*— /, '') }),
    hero,
    kpis,
    comparisonHtml,
    _buildAnnualEvolutionHtml(r, t, data, PILLAR_DEF, periodLbl, charts?.bar, m),
    ytdTable,
    reserveHtml,
    ctaHtml,
    r.renderFooter({ extraNote: footerNote, includeQuote: true }),
  ];

  return r.renderEmailWrapper({
    title: _big4Subject(data, m),
    preheader: preheader || m.t('preheader', BIG4_PREHEADER),
    blocks: body,
    lang: context?.locale || 'pt-BR',
  });
}

function _comparisonTextLines(data, PILLAR_DEF, curr, prev, currShort, prevShort, periodLbl, m) {
  const lines = _annualEvolutionLines(data, PILLAR_DEF, periodLbl, m);
  if (!_isEvaluablePeriod(curr) || !_isEvaluablePeriod(prev)) {
    lines.push(m.t('comparison.none', 'Sem dois períodos comparáveis.'));
    return lines;
  }
  for (const pillar of PILLAR_DEF) {
    const current = curr[pillar.key];
    const previous = prev[pillar.key];
    if (!current || !previous) continue;
    // Delta entre dois pilares não medidos saía como "null% vs null% (+0pp)" —
    // uma comparação inventada sobre ausência de dado dos dois lados.
    if (isPillarUnavailable(current) || isPillarUnavailable(previous)) continue;
    const delta = current.pct - previous.pct;
    const deltaText = fmtPp(delta);
    lines.push(m.t('comparison.line', '{{label}}: {{current}} em {{currPeriod}} vs {{previous}} em {{prevPeriod}} ({{delta}}).', {
      label: pillar.label, current: fmtPct(current.pct), currPeriod: currShort,
      previous: fmtPct(previous.pct), prevPeriod: prevShort, delta: deltaText,
    }));
  }
  return lines;
}

function _goalsTextLines(PILLAR_DEF, curr, m) {
  if (!curr) return [m.t('goals.noPeriod', 'Sem período disponível para comparar com os tetos e alvos.')];
  if (!_isEvaluablePeriod(curr)) return [curr.incomeReference
    ? m.t('goals.noReference', 'Sem receita-base positiva para avaliar os tetos e alvos dos pilares.')
    : m.t('goals.noIncome', 'Sem receita no período para avaliar os tetos e alvos dos pilares.')];
  return PILLAR_DEF
    .filter(pillar => curr[pillar.key])
    .map(pillar => {
      const item = curr[pillar.key];
      if (isPillarUnavailable(item)) return m.t('goals.unavailable', '{{label}}: {{detail}}.', { label: pillar.label, detail: item.detail || m.t('goals.unavailableShort', 'indisponível') });
      if (isNoCommitmentPillar(item, _pillarMode(pillar))) return m.t('goals.noCommitment', '{{label}}: {{pct}} — sem aporte agendado.', { label: pillar.label, pct: fmtPct(item.pct) });
      return m.t('goals.line', '{{label}}: {{pct}} ({{target}} {{dir}}{{value}}%) — {{status}}.', {
        label: pillar.label, pct: fmtPct(item.pct), target: _targetLabel(pillar, m),
        dir: pillar.dir, value: item.target, status: _goalStatus(pillar, item, m),
      });
    });
}

function _reserveTextLines(reserveHealth, m) {
  if (!reserveHealth) return [m.t('reserve.empty', 'Sem dados de reserva para este período.')];
  return [
    m.t('reserve.text', 'Reserva de emergência: {{coverage}} ({{pct}}% da meta).', {
      coverage: m.fmtReserveCoverage(reserveHealth.currentMonths, reserveHealth.targetMonths), pct: reserveHealth.pct,
    }),
    reserveHealth.complete
      ? m.t('reserve.textReady', 'Reserva pronta.')
      : reserveHealth.coveredByBalance
        ? m.t('reserve.textCoveredByBalance', 'O saldo cobre o alvo; {{liquidity}}.', {
          liquidity: reserveLiquidityText(reserveHealth) || m.t('reserve.unconfirmedLiquidity', 'liquidez não confirmada'),
        })
        : m.t('reserve.textBuilding', 'Reserva em construção — falta {{amount}} ({{months}}).', {
          amount: m.fmt(reserveHealth.gapAmount), months: m.f.fmtMonths(reserveHealth.gapMonths),
        }),
  ];
}

function buildBig4ReportDocument(data, charts, theme, { publicUrl = '', context = null } = {}) {
  const m = _big4Helpers(context);
  const subject = _big4Subject(data, m);
  const PILLAR_DEF = _pillarDefinitions(data.hasGuiltFree, m);
  const { curr, prev, currShort, prevShort } = _periodContext(data, m);
  const periodLbl = _historyPeriodLabel(monthsWithData(data.history), m);
  const currEvaluable = _isEvaluablePeriod(curr);
  const currOk = PILLAR_DEF.filter(pillar => curr?.[pillar.key]?.ok).length;
  // Denominador conta só o que dá para medir — `_aggregateBig4` já faz isso
  // (maxOk = 2 pilares × 10 períodos), e a linha de Resultado dizia "0/3",
  // contando o pilar indisponível como reprovado. Duas linhas do mesmo e-mail
  // discordavam sobre se Fixos conta.
  const currMeasurable = PILLAR_DEF.filter(pillar => curr?.[pillar.key] && !isPillarUnavailable(curr[pillar.key])).length;
  const mainDeviationText = _mainDeviationText(_mainDeviation(PILLAR_DEF, curr, m), m);
  const links = publicUrl
    ? [{ label: m.t('links.plan', 'Abrir Plano Consciente'), url: `${publicUrl}/plano` }]
    : [];
  const sections = [
    { heading: m.t('text.result', 'Resultado'), lines: [
      ...(curr?.partial ? [big4ReferenceNote(curr, context)] : []),
      m.t('text.onTrackPillars', 'Pilares em dia: {{value}}.', { value: currEvaluable ? `${currOk}/${currMeasurable}` : '—' }),
      m.t('text.adherence', '{{line}}.', { line: _adherenceLine(data, m) }),
      ...(mainDeviationText ? [mainDeviationText] : []),
    ] },
    { heading: m.t('comparison.label', 'Comparação'), lines: _comparisonTextLines(data, PILLAR_DEF, curr, prev, currShort, prevShort, periodLbl, m) },
    { heading: m.t('sections.goals', 'Tetos e alvos'), lines: _goalsTextLines(PILLAR_DEF, curr, m) },
    { heading: m.t('reserve.title', 'Reserva'), lines: _reserveTextLines(data.reserveHealth, m) },
  ];
  if (links.length === 0) sections.push({ heading: m.t('text.links', 'Links'), lines: [m.t('text.noLinks', 'Nenhum link configurado.')] });
  const preheader = m.t('preheader', BIG4_PREHEADER);
  const text = renderTextDocument({
    title: subject,
    preheader,
    sections,
    links,
  });
  return createEmailDocument({
    subject,
    preheader,
    html: buildBig4ReportHtml(data, charts, theme, { publicUrl, preheader, context }),
    text,
  });
}

async function sendBig4Report(emailConfig, data, context = null) {
  const resolved = resolveEmailContext(context);
  const theme   = getTheme();
  const m = _big4Helpers(resolved);

  log(`\n📧 ${m.t('log.generating', 'Gerando gráficos para relatório Plano Consciente...')}`);
  let charts = null;
  try {
    charts = await generateBig4ChartImages(data, theme, resolved);
    log('  ' + m.t('log.chartsOk', '✅ Gráficos Plano Consciente gerados.'));
  } catch (e) {
    log('  ' + m.t('log.chartsFailed', '⚠️  Gráficos falharam ({{error}}) — enviando sem imagens.', { error: e.message }));
  }

  const document = buildBig4ReportDocument(data, charts, theme, { publicUrl: emailConfig.publicUrl, context: resolved });
  await send(emailConfig, document);
}

module.exports = { buildBig4ReportHtml, buildBig4ReportDocument, sendBig4Report };
