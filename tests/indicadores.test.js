'use strict';
require('./_setup');

const test = require('node:test');
const assert = require('node:assert/strict');
const dates = require('../lib/dates.js');

test('_rolling12 compõe 12 variações mensais', () => {
  const { _rolling12 } = require('../actual/indicadores.js');
  const points = Array.from({ length: 13 }, (_, i) => ({ refDate: `2025-${String(i + 1).padStart(2, '0')}-01`, value: 0.5 }));
  const out = _rolling12(points);
  assert.equal(out.length, 2);                 // 13 pontos → 2 janelas de 12
  assert.equal(out[0].refDate, '2025-12-01');
  assert.ok(Math.abs(out[0].value - 6.1678) < 0.01, String(out[0].value)); // (1.005^12 - 1)*100
});

test('_monthEnd mantém o último ponto de cada mês', () => {
  const { _monthEnd } = require('../actual/indicadores.js');
  const out = _monthEnd([
    { refDate: '2026-08-01', value: 1 }, { refDate: '2026-08-31', value: 2 },
    { refDate: '2026-09-15', value: 3 },
  ]);
  assert.deepEqual(out, [{ refDate: '2026-08-31', value: 2 }, { refDate: '2026-09-15', value: 3 }]);
});

test('_collect usa prevValue do ponto bruto anterior', () => {
  const { _collect } = require('../actual/indicadores.js');
  const points = [
    { refDate: '2026-09-16', value: 5.15 }, { refDate: '2026-09-17', value: 5.15 }, { refDate: '2026-09-18', value: 5.16 },
  ];
  const out = _collect(points);
  assert.equal(out.value, 5.16);
  assert.equal(out.prevValue, 5.15);
  assert.equal(out.refDate, '2026-09-18');
  assert.ok(out.history.length === 1);         // um ponto por mês
});

const SERIE = (value, prevValue, extra = {}) => ({
  value, prevValue, refDate: '2026-09-18', prevRefDate: '2026-09-17', history: [], available: true, ...extra,
});
/** @param {Record<string, any>} series @returns {IndicadoresDocument} */
const doc = series => ({ schemaVersion: 1, updatedAt: 'x', lastAttemptAt: 'x', lastAttemptState: 'success', series });

const TODAY = '2026-09-18';
const SELIC = (since, extra = {}) => SERIE(13.75, 14, { since, ...extra });

// O executivo retroativo não pode mostrar a leitura de hoje: o documento é
// recortado no último dia do mês do relatório, e a variação vem do ponto
// anterior do histórico (fim do mês anterior).
const HISTORICO_DOLAR = [
  { refDate: '2026-04-30', value: 5.10 },
  { refDate: '2026-05-29', value: 5.20 },
  { refDate: '2026-06-30', value: 5.30 },
  { refDate: '2026-07-31', value: 5.40 },
  { refDate: '2026-10-27', value: 5.60 },
];

test('indicatorsAsOf: usa a leitura vigente no fechamento do mês do relatório', () => {
  const { indicatorsAsOf } = require('../actual/indicadores.js');
  const dolar = SERIE(5.6, 5.58, {
    refDate: '2026-10-27', prevRefDate: '2026-10-24', readAt: '2026-10-27T13:00:00Z',
    history: HISTORICO_DOLAR, alertRef: 5.6, alertFrom: 5.0, alertRefDate: '2026-10-27',
  });
  const out = indicatorsAsOf(doc({ dolar }), '2026-06-30');
  assert.equal(out.series.dolar.value, 5.30);
  assert.equal(out.series.dolar.refDate, '2026-06-30');
  assert.equal(out.series.dolar.prevValue, 5.20);
  assert.equal(out.series.dolar.prevRefDate, '2026-05-29');
  assert.equal(out.series.dolar.available, true);
  assert.equal(out.series.dolar.readAt, undefined, 'sem a hora da leitura posterior');
  assert.equal(out.series.dolar.history.at(-1).refDate, '2026-06-30', 'histórico também recortado');
  assert.equal(out.series.dolar.alertRefDate, undefined, 'alerta não vaza para o retroativo');
});

test('indicatorsAsOf: mês anterior ao histórico deixa a série indisponível e a seção some', () => {
  const { indicatorsAsOf } = require('../actual/indicadores.js');
  const { mercadoRows } = require('../email/indicadores.js');
  const dolar = SERIE(5.6, 5.58, { refDate: '2026-10-27', prevRefDate: '2026-10-24', history: HISTORICO_DOLAR });
  const out = indicatorsAsOf(doc({ dolar }), '2026-01-31');
  assert.equal(out.series.dolar.available, false);
  assert.equal(out.series.dolar.value, null);
  assert.deepEqual(out.series.dolar.history, []);
  assert.equal(mercadoRows({ mercado: out }, { scope: 'monthly' }).length, 0);
});

test('buildMacroAlerts: Selic alerta só enquanto a troca tem até 7 dias', () => {
  const { buildMacroAlerts } = require('../actual/indicadores.js');
  const ids = since => buildMacroAlerts(doc({ selic: SELIC(since) }), { today: TODAY }).map(a => a.id);
  assert.deepEqual(ids('2026-09-17'), ['selic:13.75']);
  assert.deepEqual(ids('2026-09-11'), ['selic:13.75']);   // 7 dias: ainda notícia
  // Troca antiga não é evento: a 1ª execução (ou um cache perdido) não anuncia
  // o Copom de meses atrás — e sem `since` não há como datar a troca.
  assert.deepEqual(ids('2026-09-10'), []);
  assert.deepEqual(ids(null), []);
});

// O alerta do dólar sai da referência gravada na busca (`alertFrom` → valor),
// não de dia contra dia; o do IPCA, só no dia em que a competência foi lida.
const DOLAR_ALERTA = (extra = {}) => SERIE(5.3, 5.0, { alertRef: 5.3, alertFrom: 5.0, alertRefDate: '2026-09-18', ...extra });

test('buildMacroAlerts: Selic mudou, dólar 5% acumulado e IPCA furou o teto', () => {
  const { buildMacroAlerts } = require('../actual/indicadores.js');
  const curr = doc({ selic: SELIC('2026-09-17'), dolar: DOLAR_ALERTA(), ipca12: SERIE(4.6, 4.4, { firstSeen: TODAY }) });
  const out = buildMacroAlerts(curr, { today: TODAY }).map(a => a.id);
  assert.equal(out.length, 3);
  assert.ok(out.some(id => id.startsWith('selic:')));
  assert.ok(out.some(id => id.startsWith('dolar:')));
  assert.ok(out.some(id => id.startsWith('ipca12:')));
});

test('buildMacroAlerts: IPCA acima do teto alerta no dia firstSeen, não no seguinte nem sem data', () => {
  const { buildMacroAlerts } = require('../actual/indicadores.js');
  const ids = (firstSeen, today) => buildMacroAlerts(doc({ ipca12: SERIE(4.6, 4.4, { firstSeen }) }), { today }).map(a => a.id);
  assert.deepEqual(ids('2026-09-18', '2026-09-18'), ['ipca12:4.6']);
  assert.deepEqual(ids('2026-09-18', '2026-09-19'), []);
  assert.deepEqual(ids(null, '2026-09-18'), []);
  assert.deepEqual(ids(undefined, '2026-09-18'), []);
});

test('buildMacroAlerts: IPCA antigo não volta junto de um alerta do dólar', () => {
  const { buildMacroAlerts } = require('../actual/indicadores.js');
  const curr = doc({ ipca12: SERIE(4.6, 4.4, { firstSeen: '2026-09-09' }), dolar: DOLAR_ALERTA() });
  assert.deepEqual((/** @type {any[]} */ (buildMacroAlerts(curr, { today: TODAY }))).map(a => a.kind), ['dolar']);
});

test('buildMacroAlerts: dólar sem alertFrom (sem referência ou sem cruzar 5%) não alerta', () => {
  const { buildMacroAlerts } = require('../actual/indicadores.js');
  const ids = extra => buildMacroAlerts(doc({ dolar: SERIE(5.3, 5.0, extra) }), { today: TODAY }).map(a => a.id);
  assert.deepEqual(ids({}), []);
  assert.deepEqual(ids({ alertRef: 5.3, alertRefDate: TODAY }), []);
  // Aviso de uma leitura anterior já acabou.
  assert.deepEqual(ids({ alertRef: 5.3, alertFrom: 5.0, alertRefDate: '2026-09-17' }), []);
});

test('buildMacroAlerts é estável tick a tick (não depende de dois snapshots)', () => {
  const { buildMacroAlerts } = require('../actual/indicadores.js');
  const curr = doc({ selic: SELIC('2026-09-17'), dolar: DOLAR_ALERTA() });
  const ids = () => buildMacroAlerts(curr, { today: TODAY }).map(a => a.id);
  assert.equal(ids().length, 2);
  assert.deepEqual(ids(), ids());
});

test('buildMacroAlerts: IPCA caindo para dentro da meta não alerta', () => {
  const { buildMacroAlerts } = require('../actual/indicadores.js');
  const curr = doc({ ipca12: SERIE(4.3, 4.6, { firstSeen: TODAY }) });
  assert.deepEqual(buildMacroAlerts(curr, { today: TODAY }), []);
});

test('_collect com distinct pega a última leitura diferente (Selic repete)', () => {
  const { _collect } = require('../actual/indicadores.js');
  const raw = [
    { refDate: '2026-01-01', value: 14 },
    { refDate: '2026-02-01', value: 13.75 },
    { refDate: '2026-02-02', value: 13.75 },
    { refDate: '2026-02-03', value: 13.75 },
  ];
  const distinct = _collect(raw, true);
  assert.equal(distinct.value, 13.75);
  assert.equal(distinct.prevValue, 14);
  // Sem `distinct`, a linha anterior é igual e a troca some — era o defeito.
  assert.equal(_collect(raw).prevValue, 13.75);
});

test('_fetchInpcPair busca SGS 188 uma vez e produz mensal + 12 meses', async () => {
  const client = require('../integrations/bcb/client.js');
  const original = client.fetchSgsSeries;
  let calls = 0;
  client.fetchSgsSeries = async code => {
    calls++;
    assert.equal(code, 188);
    return Array.from({ length: 13 }, (_, i) => ({
      refDate: `2025-${String(i + 1).padStart(2, '0')}-01`, value: 0.5,
    }));
  };
  try {
    const { _fetchInpcPair } = require('../actual/indicadores.js');
    const pair = await _fetchInpcPair();
    assert.equal(calls, 1);
    assert.equal(pair.inpc.value, 0.5);
    assert.ok(Math.abs(pair.inpc12.value - 6.1678) < 0.01);
  } finally {
    client.fetchSgsSeries = original;
  }
});

test('_fetchSeries: leitura fora da validade não passa por atual', async () => {
  const { _fetchSeries } = require('../actual/indicadores.js');
  const { SERIES } = require('../integrations/bcb/series.js');
  const agosto = [{ refDate: '2026-07-01', value: 0.44 }, { refDate: '2026-08-01', value: 0.24 }];
  await withClient({ sgs: () => agosto, ptax: () => { throw new Error('500'); } }, async () => {
    // Competência de agosto vale até 15/10 (IBGE), inclusive.
    const vigente = await _fetchSeries(SERIES.ipca, '2026-10-15');
    assert.equal(vigente.available, true);
    const vencida = await _fetchSeries(SERIES.ipca, '2026-10-16');
    assert.equal(vencida.available, false, 'sem busca nova, a leitura antiga não é leitura de hoje');
    assert.equal(vencida.value, 0.24, 'o valor continua guardado para quem quiser mostrar o dado vencido');
    assert.equal(vencida.refDate, '2026-08-01');
    assert.deepEqual(vencida.history, [
      { refDate: '2026-07-01', value: 0.44 },
      { refDate: '2026-08-01', value: 0.24 },
    ]);
  });
});

test('_fetchInpcPair: o par INPC segue a mesma validade da fonte', async () => {
  const { _fetchInpcPair } = require('../actual/indicadores.js');
  const meses = Array.from({ length: 13 }, (_, i) => ({
    refDate: `${2025 + Math.floor((7 + i) / 12)}-${String(((7 + i) % 12) + 1).padStart(2, '0')}-01`,
    value: 0.3,
  }));
  await withClient({ sgs: () => meses, ptax: () => { throw new Error('500'); } }, async () => {
    const vencido = await _fetchInpcPair('2026-10-16');
    assert.equal(vencido.inpc.available, false);
    assert.equal(vencido.inpc12.available, false);
    assert.equal(vencido.inpc.value, 0.3);
  });
});

test('buildMercadoData: recalcula available pelo dia do servidor sem perder a leitura', () => {
  const { buildMercadoData } = require('../actual/indicadores.js');
  const indicators = doc({
    tr: SERIE(0.16, 0.15, { staleAfter: '2026-10-08' }),
    cdi: SERIE(13.65, 13.9, { staleAfter: '2026-10-20' }),
  });
  const out = buildMercadoData(indicators, '2026-10-09');
  assert.equal(out.series.tr.available, false, 'a janela venceu entre duas sincronizações');
  assert.equal(out.series.tr.value, 0.16);
  assert.equal(out.series.tr.refDate, '2026-09-18');
  assert.deepEqual(out.series.tr.history, []);
  assert.equal(out.series.cdi.available, true, 'a outra série ainda está na validade');
  assert.equal(indicators.series.tr.available, true, 'o documento guardado não é mutado');
  assert.equal(buildMercadoData(indicators, '2026-10-08').series.tr.available, true, 'inclusive no último dia da janela');
});

test('indicatorsForContas: recalcula available com o dia do servidor', () => {
  const { indicadoresStore } = require('../actual/indicadores-store.js');
  const { indicatorsForContas } = require('../actual/indicadores.js');
  const before = indicadoresStore.read();
  const serie = (value, staleAfter) => ({
    value, prevValue: value, refDate: '2026-09-17', prevRefDate: '2026-08-17', history: [], available: true, staleAfter,
  });
  try {
    indicadoresStore.write({ ...before, series: { tr: serie(0.16, '2026-10-08'), cdi: serie(13.65, '2026-10-20') } });
    const out = indicatorsForContas('2026-10-09');
    assert.equal(out.series.tr.available, false);
    assert.equal(out.series.tr.value, 0.16, 'o valor preservado continua no recorte');
    assert.equal(out.series.cdi.available, true);
  } finally {
    indicadoresStore.write(before);
  }
});

test('fetchIndicators: falha total preserva updatedAt', async () => {
  const client = require('../integrations/bcb/client.js');
  const originalSgs = client.fetchSgsSeries;
  const originalPtax = client.fetchPtaxPeriod;
  const originalMoeda = client.fetchPtaxCurrencyPeriod;
  const coingecko = require('../integrations/coingecko/client.js');
  const originalPrices = coingecko.fetchPrices;
  coingecko.fetchPrices = async () => { throw new Error('offline'); };
  client.fetchSgsSeries = async () => { throw new Error('offline'); };
  client.fetchPtaxPeriod = async () => { throw new Error('offline'); };
  client.fetchPtaxCurrencyPeriod = async () => { throw new Error('offline'); };
  try {
    const { fetchIndicators } = require('../actual/indicadores.js');
    /** @type {any} */
    const prev = { schemaVersion: 1, updatedAt: '2026-09-01T00:00:00.000Z', lastAttemptAt: 'x', lastAttemptState: 'success', series: {} };
    const failed = await fetchIndicators(prev);
    assert.equal(failed.updatedAt, '2026-09-01T00:00:00.000Z');
    assert.equal(failed.lastAttemptState, 'unavailable');
    const firstEver = await fetchIndicators({ ...prev, updatedAt: null });
    assert.equal(firstEver.updatedAt, null);
  } finally {
    client.fetchSgsSeries = originalSgs;
    client.fetchPtaxPeriod = originalPtax;
    client.fetchPtaxCurrencyPeriod = originalMoeda;
    coingecko.fetchPrices = originalPrices;
  }
});

test('indicatorsForContas preserva valor indisponível com estado e referência', () => {
  const { indicadoresStore } = require('../actual/indicadores-store.js');
  const { indicatorsForContas } = require('../actual/indicadores.js');
  const before = indicadoresStore.read();
  const serie = (value, available) => ({ value, prevValue: value, refDate: '2026-09-17', prevRefDate: '2026-08-17', history: [], available });
  try {
    indicadoresStore.write({ ...before, series: {
      tr: serie(0.16, false),
      cdi: serie(13.65, true),
    } });
    const out = indicatorsForContas();
    assert.deepEqual(out.series.tr, {
      value: 0.16, refDate: '2026-09-17', available: false,
      prevValue: 0.16, prevRefDate: '2026-08-17',
      label: 'TR', unit: 'no mês', source: 'BCB SGS 226',
    });
    assert.equal(out.series.cdi.value, 13.65);
  } finally {
    indicadoresStore.write(before);
  }
});

test('cooldown preserva macroAlerts em vez de zerar o fingerprint', async () => {
  const pipeline = require('../orchestration/pipeline.js');
  const { indicadoresStore } = require('../actual/indicadores-store.js');
  const before = indicadoresStore.read();
  const now = new Date().toISOString();
  try {
    // O cooldown só vale com o catálogo inteiro no documento: as outras séries
    // entram como a busca que falhou as grava, sem valor.
    const neverRead = { value: null, refDate: null, prevValue: null, prevRefDate: null, history: [], available: false };
    const { SERIES_KEYS } = require('../integrations/bcb/series.js');
    indicadoresStore.write({
      schemaVersion: 1, updatedAt: now, lastAttemptAt: now, lastAttemptState: 'success',
      series: { ...Object.fromEntries(SERIES_KEYS.map(key => [key, neverRead])), selic: {
        value: 13.75, prevValue: 14, refDate: now.slice(0, 10), prevRefDate: now.slice(0, 10),
        since: now.slice(0, 10), history: [], available: true,
      } },
    });
    const ctx = {};
    await pipeline.doIndicadores(ctx);
    assert.ok(ctx.macroAlerts.some(a => a.id.startsWith('selic:')), 'cooldown zerou o alerta');
  } finally {
    indicadoresStore.write(before);
  }
});

test('buildMercadoData: Mercado fica puro, sem cruzamento com carteira', () => {
  const { buildMercadoData } = require('../actual/indicadores.js');
  const indicators = doc({ tr: SERIE(0.1687, 0.16), inpc: SERIE(0.26, 0.21), inpc12: SERIE(4.1, 4.2) });
  const out = buildMercadoData(indicators);
  assert.equal(out.series, indicators.series);
  assert.equal('carteira' in out, false);
  assert.ok(out.catalog.some(item => item.key === 'ipca' && item.fonte));
});

test('buildMercadoData: diz se hoje é dia útil (a página não tem o calendário de feriados)', () => {
  const { buildMercadoData } = require('../actual/indicadores.js');
  const indicators = doc({ tr: SERIE(0.1687, 0.16) });
  assert.equal(buildMercadoData(indicators, '2026-10-05').businessDay, true);
  assert.equal(buildMercadoData(indicators, '2026-10-03').businessDay, false, 'sábado');
  assert.equal(buildMercadoData(indicators, '2026-11-02').businessDay, false, 'feriado nacional fixo');
});

test('_collect descarta ponto com data futura (a Selic chega até a véspera do próximo Copom)', () => {
  const { _collect } = require('../actual/indicadores.js');
  const raw = [
    { refDate: '2026-09-16', value: 14 },
    { refDate: '2026-09-17', value: 13.75 },
    { refDate: '2026-09-22', value: 13.75 },
    { refDate: '2026-10-31', value: 13.75 },
    { refDate: '2026-11-04', value: 13.75 },
  ];
  const out = _collect(raw, true, '2026-09-22');
  assert.equal(out.refDate, '2026-09-22');
  assert.equal(out.since, '2026-09-17', 'desde quando a meta atual vale');
  assert.equal(out.prevValue, 14);
  assert.ok(out.history.every(p => p.refDate <= '2026-09-22'), 'o sparkline também não mostra o futuro');
  assert.throws(() => _collect([{ refDate: '2026-12-01', value: 1 }], false, '2026-09-22'), /sem pontos/);
});

test('_collect: série sem troca na janela tem since no primeiro ponto; série comum não tem since', () => {
  const { _collect } = require('../actual/indicadores.js');
  const raw = [{ refDate: '2026-09-01', value: 13.75 }, { refDate: '2026-09-22', value: 13.75 }];
  assert.equal(_collect(raw, true, '2026-09-22').since, '2026-09-01');
  assert.equal(_collect(raw, true, '2026-09-22').prevValue, null);
  assert.equal(_collect(raw, false, '2026-09-22').since, null);
});

// ─── Validade do cache (cadência de cada série) ───────────────────────────────

test('validity: Selic vale até a decisão do Copom que o próprio SGS 432 anuncia', () => {
  const { validity } = require('../actual/indicadores.js');
  const { SERIES } = require('../integrations/bcb/series.js');
  // Decisão na quarta 04/11; o valor novo aparece na quinta. Dois dias úteis de folga.
  assert.deepEqual(validity(SERIES.selic, { refDate: '2026-10-07' }, '2026-11-04'),
    { nextUpdate: '2026-11-04', staleAfter: '2026-11-06' });
});

test('validity: mensal do IBGE espera a divulgação do mês seguinte à competência', () => {
  const { validity } = require('../actual/indicadores.js');
  const { SERIES } = require('../integrations/bcb/series.js');
  // Competência agosto → setembro sai em outubro, entre 5 e 15.
  assert.deepEqual(validity(SERIES.ipca, { refDate: '2026-08-01' }),
    { nextUpdate: '2026-10-05', staleAfter: '2026-10-15' });
  assert.deepEqual(validity(SERIES.juros, { refDate: '2026-07-01' }),
    { nextUpdate: '2026-10-20', staleAfter: '2026-11-04' }, 'dia 35 cai no mês seguinte');
  assert.deepEqual(validity(SERIES.poupanca, { refDate: '2026-10-01' }),
    { nextUpdate: '2026-11-01', staleAfter: '2026-11-05' });
});

test('validity: diária pula fim de semana e feriado', () => {
  const { validity } = require('../actual/indicadores.js');
  const { SERIES } = require('../integrations/bcb/series.js');
  // Sexta 09/10 → próxima leitura terça 13/10 (12/10 é feriado), vence quarta.
  assert.deepEqual(validity(SERIES.dolar, { refDate: '2026-10-09' }),
    { nextUpdate: '2026-10-13', staleAfter: '2026-10-14' });
  assert.deepEqual(validity(SERIES.cdi, { refDate: null }), { nextUpdate: null, staleAfter: null });
});

/** Substitui o cliente do BCB durante `fn`, contando as chamadas por código. */
async function withClient(impl, fn) {
  const client = require('../integrations/bcb/client.js');
  const coingecko = require('../integrations/coingecko/client.js');
  const original = {
    sgs: client.fetchSgsSeries, ptax: client.fetchPtaxPeriod, moeda: client.fetchPtaxCurrencyPeriod,
    prices: coingecko.fetchPrices, history: coingecko.fetchDailyHistory, hasKey: coingecko.hasKey,
  };
  /** @type {string[]} */
  const calls = [];
  client.fetchSgsSeries = async code => { calls.push(`sgs:${code}`); return impl.sgs(code); };
  client.fetchPtaxPeriod = async () => { calls.push('ptax'); return impl.ptax(); };
  // Moeda pela PTAX_Site: sem `impl.moeda`, falha como a rede fora.
  client.fetchPtaxCurrencyPeriod = async source => {
    calls.push(`moeda:${source.moeda}`);
    if (!impl.moeda) throw new Error('offline');
    return impl.moeda(source);
  };
  // Criptomoedas (CoinGecko): sem `impl.prices`, a fonte está fora.
  coingecko.fetchPrices = async ids => {
    calls.push('cripto:precos');
    if (!impl.prices) throw new Error('offline');
    return impl.prices(ids);
  };
  coingecko.fetchDailyHistory = async id => {
    calls.push(`cripto:historico:${id}`);
    if (!impl.history) throw new Error('offline');
    return impl.history(id);
  };
  // Chave da CoinGecko: sem `impl.keyed`, o acesso é o sem chave.
  coingecko.hasKey = () => !!impl.keyed;
  try { return await fn(calls); } finally {
    client.fetchSgsSeries = original.sgs;
    client.fetchPtaxPeriod = original.ptax;
    client.fetchPtaxCurrencyPeriod = original.moeda;
    coingecko.fetchPrices = original.prices;
    coingecko.fetchDailyHistory = original.history;
    coingecko.hasKey = original.hasKey;
  }
}

const CACHED = (extra = {}) => ({
  value: 13.75, prevValue: 14, refDate: '2026-10-07', prevRefDate: '2026-09-16', since: '2026-09-17',
  history: [], available: true, ...extra,
});

test('fetchIndicators: leitura ainda vigente não é buscada (Selic antes do Copom)', async () => {
  const { fetchIndicators } = require('../actual/indicadores.js');
  /** @type {any} */
  const prev = doc({ selic: CACHED({ nextEvent: '2026-11-04', nextUpdate: '2026-11-04', staleAfter: '2026-11-06' }) });
  await withClient({ sgs: () => { throw new Error('offline'); }, ptax: () => { throw new Error('offline'); } }, async calls => {
    const out = await fetchIndicators(prev, { today: '2026-10-20' });
    assert.equal(calls.includes('sgs:432'), false, 'a Selic não muda entre dois Copom: não há o que buscar');
    assert.deepEqual(out.series.selic, prev.series.selic);
  });
});

test('fetchIndicators: busca que falha dentro da validade mantém a leitura disponível', async () => {
  const { fetchIndicators } = require('../actual/indicadores.js');
  /** @type {any} */
  const prev = doc({
    tr: CACHED({ value: 0.16, refDate: '2026-10-06', since: null, nextUpdate: '2026-10-07', staleAfter: '2026-10-08' }),
    cdi: CACHED({ value: 13.65, refDate: '2026-10-01', since: null, nextUpdate: '2026-10-02', staleAfter: '2026-10-05' }),
  });
  await withClient({ sgs: () => { throw new Error('BCB respondeu 502'); }, ptax: () => { throw new Error('500'); } }, async () => {
    const out = await fetchIndicators(prev, { today: '2026-10-07' });
    assert.equal(out.series.tr.available, true, 'TR de ontem ainda é a leitura vigente');
    assert.equal(out.series.tr.value, 0.16);
    assert.equal(out.series.cdi.available, false, 'CDI parado desde 01/10: venceu, a página mostra —');
    assert.equal(out.series.cdi.value, 13.65, 'o valor fica guardado; só deixa de passar por atual');
  });
});

test('fetchIndicators: período sem cotação da moeda mantém a última leitura', async () => {
  const { fetchIndicators } = require('../actual/indicadores.js');
  const utils = require('../lib/utils.js');
  const path = require.resolve('../integrations/bcb/client.js');
  const cached = require.cache[path];
  const original = utils.request;
  // Cliente à parte, com a resposta vazia do serviço no lugar da rede.
  utils.request = async () => ({ status: 200, body: { value: [] } });
  delete require.cache[path];
  const vazio = require(path);
  require.cache[path] = cached;
  utils.request = original;
  const kept = CACHED({
    value: 0.00092, refDate: '2026-10-06', since: null, nextUpdate: '2026-10-07', staleAfter: '2026-10-08',
    history: [{ refDate: '2026-09-30', value: 0.00089 }],
  });
  /** @type {any} */
  const prev = doc({ guarani: kept });
  await withClient({
    sgs: () => { throw new Error('502'); }, ptax: () => { throw new Error('500'); },
    moeda: source => vazio.fetchPtaxCurrencyPeriod(source, '2026-10-07', '2026-10-07'),
  }, async () => {
    const out = await fetchIndicators(prev, { today: '2026-10-07' });
    assert.equal(out.series.guarani.value, 0.00092);
    assert.equal(out.series.guarani.refDate, '2026-10-06');
    assert.deepEqual(out.series.guarani.history, kept.history);
  });
});

test('fetchIndicators: documento antigo (sem validade) calcula a janela na falha', async () => {
  const { fetchIndicators } = require('../actual/indicadores.js');
  /** @type {any} */
  const prev = doc({ ipca: CACHED({ value: -0.32, refDate: '2026-08-01', since: null }) });
  await withClient({ sgs: () => { throw new Error('502'); }, ptax: () => { throw new Error('500'); } }, async () => {
    const out = await fetchIndicators(prev, { today: '2026-10-07' });
    assert.equal(out.series.ipca.available, true, 'competência de agosto vale até 15/10');
    assert.equal(out.series.ipca.staleAfter, '2026-10-15');
  });
});

test('fetchIndicators: dólar cai na fonte reserva (SGS 1) quando a PTAX falha', async () => {
  const { fetchIndicators } = require('../actual/indicadores.js');
  const points = [{ refDate: '2026-10-06', value: 4.9698 }, { refDate: '2026-10-07', value: 4.9935 }];
  await withClient({
    sgs: code => { if (code === 1) return points; throw new Error('502'); },
    ptax: () => { throw new Error('BCB respondeu 500'); },
  }, async calls => {
    /** @type {any} */
    const prev = doc({});
    const out = await fetchIndicators(prev, { today: '2026-10-07' });
    assert.ok(calls.includes('ptax') && calls.includes('sgs:1'));
    assert.equal(out.series.dolar.available, true);
    assert.equal(out.series.dolar.value, 4.9935);
    assert.equal(out.series.dolar.refDate, '2026-10-07');
  });
});

test('fetchIndicators: nada buscado (tudo vigente) não avança updatedAt', async () => {
  const { fetchIndicators } = require('../actual/indicadores.js');
  const { SERIES_KEYS } = require('../integrations/bcb/series.js');
  /** @type {any} */
  const prev = doc(Object.fromEntries(SERIES_KEYS.map(k => [k, CACHED({ nextUpdate: '2026-12-01', staleAfter: '2026-12-05' })])));
  prev.updatedAt = '2026-10-01T10:00:00.000Z';
  await withClient({ sgs: () => { throw new Error('não devia buscar'); }, ptax: () => { throw new Error('não devia'); } }, async calls => {
    const out = await fetchIndicators(prev, { today: '2026-10-07' });
    assert.deepEqual(calls, []);
    assert.equal(out.updatedAt, '2026-10-01T10:00:00.000Z');
    assert.equal(out.lastAttemptState, 'success');
  });
});

// O SGS não publica a data de divulgação: o dia em que o app lê a competência
// nova é o único "dia da divulgação" que existe, e é nele que a variação sai.
test('fetchIndicators: série mensal guarda o dia em que a competência nova foi lida', async () => {
  const { fetchIndicators } = require('../actual/indicadores.js');
  const agosto = [{ refDate: '2026-07-01', value: 4.44 }, { refDate: '2026-08-01', value: 4.22 }];
  const setembro = [...agosto, { refDate: '2026-09-01', value: 4.58 }];
  const sgs = points => code => { if (code === 13522) return points; throw new Error('502'); };
  const fail = () => { throw new Error('500'); };
  /** @type {any} */
  const vazio = doc({});

  // Primeira execução: a competência pode ter saído há semanas — sem data.
  const primeira = await withClient({ sgs: sgs(agosto), ptax: fail }, () => fetchIndicators(vazio, { today: '2026-10-07' }));
  assert.equal(primeira.series.ipca12.firstSeen, null);

  // Mesma competência numa busca seguinte: nada a carimbar.
  /** @type {any} */
  const antigo = doc({ ipca12: { ...primeira.series.ipca12, nextUpdate: '2026-10-05' } });
  const mesma = await withClient({ sgs: sgs(agosto), ptax: fail }, () => fetchIndicators(antigo, { today: '2026-10-08' }));
  assert.equal(mesma.series.ipca12.firstSeen, null);

  // Competência nova: o dia da leitura.
  /** @type {any} */
  const antes = doc({ ipca12: { ...mesma.series.ipca12, nextUpdate: '2026-10-05' } });
  const nova = await withClient({ sgs: sgs(setembro), ptax: fail }, () => fetchIndicators(antes, { today: '2026-10-09' }));
  assert.equal(nova.series.ipca12.refDate, '2026-09-01');
  assert.equal(nova.series.ipca12.prevValue, 4.22);
  assert.equal(nova.series.ipca12.firstSeen, '2026-10-09');
  assert.deepEqual(nova.series.ipca12.history.at(-1), { ...setembro.at(-1), firstSeen: '2026-10-09' });
  const outubro = [...setembro, { refDate: '2026-10-01', value: 4.5 }];
  const posterior = await withClient({ sgs: sgs(outubro), ptax: fail },
    () => fetchIndicators(nova, { today: '2026-11-12' }));
  assert.deepEqual(posterior.series.ipca12.history.slice(-2), [
    { ...setembro.at(-1), firstSeen: '2026-10-09' }, { ...outubro.at(-1), firstSeen: '2026-11-12' },
  ]);

  // Dias seguintes — leitura vigente (não buscada), busca repetida e busca que
  // falha — preservam o dia.
  /** @type {any} */
  const depois = doc({ ipca12: nova.series.ipca12 });
  const vigente = await withClient({ sgs: fail, ptax: fail }, () => fetchIndicators(depois, { today: '2026-10-13' }));
  assert.equal(vigente.series.ipca12.firstSeen, '2026-10-09');
  /** @type {any} */
  const vencida = doc({ ipca12: { ...nova.series.ipca12, nextUpdate: '2026-10-10' } });
  const repetida = await withClient({ sgs: sgs(setembro), ptax: fail }, () => fetchIndicators(vencida, { today: '2026-10-13' }));
  assert.equal(repetida.series.ipca12.firstSeen, '2026-10-09');
  const falhou = await withClient({ sgs: fail, ptax: fail }, () => fetchIndicators(vencida, { today: '2026-10-13' }));
  assert.equal(falhou.series.ipca12.firstSeen, '2026-10-09');
});

test('fetchIndicators: o par INPC carimba as duas leituras; série diária não leva o campo', async () => {
  const { fetchIndicators } = require('../actual/indicadores.js');
  const meses = n => Array.from({ length: n }, (_, i) => ({
    refDate: `${2025 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-01`, value: 0.3,
  }));
  const dolar = [{ refDate: '2026-10-08', value: 5.01 }, { refDate: '2026-10-09', value: 4.99 }];
  /** @type {any} */
  const antes = doc({
    inpc: CACHED({ refDate: '2026-08-01', since: null, nextUpdate: '2026-10-05' }),
    inpc12: CACHED({ refDate: '2026-08-01', since: null, nextUpdate: '2026-10-05' }),
    dolar: CACHED({ refDate: '2026-10-08', since: null, nextUpdate: '2026-10-09' }),
  });
  const out = await withClient({
    sgs: code => { if (code === 188) return meses(21); throw new Error('502'); },
    ptax: () => dolar,
  }, () => fetchIndicators(antes, { today: '2026-10-09' }));
  assert.equal(out.series.inpc.refDate, '2026-09-01');
  assert.equal(out.series.inpc.firstSeen, '2026-10-09');
  assert.equal(out.series.inpc12.firstSeen, '2026-10-09');
  assert.equal('firstSeen' in out.series.dolar, false);
});

test('buildMercadoData leva o dia do servidor, contra o qual a página lê o dia da leitura', () => {
  const { buildMercadoData } = require('../actual/indicadores.js');
  const out = buildMercadoData(doc({}), '2026-10-09');
  assert.equal(out.today, '2026-10-09');
  assert.ok(out.catalog.find(item => item.key === 'ipca12').cadencia === 'mensal');
  assert.ok(out.catalog.find(item => item.key === 'tr').cadencia === 'diaria', 'a TR é diária');
});

test('fetchIndicators: euro pelo SGS 21619, guarani e peso pela PTAX_Site', async () => {
  const { fetchIndicators } = require('../actual/indicadores.js');
  const pontos = (a, b) => [{ refDate: '2026-10-08', value: a }, { refDate: '2026-10-09', value: b }];
  /** @type {any} */
  const vazio = doc({});
  await withClient({
    sgs: code => { if (code === 21619) return pontos(5.6093, 5.5844); throw new Error('502'); },
    ptax: () => { throw new Error('500'); },
    moeda: source => {
      assert.ok(source.code === 450 || source.code === 706, 'código BCB da moeda');
      return source.moeda === 'PYG' ? pontos(0.0008732, 0.000879) : pontos(0.003302, 0.003292);
    },
  }, async calls => {
    const out = await fetchIndicators(vazio, { today: '2026-10-09' });
    assert.ok(calls.includes('sgs:21619') && calls.includes('moeda:PYG') && calls.includes('moeda:ARS'));
    assert.equal(out.series.euro.value, 5.5844);
    assert.equal(out.series.guarani.value, 0.000879, 'guardado em reais por UMA unidade');
    assert.equal(out.series.guarani.prevValue, 0.0008732);
    assert.equal(out.series.pesoArgentino.value, 0.003292);
    assert.equal(out.series.guarani.nextUpdate, '2026-10-13', 'diária: dia útil seguinte (12/10 é feriado)');
    assert.equal(out.lastAttemptState, 'partial');
  });
});

// ─── Criptomoedas (CoinGecko) ────────────────────────────────────────────────
const fora = () => { throw new Error('offline'); };
const COTACOES = (readAt = '2026-10-13T19:05:00-03:00') => Object.fromEntries(
  [['bitcoin', 416944, 1.137], ['ethereum', 12550.48, -0.45], ['monero', 2649.96, -0.14], ['ripple', 6.84, null]]
    .map(([id, value, change24h]) => [id, { value, change24h, readAt: new Date(readAt).toISOString() }]));
const HISTORICO = [
  { refDate: '2026-08-31', value: 380000 }, { refDate: '2026-09-30', value: 401000 },
  { refDate: '2026-10-12', value: 412000 }, { refDate: '2026-10-13', value: 415000 },
];

test('criptomoedas: uma chamada de preço para as quatro, variação de 24h e horário da cotação', async () => {
  const { fetchIndicators } = require('../actual/indicadores.js');
  /** @type {any} */
  const vazio = doc({});
  await withClient({ sgs: fora, ptax: fora, prices: () => COTACOES(), history: () => HISTORICO }, async calls => {
    const out = await fetchIndicators(vazio, { today: '2026-10-13' });
    assert.equal(calls.filter(c => c === 'cripto:precos').length, 1);
    const btc = out.series.btc;
    assert.equal(btc.value, 416944);
    assert.equal(btc.refDate, '2026-10-13');
    assert.equal(btc.readAt, '2026-10-13T22:05:00.000Z');
    // O preço de 24h atrás sai da variação publicada: a tela mostra a mesma.
    assert.ok(Math.abs((btc.value / btc.prevValue - 1) * 100 - 1.137) < 1e-9);
    assert.equal(out.series.xrp.prevValue, null, 'sem variação na fonte, sem leitura anterior inventada');
    // Histórico de fim de mês; o último ponto é o preço lido, não o da meia-noite.
    assert.deepEqual(btc.history, [
      { refDate: '2026-08-31', value: 380000 }, { refDate: '2026-09-30', value: 401000 },
      { refDate: '2026-10-13', value: 416944 },
    ]);
    assert.deepEqual([btc.available, btc.nextUpdate, btc.staleAfter], [true, '2026-10-13', '2026-10-14']);
    assert.equal(out.series.xmr.value, 2649.96);
  });
});

// Sem chave o limite é por IP e variável: preço + um histórico por tick, e
// histórico só uma vez por mês.
test('criptomoedas sem chave: um histórico por tick, um por mês; o preço, a cada busca', async () => {
  const { fetchIndicators } = require('../actual/indicadores.js');
  const historicos = calls => calls.filter(c => c.startsWith('cripto:historico:')).map(c => c.split(':')[2]);
  const fonte = readAt => ({ sgs: fora, ptax: fora, prices: () => COTACOES(readAt), history: () => HISTORICO });
  /** @type {any} */
  let guardado = doc({});

  await withClient(fonte('2026-10-13T07:05:00-03:00'), async calls => {
    guardado = await fetchIndicators(guardado, { today: '2026-10-13' });
    assert.deepEqual(historicos(calls), ['bitcoin']);
  });
  assert.equal(guardado.series.btc.history.length, 3);
  assert.deepEqual(guardado.series.xmr.history, [{ refDate: '2026-10-13', value: 2649.96 }], 'sem histórico ainda: só o preço lido');
  assert.equal(guardado.series.xmr.available, true);

  for (const esperado of ['ethereum', 'monero', 'ripple']) {
    await withClient(fonte('2026-10-13T13:05:00-03:00'), async calls => {
      guardado = await fetchIndicators(guardado, { today: '2026-10-13' });
      assert.deepEqual(historicos(calls), [esperado], 'a próxima da fila');
    });
  }
  assert.equal(guardado.series.xrp.historyAt, '2026-10-13');

  await withClient(fonte('2026-10-13T19:05:00-03:00'), async calls => {
    const depois = await fetchIndicators(guardado, { today: '2026-10-13' });
    assert.deepEqual(calls.filter(c => c.startsWith('cripto:')), ['cripto:precos'], 'histórico do mês já lido');
    assert.equal(depois.series.btc.readAt, '2026-10-13T22:05:00.000Z', 'preço novo');
  });

  // Entre duas buscas o histórico anda sozinho: o último preço de outubro vira
  // o fim de mês de outubro quando novembro começa — e novembro busca de novo.
  const fimDoMes = await withClient(fonte('2026-10-31T22:05:00-03:00'), () => fetchIndicators(guardado, { today: '2026-10-31' }));
  await withClient({ sgs: fora, ptax: fora, prices: () => COTACOES('2026-11-01T07:05:00-03:00'), history: fora }, async calls => {
    const novembro = await fetchIndicators(fimDoMes, { today: '2026-11-01' });
    assert.deepEqual(historicos(calls), ['bitcoin'], 'mês novo: histórico de novo, um por tick');
    assert.deepEqual(novembro.series.btc.history.slice(-2).map(p => p.refDate), ['2026-10-31', '2026-11-01']);
    assert.equal(novembro.series.btc.historyAt, '2026-10-13', 'a busca falhou: fica o guardado e tenta no tick seguinte');
  });
});

// Com chave o limite é da conta, não do IP: o histórico das quatro cabe no
// mesmo tick.
test('criptomoedas com chave: o histórico das quatro no mesmo tick', async () => {
  const { fetchIndicators } = require('../actual/indicadores.js');
  const fonte = { sgs: fora, ptax: fora, keyed: true, prices: () => COTACOES('2026-10-13T07:05:00-03:00'), history: () => HISTORICO };
  await withClient(fonte, async calls => {
    const out = await fetchIndicators(/** @type {any} */ (doc({})), { today: '2026-10-13' });
    assert.deepEqual(calls.filter(c => c.startsWith('cripto:')),
      ['cripto:precos', 'cripto:historico:bitcoin', 'cripto:historico:ethereum', 'cripto:historico:monero', 'cripto:historico:ripple']);
    for (const key of ['btc', 'eth', 'xmr', 'xrp']) assert.equal(out.series[key].historyAt, '2026-10-13');
  });
});

test('criptomoedas: histórico que falha não derruba o preço e é tentado de novo', async () => {
  const { fetchIndicators } = require('../actual/indicadores.js');
  /** @type {any} */
  const vazio = doc({});
  const limite = () => { throw Object.assign(new Error('CoinGecko recusou por limite de requisições (429)'), { rateLimited: true }); };
  const semHistorico = await withClient({ sgs: fora, ptax: fora, prices: () => COTACOES(), history: limite },
    () => fetchIndicators(vazio, { today: '2026-10-13' }));
  assert.equal(semHistorico.series.btc.value, 416944);
  assert.equal(semHistorico.series.btc.available, true);
  assert.equal(semHistorico.series.btc.historyAt, null);
  assert.deepEqual(semHistorico.series.btc.history, [{ refDate: '2026-10-13', value: 416944 }]);
  await withClient({ sgs: fora, ptax: fora, prices: () => COTACOES(), history: () => HISTORICO }, async calls => {
    const depois = await fetchIndicators(semHistorico, { today: '2026-10-13' });
    assert.deepEqual(calls.filter(c => c.startsWith('cripto:historico:')), ['cripto:historico:bitcoin']);
    assert.equal(depois.series.btc.historyAt, '2026-10-13');
  });
});

test('criptomoedas: sem preço, a leitura guardada vale até o dia seguinte e depois some', async () => {
  const { fetchIndicators } = require('../actual/indicadores.js');
  /** @type {any} */
  const vazio = doc({});
  const lido = await withClient({ sgs: fora, ptax: fora, prices: () => COTACOES(), history: () => HISTORICO },
    () => fetchIndicators(vazio, { today: '2026-10-13' }));
  const limite = () => { throw Object.assign(new Error('CoinGecko recusou por limite de requisições (429)'), { rateLimited: true }); };
  const noDiaSeguinte = await withClient({ sgs: fora, ptax: fora, prices: limite }, () => fetchIndicators(lido, { today: '2026-10-14' }));
  assert.equal(noDiaSeguinte.series.btc.available, true);
  assert.equal(noDiaSeguinte.series.btc.value, 416944);
  const doisDias = await withClient({ sgs: fora, ptax: fora, prices: limite }, () => fetchIndicators(lido, { today: '2026-10-15' }));
  assert.equal(doisDias.series.btc.available, false, 'preço de dois dias atrás não passa por atual');
  const nunca = await withClient({ sgs: fora, ptax: fora, prices: limite }, () => fetchIndicators(vazio, { today: '2026-10-13' }));
  assert.deepEqual([nunca.series.xmr.value, nunca.series.xmr.available], [null, false]);
});

test('criptomoedas: cotação parada na fonte vence pela data dela, não pela da busca', async () => {
  const { fetchIndicators } = require('../actual/indicadores.js');
  /** @type {any} */
  const vazio = doc({});
  const out = await withClient({ sgs: fora, ptax: fora, prices: () => COTACOES('2026-10-10T19:05:00-03:00'), history: () => HISTORICO },
    () => fetchIndicators(vazio, { today: '2026-10-13' }));
  assert.equal(out.series.btc.refDate, '2026-10-10');
  assert.equal(out.series.btc.available, false);
});

// Dólar: o aviso sai da variação ACUMULADA desde o último aviso (referência
// gravada no documento na busca), não do dia contra dia.
test('fetchIndicators: dólar alerta por variação acumulada desde o último aviso', async () => {
  const { fetchIndicators, buildMacroAlerts } = require('../actual/indicadores.js');
  const fail = () => { throw new Error('500'); };
  /** @param {any} previous @param {string} today @param {string} refDate @param {number} value */
  const dia = (previous, today, refDate, value) => withClient({
    sgs: fail, ptax: () => [{ refDate: dates.addDays(refDate, -1), value }, { refDate, value }],
  }, () => fetchIndicators(previous, { today }));
  /** @param {any} d */
  const alertas = d => /** @type {any[]} */ (buildMacroAlerts(d, { today: d.series.dolar.refDate })).filter(a => a.kind === 'dolar');

  // Primeira execução: sem referência, a referência vira o valor e nada alerta.
  const d1 = await dia(doc({}), '2026-10-05', '2026-10-05', 5.0);
  assert.equal(d1.series.dolar.alertRef, 5.0);
  assert.equal(d1.series.dolar.alertRefDate, '2026-10-05');
  assert.deepEqual(alertas(d1), []);

  // −3% e outra vez −3%: a 1ª não alerta, a 2ª passa dos 5% acumulados.
  const d2 = await dia(d1, '2026-10-06', '2026-10-06', 4.85);
  assert.equal(d2.series.dolar.alertRef, 5.0, 'sem aviso, a referência não anda');
  assert.deepEqual(alertas(d2), []);
  const d3 = await dia(d2, '2026-10-07', '2026-10-07', 4.70);
  const a3 = alertas(d3);
  assert.equal(a3.length, 1);
  assert.ok(a3[0].pct < -5 + 1e-9 && a3[0].pct > -7, String(a3[0].pct));
  assert.equal(d3.series.dolar.alertRef, 4.70, 'ao alertar, a referência passa a ser o valor alertado');

  // Mesmo dia, outro tick: o evento é o mesmo (id estável) e não esvazia.
  const d3b = await dia({ ...d3, series: { ...d3.series, dolar: { ...d3.series.dolar, nextUpdate: '2026-10-07' } } },
    '2026-10-07', '2026-10-07', 4.70);
  assert.deepEqual(alertas(d3b).map(a => a.id), a3.map(a => a.id));
  // Leitura vigente (não buscada) e cooldown também.
  assert.deepEqual(alertas(d3).map(a => a.id), a3.map(a => a.id));

  // Dia seguinte sem nova variação grande: o aviso acaba.
  const d4 = await dia(d3, '2026-10-08', '2026-10-08', 4.71);
  assert.deepEqual(alertas(d4), []);
  assert.equal(d4.series.dolar.alertRef, 4.70);
});

test('fetchIndicators: dólar +3% e depois −3% não alerta', async () => {
  const { fetchIndicators, buildMacroAlerts } = require('../actual/indicadores.js');
  const fail = () => { throw new Error('500'); };
  /** @param {any} previous @param {string} today @param {number} value */
  const dia = (previous, today, value) => withClient({
    sgs: fail, ptax: () => [{ refDate: today, value }],
  }, () => fetchIndicators(previous, { today }));
  let d = await dia(doc({}), '2026-10-05', 5.0);
  for (const [today, value] of /** @type {[string, number][]} */ ([['2026-10-06', 5.15], ['2026-10-07', 4.9955]])) {
    d = await dia(d, today, value);
    assert.deepEqual(/** @type {any[]} */ (buildMacroAlerts(d, { today })).filter(a => a.kind === 'dolar'), []);
  }
  assert.equal(d.series.dolar.alertRef, 5.0);
});

test('fetchIndicators: documento antigo sem referência adota o valor atual sem alertar', async () => {
  const { fetchIndicators, buildMacroAlerts } = require('../actual/indicadores.js');
  /** @type {any} */
  const antigo = doc({ dolar: CACHED({ value: 5.0, prevValue: 4.9, refDate: '2026-10-05', nextUpdate: '2026-10-06' }) });
  const out = await withClient({ sgs: () => { throw new Error('500'); }, ptax: () => [{ refDate: '2026-10-06', value: 5.6 }] },
    () => fetchIndicators(antigo, { today: '2026-10-06' }));
  assert.equal(out.series.dolar.alertRef, 5.6);
  assert.deepEqual(buildMacroAlerts(out, { today: '2026-10-06' }), []);
});

test('fetchIndicators: falha de busca do dólar mantém a referência e o aviso do dia', async () => {
  const { fetchIndicators } = require('../actual/indicadores.js');
  /** @type {any} */
  const antes = doc({ dolar: CACHED({
    value: 5.3, prevValue: 5.0, refDate: '2026-10-06', nextUpdate: '2026-10-07', staleAfter: '2026-10-08',
    alertRef: 5.3, alertFrom: 5.0, alertRefDate: '2026-10-06',
  }) });
  const out = await withClient({ sgs: () => { throw new Error('500'); }, ptax: () => { throw new Error('500'); } },
    () => fetchIndicators(antes, { today: '2026-10-07' }));
  assert.equal(out.series.dolar.alertRef, 5.3);
  assert.equal(out.series.dolar.alertFrom, 5.0);
  assert.equal(out.series.dolar.alertRefDate, '2026-10-06');
});

test('fetchIndicators: cruzamento lido já expirado não perde o acumulado e alerta na leitura seguinte', async () => {
  const { fetchIndicators, buildMacroAlerts } = require('../actual/indicadores.js');
  /** @type {any} */
  const antes = doc({ dolar: CACHED({
    value: 5.0, prevValue: 5.0, refDate: '2026-10-02', nextUpdate: '2026-10-05', staleAfter: '2026-10-07',
    alertRef: 5.0, alertRefDate: '2026-10-02',
  }) });
  // Sexta (4,70) lida só na segunda de manhã, antes da PTAX de segunda: evento já expirado.
  const segunda = await withClient({ sgs: () => { throw new Error('500'); }, ptax: () => [{ refDate: '2026-10-02', value: 4.7 }] },
    () => fetchIndicators(antes, { today: '2026-10-05' }));
  assert.deepEqual(buildMacroAlerts(segunda, { today: '2026-10-05' }), []);
  assert.equal(segunda.series.dolar.alertRef, 5.0);
  // PTAX de segunda (4,71): o acumulado contra 5,00 ainda alerta.
  const depois = await withClient({ sgs: () => { throw new Error('500'); }, ptax: () => [{ refDate: '2026-10-05', value: 4.71 }] },
    () => fetchIndicators(segunda, { today: '2026-10-05' }));
  /** @type {any[]} */
  const alertas = buildMacroAlerts(depois, { today: '2026-10-05' });
  assert.equal(alertas.length, 1);
  assert.equal(alertas[0].prevValue, 5.0);
  assert.equal(depois.series.dolar.alertRef, 4.71);
});
