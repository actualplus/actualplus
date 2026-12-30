// @ts-check
'use strict';

/* UMD — a visão do ano da Projeção em texto. Sem DOM. Os números chegam prontos de
   /api/forecast/ano (centavos; `null` é indisponível); aqui mora só a apresentação. */
/** @typedef {ReturnType<typeof import('../lib/i18n.js').createLocaleContext>} AnoLocale */
(function (root, factory) {
  const page = /** @type {{Locale: AnoLocale, ForecastAnoModel?: unknown}} */ (
    /** @type {unknown} */ (root));
  const context = typeof module === 'object' && module.exports
    ? require('../lib/i18n.js').createLocaleContext('pt-BR')
    : page.Locale;
  const api = factory(context);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else page.ForecastAnoModel = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function factory(
  /** @type {AnoLocale} */ context) {
  /** @typedef {import('./data-contract').DataSuccess<'/api/forecast/ano'>} AnoData */
  /** @param {string} key @param {Record<string, unknown>} [params] */
  const t = (key, params = {}) => context.t('forecast:year.' + key, params);
  const f = context.fmt;
  const DASH = '—';
  const TOP = 6;

  /** @param {number} ym @param {'name'|'abbr'|'short'} style */
  const month = (ym, style) => f.monthLabel(
    Math.floor(ym / 100) + '-' + String(ym % 100).padStart(2, '0'), style, { lower: true });
  /** @param {number|null|undefined} cents */
  const money = cents => (cents == null ? DASH : f.fmtSigned(cents));
  /** Sem centavos, para a tabela caber no telefone. @param {number|null} cents */
  const whole = cents => (cents == null ? DASH
    : (cents <= -50 ? '−' : '') + 'R$\u00a0' + f.fmtReaisInteiros(cents));
  /** @param {string|null|undefined} code */
  const reason = code => (code ? t('reason.' + code) : '');

  /** @param {AnoData} data */
  function situation(data) {
    const closed = data.meses.filter(m => m.estado === 'realizado').length;
    const current = data.meses.find(m => m.estado === 'em_curso');
    const rest = data.meses.filter(m => m.estado === 'projetado').length;
    if (!closed && !current) return t('situation.projected');
    return [
      closed ? t('situation.closed', { count: closed }) : '',
      current ? t('situation.current', { month: month(current.ym, 'name') }) : '',
      rest ? t('situation.rest', { count: rest }) : '',
    ].filter(Boolean).join(' · ');
  }

  /** A frase só afirma o que o resultado e a diferença do servidor mostram.
   * @param {AnoData} data */
  function phrase(data) {
    const value = data.totais.projetado.resultado;
    if (value == null) {
      return t('phrase.unavailable', { reason: reason(data.totais.motivos.projetado) });
    }
    const sign = value > 0 ? 'positive' : value < 0 ? 'negative' : 'even';
    const diff = data.totais.diferenca.resultado;
    if (diff == null) return t('phrase.' + sign);
    return t('phrase.' + sign + (diff < 0 ? 'Below' : diff > 0 ? 'Above' : 'Same'));
  }

  /** @param {number|null} budget @param {string|null} why */
  const budgetText = (budget, why) => (budget == null
    ? t('card.budgetUnavailable', { reason: reason(why) })
    : t('card.budget', { amount: money(budget) }));

  /** @param {AnoData} data */
  function head(data) {
    const { projetado, orcado, motivos } = data.totais;
    return {
      label: t('head.label', { year: data.ano }),
      value: money(projetado.resultado),
      negative: (projetado.resultado ?? 0) < 0,
      budget: budgetText(orcado.resultado, motivos.orcado),
      phrase: phrase(data),
      tip: t('head.tip'),
    };
  }

  /** Receita acima do orçado é boa notícia; despesa acima, não.
   * @param {AnoData} data @param {'receita'|'despesa'} key */
  function flowCard(data, key) {
    const { projetado, orcado, diferenca, motivos } = data.totais;
    const diff = diferenca[key];
    const good = key === 'receita' ? (diff ?? 0) > 0 : (diff ?? 0) < 0;
    const tip = key === 'receita'
      ? [t('card.incomeTip'), data.temHolerite ? t('card.holeriteTip') : '']
        .filter(Boolean).join(' ')
      : '';
    return {
      key, label: t('card.' + (key === 'receita' ? 'income' : 'expense')), tip,
      value: money(projetado[key]),
      budget: budgetText(orcado[key], motivos.orcado),
      diff: diff == null ? '' : diff === 0 ? t('card.same')
        : t(diff > 0 ? 'card.above' : 'card.below', { amount: money(Math.abs(diff)) }),
      diffTone: !diff ? '' : good ? 'val-pos' : 'val-neg',
      extra: projetado[key] == null
        ? t('card.projectedUnavailable', { reason: reason(motivos.projetado) }) : '',
    };
  }

  /** @param {AnoData} data */
  function cashCard(data) {
    const { fimDezembro, menorProjetado, motivos } = data.caixa;
    const why = motivos.projetado || motivos.menorProjetado;
    return {
      key: 'caixa', tip: t('card.cashTip'),
      label: t('card.cash', { month: month(data.ano * 100 + 12, 'short') }),
      value: money(fimDezembro.projetado),
      budget: budgetText(fimDezembro.orcado, motivos.orcado),
      diff: '', diffTone: '',
      extra: menorProjetado && menorProjetado.valor != null
        ? t('card.lowest', { month: month(menorProjetado.ym, 'abbr'),
          amount: money(menorProjetado.valor) })
        : t('card.projectedUnavailable', { reason: reason(why) }),
    };
  }

  /** As colunas; `phone` marca as que ficam em 390 px.
   * @param {AnoData} data */
  function columns(data) {
    const closed = data.meses.filter(m => m.estado === 'realizado');
    const last = closed[closed.length - 1];
    /** @param {string} key @param {keyof AnoData['categorias'][number]} field
     * @param {boolean} phone */
    const col = (key, field, phone, params = {}) => (
      { label: t('table.' + key, params), field, phone, tip: '' });
    if (!last) {
      return [col('budget', 'orcado', true), col('projected', 'projetado', true),
        col('over', 'diferenca', true), col('budgetMonth', 'disponivelPorMes', false),
        col('projectedMonth', 'projetadoPorMes', false)];
    }
    return [col('budget', 'orcado', false),
      col('spent', 'gastoFechado', false, { month: month(last.ym, 'abbr') }),
      col('projected', 'projetado', true), col('over', 'diferenca', true),
      { ...col('canMonth', 'disponivelPorMes', true), tip: t('table.canMonthTip') }];
  }

  /** @param {AnoData} data */
  function table(data) {
    const cols = columns(data);
    const over = data.categorias.filter(c => (c.diferenca ?? 0) > 0)
      .sort((a, b) => Number(b.diferenca) - Number(a.diferenca)).slice(0, TOP);
    const rows = over.map(c => ({
      name: c.categoria ?? t('table.uncategorized'),
      cells: cols.map(col => whole(/** @type {number|null} */ (c[col.field]))),
    }));
    return { columns: cols, rows, emptyText: rows.length ? '' : emptyText(data) };
  }

  /** @param {AnoData} data */
  function emptyText(data) {
    const { motivos } = data.totais;
    if (motivos.orcado) return t('table.noBudget', { reason: reason(motivos.orcado) });
    if (motivos.projetado) {
      return t('table.noProjection', { reason: reason(motivos.projetado) });
    }
    return t('table.none');
  }

  /** @param {AnoData} data */
  function chart(data) {
    const closed = data.meses.filter(m => m.estado === 'realizado').length;
    const projected = data.meses.map(m => m.projetado.resultadoAcumulado);
    const budget = data.meses.map(m => m.orcado.resultadoAcumulado);
    const hasBudget = budget.some(v => v != null);
    const legend = [
      closed ? 'closed' : '', 'projected', hasBudget ? 'budget' : '',
    ].filter(Boolean).map(kind => ({ kind, label: t('chart.' + kind) }));
    const labels = data.meses.map(m => f.monthLabel(
      data.ano + '-' + String(m.ym % 100).padStart(2, '0'), 'abbr'));
    const amount = (/** @type {number|null} */ v) => (
      v == null ? t('chart.unavailable') : money(v));
    const summary = labels.map((label, i) => t(hasBudget ? 'chart.point' : 'chart.pointProjected',
      { label, projected: amount(projected[i]), budget: amount(budget[i]) })).join('. ');
    return { title: t('chart.title'), aria: t('chart.aria'), empty: t('chart.empty'),
      labels, projected, budget, closed, legend, summary,
      drawable: hasBudget || projected.some(v => v != null) };
  }

  /** Tudo o que a visão do ano mostra. @param {AnoData} data */
  function build(data) {
    return {
      title: t('title', { year: data.ano }),
      situation: situation(data),
      head: head(data),
      cards: [flowCard(data, 'receita'), flowCard(data, 'despesa'), cashCard(data)],
      chart: chart(data),
      tableTitle: t('table.title'),
      categoryLabel: t('table.category'),
      ...table(data),
      closedLink: data.meses.some(m => m.estado === 'realizado') ? t('links.closed') : '',
      windowLink: t('links.window'),
      warning: data.incomplete ? t('incomplete') : '',
    };
  }

  return {
    build,
    createForLocale: (/** @type {AnoLocale} */ locale) =>
      factory(locale),
  };
}));
