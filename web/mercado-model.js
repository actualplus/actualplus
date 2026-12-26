// @ts-check
'use strict';

/* UMD — regras puras dos indicadores (Node e browser). Sem DOM. Fonte única de
   como um indicador se APRESENTA: a página Mercado e o Resumo diário por e-mail
   leem daqui, para os dois não imprimirem o mesmo número de jeitos diferentes. */
(function (root, factory) {
  const context = typeof module === 'object' && module.exports
    ? require('../lib/i18n.js').createLocaleContext('pt-BR')
    : /** @type {any} */ (root).Locale;
  const baseFmt = typeof module === 'object' && module.exports
    ? require('../lib/format-shared.js') : /** @type {any} */ (root).Fmt;
  const api = factory(baseFmt, context);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (root).MercadoModel = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function factory(baseFmt, context) {
  const Fmt = context.fmt || baseFmt;
  const t = (key, params = {}) => context.t('mercado:' + key, params);

  /** Nome e unidade são apresentação do sistema; o valor e a data continuam fatos.
   * `inverso` existe só nas moedas cotadas por mil unidades (a leitura ao contrário). */
  const SERIES_META = {
    dolar: { label: 'series.dolar.label' },
    euro: { label: 'series.euro.label' },
    guarani: { label: 'series.guarani.label', unit: 'series.guarani.unit', inverso: 'series.guarani.inverso' },
    pesoArgentino: { label: 'series.pesoArgentino.label', unit: 'series.pesoArgentino.unit', inverso: 'series.pesoArgentino.inverso' },
    selic: { label: 'series.selic.label', unit: 'series.selic.unit' },
    cdi: { label: 'series.cdi.label', unit: 'series.cdi.unit' },
    juros: { label: 'series.juros.label', unit: 'series.juros.unit' },
    rotativo: { label: 'series.rotativo.label', unit: 'series.rotativo.unit' },
    poupanca: { label: 'series.poupanca.label', unit: 'series.poupanca.unit' },
    ipca: { label: 'series.ipca.label', unit: 'series.ipca.unit' },
    ipca12: { label: 'series.ipca12.label', unit: 'series.ipca12.unit' },
    inpc: { label: 'series.inpc.label', unit: 'series.inpc.unit' },
    inpc12: { label: 'series.inpc12.label', unit: 'series.inpc12.unit' },
    tr: { label: 'series.tr.label', unit: 'series.tr.unit' },
    btc: { label: 'series.btc.label' },
    eth: { label: 'series.eth.label' },
    xmr: { label: 'series.xmr.label' },
    xrp: { label: 'series.xrp.label' },
  };

  const GROUPS = [
    { key: 'credito', label: t('groups.credito'), keys: ['selic', 'cdi', 'juros', 'rotativo', 'poupanca'] },
    { key: 'inflacao', label: t('groups.inflacao'), keys: ['ipca', 'ipca12', 'inpc', 'inpc12', 'tr'] },
    { key: 'cambio', label: t('groups.cambio'), keys: ['dolar', 'euro', 'guarani', 'pesoArgentino'] },
    // Única seção sem fonte oficial: a nota diz que o preço é o da última
    // sincronização, não o do instante em que a página abre, e `source` é o
    // crédito com link que o plano gratuito da CoinGecko exige perto do dado.
    { key: 'cripto', label: t('groups.cripto'), keys: ['btc', 'eth', 'xmr', 'xrp'],
      note: t('groups.criptoNote'),
      source: { label: 'CoinGecko', url: 'https://www.coingecko.com/' } },
  ];
  const SERIES_ORDER = GROUPS.flatMap(group => group.keys);

  // Série de leitura mensal por CHAVE: só é usada como fallback quando a
  // cadência não vem no catálogo (payload antigo, testes de localização). Em
  // produção a cadência do catálogo decide — a TR é diária, e uma lista própria
  // daqui já divergiu dele uma vez.
  const MONTHLY_KEYS = new Set(['juros', 'rotativo', 'poupanca', 'ipca', 'ipca12', 'inpc', 'inpc12']);

  /**
   * Leitura contra a qual a variação se mede: a de ONTEM. Nas séries com
   * `since` (Selic, CDI) o `prevValue` é a última leitura DIFERENTE, que o
   * alerta precisa; se a troca é anterior à leitura atual, ontem a série
   * repetiu o mesmo valor — e "▼0,25 p.p." semanas depois do Copom anunciava
   * uma queda que não aconteceu naquele dia.
   * @param {{value:number|null, prevValue:number|null, refDate?:string|null, since?:string|null}} s
   * @returns {number|null}
   */
  function _previous(s) {
    if (s.since && s.refDate && s.since < s.refDate) return s.value;
    return s.prevValue;
  }

  /**
   * Variação percentual do valor contra o anterior. Arredonda a 2 casas: a
   * diferença de ponto flutuante (5,16 − 5,0) vira 3,1999…% e o card imprime
   * "3,2%" — deixar o cru faria `deepEqual` e a tela discordarem do rótulo.
   * @param {{value:number|null, prevValue:number|null, refDate?:string|null, since?:string|null}} s
   */
  function deltaOf(s) {
    const prev = _previous(s);
    if (s.value == null || prev == null || prev === 0) return { pct: null, dir: 'flat' };
    const pct = Math.round(((s.value - prev) / prev) * 10000) / 100;
    return { pct, dir: pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat' };
  }

  /**
   * Pontos que a sparkline desenha: valor finito e data. `sparkMarks` e
   * `sparkPeriod` leem daqui — a linha, os pontos e a janela anunciada nunca
   * discordam sobre quais leituras existem.
   * @param {Array<{refDate?:string, value:number}>|undefined} history
   * @returns {Array<{refDate:string, value:number}>}
   */
  function _drawn(history) {
    return /** @type {Array<{refDate:string, value:number}>} */ ((history || [])
      .filter(p => Number.isFinite(p.value) && typeof p.refDate === 'string'));
  }

  /** @param {number} v */
  function _coord(v) { return Math.round(v * 10) / 10; }

  /**
   * Data de um ponto do histórico, num formato só para todas as séries:
   * dia/mês/ano completo, como no resto da data completa do app.
   * @param {string} refDate @returns {string}
   */
  function _pointDate(refDate) {
    return Fmt.fmtDateFull(refDate);
  }

  /** @param {Array<{refDate:string, value:number}>} points @param {any} meta */
  function _pointRows(points, meta) {
    return points.map(p => ({
      refDate: p.refDate,
      date: _pointDate(p.refDate),
      value: _valueWithUnit(p.value, meta),
    }));
  }

  /**
   * Linhas da tabela de pontos de um cartão — as MESMAS leituras que a
   * sparkline desenha, com a data e o valor formatados como no tooltip.
   * A tabela é a alternativa acessível ao gráfico (que é aria-hidden).
   * @param {string|null|undefined} key
   * @param {Array<{refDate?:string, value:number}>|undefined} history
   * @param {any} [rawMeta]
   * @returns {Array<{refDate:string, date:string, value:string}>}
   */
  function pointRows(key, history, rawMeta = {}) {
    const meta = key ? _seriesMeta(key, rawMeta) : (rawMeta || {});
    return _pointRows(_drawn(history), meta);
  }

  /**
   * Geometria e texto da sparkline num viewBox `w`×`h`. `line` alimenta a
   * `<polyline>`; cada marca é um ponto com a sua faixa de toque — do meio do
   * caminho até a vizinha anterior ao meio do caminho até a seguinte — em
   * PERCENTUAL do gráfico (`left`/`width` da faixa; `dotX`/`dotY` do ponto
   * dentro dela). O SVG estica sem manter proporção, então o ponto é HTML por
   * cima dele: círculo dentro do SVG sairia elipse. `text` é o tooltip:
   * competência nas séries mensais, dia nas diárias (o último ponto delas é a
   * leitura mais recente, não um fim de mês).
   * Aceita `(history, meta, w, h)` — a assinatura da página Mercado — ou
   * `(key, history, meta, w, h)`, que localiza rótulo e unidade pela chave.
   * @param {string|Array<{refDate?:string, value:number}>|undefined} keyOrHistory
   * @param {any} historyOrMeta
   * @param {any} [metaOrW]
   * @param {number} [wOrH]
   * @param {number} [h]
   * @returns {{line:string, marks:Array<{left:number, width:number, dotX:number, dotY:number, text:string}>}|null}
   */
  function sparkMarks(keyOrHistory, historyOrMeta, metaOrW, wOrH, h) {
    let key = null;
    let history = keyOrHistory;
    let meta = historyOrMeta;
    let w = metaOrW;
    let height = wOrH;
    if (typeof keyOrHistory === 'string') {
      key = keyOrHistory;
      history = historyOrMeta;
      meta = metaOrW;
      w = wOrH;
      height = h;
    }
    meta = meta || {};
    w = w || 100;
    height = height || 20;
    const points = _drawn(/** @type {any} */ (history));
    if (points.length < 2) return null;
    const displayMeta = key ? _seriesMeta(key, meta) : meta;
    const values = points.map(p => p.value);
    const min = Math.min(...values), max = Math.max(...values);
    const span = max - min || 1;
    const xy = points.map((p, i) => ({
      x: _coord((i / (points.length - 1)) * w),
      y: _coord(height - ((p.value - min) / span) * height),
    }));
    const rows = _pointRows(points, displayMeta);
    const marks = points.map((p, i) => {
      const from = i === 0 ? 0 : (xy[i - 1].x + xy[i].x) / 2;
      const to = i === points.length - 1 ? w : (xy[i].x + xy[i + 1].x) / 2;
      return {
        left: _coord((from / w) * 100),
        width: _coord(((to - from) / w) * 100),
        dotX: _coord(((xy[i].x - from) / (to - from)) * 100),
        dotY: _coord((xy[i].y / height) * 100),
        text: `${rows[i].date} · ${rows[i].value}`,
      };
    });
    return { line: xy.map(c => `${c.x},${c.y}`).join(' '), marks };
  }

  /**
   * Janela que a sparkline desenha, lida dos MESMOS pontos que `sparkMarks`
   * usa. Sem dois pontos não há linha, e sem linha não há período a anunciar:
   * `null`, nunca uma janela inventada.
   * @param {Array<{refDate?:string, value:number}>} history
   * @returns {{from:string, to:string, months:number, fromLabel:string, toLabel:string, text:string}|null}
   */
  function sparkPeriod(history) {
    const points = _drawn(history);
    if (points.length < 2) return null;
    const from = points[0].refDate.slice(0, 7);
    const to = points.at(-1).refDate.slice(0, 7);
    const months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12
      + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;
    return {
      from, to, months,
      fromLabel: Fmt.monthLabel(from, 'short'),
      toLabel: Fmt.monthLabel(to, 'short'),
      text: t('spark.period', { count: months, from: Fmt.monthLabel(from, 'long'), to: Fmt.monthLabel(to, 'long') }),
    };
  }

  /**
   * @param {{series: Record<string, any>}} payload
   * @returns {Array<{key:string, serie:any, unavailable:boolean}>}
   */
  function cardList(payload) {
    const series = payload?.series ?? {};
    return SERIES_ORDER.map(key => {
      const serie = series[key] ?? { value: null, available: false, history: [] };
      return { key, serie, unavailable: serie.available === false || serie.value == null };
    });
  }

  /**
   * Série mensal? A cadência do catálogo decide quando existe; sem ela (payload
   * antigo, teste de localização), a chave da série.
   * @param {string|null} key @param {{cadencia?:string}} meta @returns {boolean}
   */
  function _isMonthly(key, meta) {
    if (meta && meta.cadencia) return meta.cadencia === 'mensal';
    return !!key && MONTHLY_KEYS.has(key);
  }

  /**
   * A leitura contra a qual a variação de HOJE se mede, ou `null` quando hoje
   * não há variação a dizer. Série mensal só varia no dia em que o app leu a
   * competência nova (`firstSeen`); sem `firstSeen` — payload antigo ou teste
   * de localização, que não trazem a cadência do catálogo — mantém a variação
   * da competência. Em dia não útil a série diária repete a leitura do último
   * pregão. Mercado que não fecha (criptomoeda) varia todo dia: a comparação é
   * com 24 horas atrás.
   * @param {any} serie
   * @param {{monthly:boolean, strictMonthly:boolean, continuous:boolean, businessDay:boolean, today:string}} when
   * @returns {any|null}
   */
  function _comparable(serie, { monthly, strictMonthly, continuous, businessDay, today }) {
    if (continuous) return serie;
    if (monthly) {
      if (!strictMonthly) return serie;
      return serie.firstSeen && serie.firstSeen === today ? serie : null;
    }
    return businessDay ? serie : { ...serie, prevValue: serie.value };
  }

  /**
   * Diferença em pontos percentuais contra a leitura anterior. Taxa não tem
   * percentual relativo quando a leitura anterior é 0 — e a divisão por zero
   * apagava justamente a variação de 0,00% → 0,25%.
   * @param {{value:number|null, prevValue:number|null, refDate?:string|null, since?:string|null}} s
   * @returns {number|null}
   */
  function _points(s) {
    const prev = _previous(s);
    if (s.value == null || prev == null) return null;
    return Math.round((s.value - prev) * 100) / 100;
  }

  /**
   * Variação contra a leitura anterior. Cotação (em reais ou ao contrário)
   * varia em % relativo; TAXA varia em pontos percentuais — 14% → 13,75% é
   * "▼0,25 p.p.", e o "▼1,8%" relativo não é como ninguém lê juros ou
   * inflação. A seta carrega o sinal ("▼-3,5%" dizia a queda duas vezes).
   * @param {any} serie @param {{pct:number|null, dir:string}} delta @param {boolean} quote
   */
  function _deltaText(serie, delta, quote) {
    if (quote) {
      if (delta.pct == null) return '';
      const arrow = delta.dir === 'up' ? '▲' : delta.dir === 'down' ? '▼' : '';
      return delta.dir === 'flat' ? t('delta.stable') : `${arrow}${Fmt.fmtPercent(Math.abs(delta.pct) / 100, 1)}`;
    }
    const points = _points(serie);
    if (points == null) return '';
    return points === 0 ? t('delta.stable') : `${points > 0 ? '▲' : '▼'}${Fmt.fmtPoints(Math.abs(points))}`;
  }

  /**
   * De quando é a leitura. Série mensal: a competência. Taxa que só muda na
   * decisão (Selic, CDI): desde quando vale — a última data da série é só o
   * dia em que o BCB a repetiu. Criptomoeda: dia e hora da cotação, porque o
   * preço é o da última sincronização. As outras: o dia da leitura.
   * @param {any} serie @param {boolean} monthly @param {string} key
   */
  function _ref(serie, monthly, key) {
    const { refDate, since = null } = serie;
    if (!refDate) return null;
    const readAt = serie.readAt ? Fmt.fmtDateTime(serie.readAt) : '';
    if (readAt) return { monthly, long: t('ref.reading', { when: readAt }), short: readAt };
    if (monthly) {
      const month = Fmt.monthLabel(refDate.slice(0, 7), 'short');
      return { monthly, long: t('ref.competence', { month }), short: month };
    }
    if (since && key === 'selic') return { monthly, long: t('ref.since', { date: Fmt.fmtDayMonth(since) }), short: t('ref.shortSince', { date: Fmt.fmtDayMonth(since) }) };
    return { monthly, long: t('ref.reference', { date: Fmt.fmtDayMonth(refDate) }), short: Fmt.fmtDayMonth(refDate) };
  }

  /**
   * O número na unidade de exibição. As séries chegam em unidade natural —
   * reais por UMA unidade da moeda e PONTOS percentuais (13,75 = 13,75%) —;
   * `fmtBRL` espera centavos, `formatBRL` reais e `fmtPercent` razão, daí as
   * conversões, aqui e só aqui. `lote` cota a moeda que vale frações de centavo
   * por mil unidades; `plain` é a leitura invertida, um número de unidades por
   * real.
   * @param {number} value @param {{money?:boolean, lote?:number, plain?:boolean}} meta
   */
  function _value(value, meta) {
    // A partir de mil reais os centavos saem: "R$ 416.944,00" não cabe no
    // cartão do telefone e o centavo não informa nada nessa grandeza.
    if (meta.money) {
      const reais = value * (meta.lote || 1);
      return reais >= 1000 ? Fmt.formatBRL(reais, { decimals: 0 }) : Fmt.fmtBRL(reais * 100);
    }
    if (meta.plain) return Fmt.fmtDecimal(value, value >= 1000 ? 0 : 2);
    // Taxa sai sempre com duas casas ("15,00%", "14,75%"): casas fixas numa
    // coluna permitem comparar na vertical e não misturam "15%" com "14,75%".
    return Fmt.fmtDecimal(value, 2) + '%';
  }

  /**
   * A mesma cotação lida ao contrário: unidades da moeda por R$ 1, em vez de
   * reais por mil unidades. Valor, leitura anterior e histórico viram o
   * inverso juntos — a seta e o gráfico passam a dizer se o real compra mais
   * ou menos da moeda, e não podem ficar com o sentido da leitura em reais.
   * @param {any} serie @param {any} meta
   * @returns {{serie:any, meta:any}}
   */
  function inverse(serie, meta) {
    /** @param {unknown} v */
    const flip = v => (typeof v === 'number' && v > 0 ? 1 / v : null);
    return {
      serie: {
        ...serie, value: flip(serie.value), prevValue: flip(serie.prevValue),
        history: (serie.history || []).map((/** @type {any} */ p) => ({ ...p, value: flip(p.value) ?? NaN })),
      },
      meta: { ...meta, money: false, plain: true, unit: meta.inverso },
    };
  }

  /** @param {number} value @param {any} meta */
  function _valueWithUnit(value, meta) {
    return meta.unit ? `${_value(value, meta)} ${meta.unit}` : _value(value, meta);
  }

  /** Localiza rótulo, unidade e (quando houver) a leitura invertida. O resto
   * (`money`, `lote`, `fonte`, `cadencia`) é dado e passa adiante como veio.
   * @param {string} key @param {{label?:string, unit?:string, money?:boolean, fonte?:string, cadencia?:string, lote?:number, inverso?:string, plain?:boolean}} meta */
  function _seriesMeta(key, meta) {
    const entry = SERIES_META[key];
    if (!entry) return { ...meta, label: meta.label || key, unit: meta.unit || '', fonte: meta.fonte || '' };
    return {
      ...meta,
      label: t(entry.label),
      // A leitura invertida já trocou a unidade pela inversa (guaranis por
      // real): não repor a unidade da leitura em reais por cima dela.
      unit: meta.plain
        ? (entry.inverso ? t(entry.inverso) : (meta.unit || ''))
        : (entry.unit ? t(entry.unit) : (meta.unit || '')),
      inverso: entry.inverso ? t(entry.inverso) : meta.inverso,
      fonte: meta.fonte || '',
    };
  }

  /**
   * Como um indicador aparece em qualquer superfície (página Mercado e Resumo
   * diário). A variação é a de HOJE: em dia não útil a série diária não varia
   * (a leitura de referência é a do último pregão), e a mensal só varia no dia
   * em que a competência nova foi lida — fora dele, fica "estável" como a diária.
   * Criptomoeda varia sempre, contra 24 horas atrás.
   * @param {string} key
   * @param {any} serie  `{value, prevValue, refDate, firstSeen, available}`
   * @param {{label?:string, short?:string, unit?:string, money?:boolean, fonte?:string, cadencia?:string, lote?:number, inverso?:string, plain?:boolean}} [rawMeta]
   * @param {{businessDay?:boolean, today?:string}} [opts]
   */
  function presentIndicator(key, serie, rawMeta = {}, { businessDay = true, today = Fmt.todayISO() } = {}) {
    const meta = _seriesMeta(key, rawMeta);
    const unavailable = !serie || serie.available === false || serie.value == null;
    const value = unavailable ? '—' : _value(serie.value, meta);
    const unit = unavailable ? '' : (meta.unit || '');
    const monthly = _isMonthly(key, meta);
    const continuous = meta.cadencia === 'continua';
    const strictMonthly = !!meta.cadencia;
    const shown = unavailable ? null : _comparable(serie, { monthly, strictMonthly, continuous, businessDay, today });
    const delta = shown ? deltaOf(shown) : { pct: null, dir: 'flat' };
    const quote = !!(meta.money || meta.plain);
    // Taxa varia em pontos percentuais: com a leitura anterior em 0 o
    // percentual relativo é null, mas a direção da variação continua existindo.
    if (shown && !quote) {
      const points = _points(shown);
      if (points != null) delta.dir = points > 0 ? 'up' : points < 0 ? 'down' : 'flat';
    }
    // Mensal fora do dia da leitura não tem variação, mas "—" lia como dado
    // ausente: o valor está ali, só não houve divulgação nova hoje.
    const noRelease = !unavailable && monthly && strictMonthly && !shown;
    const change = shown ? _deltaText(shown, delta, quote) : (noRelease ? t('delta.stable') : '');
    // A janela da variação vai ao lado do número: "▲0,05 p.p." sozinho não diz
    // se foi no dia, no mês ou em 24 horas. Criptomoeda já carrega "em 24h" no
    // próprio texto; as demais recebem o período aqui.
    const period = !change || noRelease || continuous ? ''
      : monthly ? t('delta.month') : t('delta.day');
    // Selic: a data da próxima decisão vem do próprio SGS 432 — é até ela que a
    // leitura vale, e é a data que interessa a quem acompanha a taxa.
    const next = !unavailable && serie?.nextEvent ? t('next.copom', { date: Fmt.fmtDayMonth(serie.nextEvent) }) : '';
    return {
      key,
      label: meta.label || key,
      value,
      unit,
      valueWithUnit: unit ? `${value} ${unit}` : value,
      money: !!meta.money,
      // Criptomoeda compara com 24 horas atrás, não com o pregão anterior: a base vai dita.
      delta: { ...delta, text: change && continuous ? `${change} ${t('delta.24h')}` : change },
      deltaPeriod: period,
      ref: unavailable ? null : _ref(serie, monthly, key),
      next,
      fonte: meta.fonte || '',
      unavailable,
    };
  }

  return {
    GROUPS, SERIES_ORDER, MONTHLY_KEYS, deltaOf, sparkMarks, sparkPeriod, pointRows, cardList, presentIndicator, inverse,
    createForLocale: localeContext => factory(localeContext.fmt || baseFmt.createForLocale(localeContext), localeContext),
  };
}));
