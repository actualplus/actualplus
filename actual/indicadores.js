'use strict';
// @ts-check

const client = require('../integrations/bcb/client.js');
const coingecko = require('../integrations/coingecko/client.js');
const { SERIES, SERIES_KEYS, CRYPTO_KEYS, catalog } = require('../integrations/bcb/series.js');
const { warn, errMsg } = require('../lib/utils.js');
const { todayISO } = require('../lib/format-shared.js');
const dates = require('../lib/dates.js');
const { indicadoresStore, SCHEMA_VERSION } = require('./indicadores-store.js');

const LOOKBACK_MONTHS = 24;
const HISTORY_POINTS = 13;
const INFLATION_CEILING = 4.5;  // teto da meta (3,0% ±1,5 p.p.) — revisar por ano
// Variação ACUMULADA do dólar desde o último aviso (não dia contra dia: em câmbio
// instável o push saía quase todo dia).
const DOLAR_ALERT_PCT = 5;
const SELIC_ALERT_DAYS = 7;
// Sem chave, o limite da CoinGecko é dividido por IP e variável: de um servidor
// em datacenter o segundo histórico seguido já levou 429 (medido em 13/10/2026).
// Fica um por tick, e as moedas que sobram ficam para os seguintes. Com chave o
// limite é da conta e o histórico das quatro cabe no mesmo tick.
const CRYPTO_HISTORY_PER_TICK = 1;

/** @param {Date} [d] @returns {string} YYYY-MM-DD */
function _iso(d = new Date()) { return d.toISOString().slice(0, 10); }

/** @param {number} months @param {Date} [from] @returns {string} */
function _isoMonthsAgo(months, from = new Date()) {
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() - months, from.getUTCDate()));
  return _iso(d);
}

/**
 * Compõe a variação acumulada em 12 meses de uma série mensal.
 * @param {Array<{refDate:string, value:number}>} points
 * @returns {Array<{refDate:string, value:number}>}
 */
function _rolling12(points) {
  const out = [];
  for (let i = 11; i < points.length; i++) {
    let factor = 1;
    for (let j = i - 11; j <= i; j++) factor *= 1 + points[j].value / 100;
    out.push({ refDate: points[i].refDate, value: (factor - 1) * 100 });
  }
  return out;
}

/**
 * Mantém o último ponto de cada mês (o array precisa vir em ordem crescente).
 * @param {Array<{refDate:string, value:number}>} points
 * @returns {Array<{refDate:string, value:number}>}
 */
function _monthEnd(points) {
  /** @type {Map<string, {refDate:string, value:number}>} */
  const byMonth = new Map();
  for (const p of points) byMonth.set(p.refDate.slice(0, 7), p);
  return [...byMonth.values()];
}

/**
 * Reduz os pontos brutos ao formato da série (valor, anterior, histórico
 * mensal — o sparkline é sempre fim de mês).
 * @param {Array<{refDate:string, value:number}>} allRaw
 * @param {boolean} [distinct] `prevValue` é a última leitura DIFERENTE (série
 *   que repete a mesma leitura todo dia), não a linha imediatamente anterior;
 *   `since` é o primeiro dia do valor atual.
 * @param {string} [today] YYYY-MM-DD — pontos depois dele são descartados
 * @returns {IndicadorSerie}
 */
function _collect(allRaw, distinct = false, today = todayISO()) {
  // O BCB publica a meta Selic dia a dia até a véspera do próximo Copom: o
  // último ponto chega com data FUTURA e a tela dizia "Referência 04/11" em
  // setembro. Ponto depois de hoje não é leitura, é agenda.
  const raw = allRaw.filter(p => p.refDate <= today);
  if (!raw.length) throw new Error('série sem pontos');
  const last = raw.at(-1);
  let prev = raw.at(-2) ?? null;
  /** @type {string|null} */
  let since = null;
  if (distinct) {
    prev = null;
    since = raw[0].refDate;
    for (let i = raw.length - 2; i >= 0; i--) {
      if (raw[i].value !== last.value) { prev = raw[i]; since = raw[i + 1].refDate; break; }
    }
  }
  return {
    value: last.value, refDate: last.refDate, since,
    prevValue: prev ? prev.value : null, prevRefDate: prev ? prev.refDate : null,
    history: _monthEnd(raw).slice(-HISTORY_POINTS),
    available: true,
  };
}

/** @param {any} source `{tipo, code}` @param {string} start @returns {Promise<IndicadorPoint[]>} */
async function _fetchRaw(source, start) {
  if (source.tipo === 'ptax') return client.fetchPtaxPeriod(start, _iso());
  if (source.tipo === 'ptaxMoeda') return client.fetchPtaxCurrencyPeriod(source, start, _iso());
  return client.fetchSgsSeries(source.code, { start });
}

/**
 * Pontos brutos da série; se a fonte principal falha e o catálogo declara uma
 * `reserva` oficial, tenta nela antes de desistir (o dólar: PTAX pelo Olinda,
 * reserva no SGS 1 — mesmo valor, outro host do BCB).
 * @param {any} spec @param {string} start @returns {Promise<IndicadorPoint[]>}
 */
async function _fetchWithBackup(spec, start) {
  try {
    return await _fetchRaw(spec, start);
  } catch (error) {
    if (!spec.reserva) throw error;
    warn(`⚠️  ${spec.fonte} falhou (${errMsg(error)}); tentando a fonte reserva (SGS ${spec.reserva.code})`);
    return _fetchRaw(spec.reserva, start);
  }
}

/**
 * Dia da próxima decisão do Copom: o SGS 432 repete a meta até ele (o valor
 * novo vale do dia seguinte). Sem ponto de hoje em diante, não há data.
 * @param {IndicadorPoint[]} raw @param {string} today @returns {string|null}
 */
function _nextCopom(raw, today) {
  const last = raw.reduce((max, p) => (p.refDate > max ? p.refDate : max), '');
  return last >= today ? last : null;
}

/** Leitura ainda vale no dia `today`? A janela vem de `validity`; sem janela
 * (documento antigo) não há como afirmar que está atual.
 * @param {string|null|undefined} staleAfter @param {string} today */
function _availableUntil(staleAfter, today) {
  return !!staleAfter && today <= staleAfter;
}

/** @param {any} spec @param {string} [today] @returns {Promise<IndicadorSerie>} */
async function _fetchSeries(spec, today = todayISO()) {
  let raw = await _fetchWithBackup(spec, _isoMonthsAgo(LOOKBACK_MONTHS));
  if (spec.tipo === 'inpc12') raw = _rolling12(raw);
  const serie = _collect(raw, spec.distinct === true, today);
  const nextEvent = spec.cadencia?.tipo === 'copom' ? _nextCopom(raw, today) : null;
  const window = validity(spec, serie, nextEvent);
  return {
    ...serie, ...(nextEvent ? { nextEvent } : {}), ...window,
    available: _availableUntil(window.staleAfter, today),
  };
}

/** Primeiro dia útil DEPOIS de `iso`. @param {string} iso @returns {string} */
function _nextBusinessDay(iso) {
  return dates.nextBusinessDayOnOrAfter(dates.addDays(iso, 1));
}

/** Dia `day` do mês `refDate + months` (dia além do fim do mês cai no seguinte).
 * @param {string} refDate @param {number} months @param {number} day @returns {string} */
function _monthDay(refDate, months, day) {
  const base = dates.parseIso(refDate);
  return dates.isoDate(new Date(base.getFullYear(), base.getMonth() + months, day));
}

/**
 * Janela de validade de uma leitura, pela cadência da série (catálogo):
 * - `nextUpdate`: a partir deste dia uma leitura nova PODE existir. Antes dele a
 *   busca é pulada — a leitura guardada é a atual (a Selic não muda entre dois
 *   Copom; o IPCA não muda entre duas divulgações do IBGE).
 * - `staleAfter`: até este dia (inclusive) a leitura guardada continua valendo
 *   se a busca falhar. Depois dele, sem busca bem-sucedida, a série fica
 *   indisponível e a página mostra "—" — leitura velha nunca passa por atual.
 * @param {any} spec @param {{refDate: string|null}} serie @param {string|null} [nextEvent]
 * @returns {{nextUpdate: string|null, staleAfter: string|null}}
 */
function validity(spec, serie, nextEvent = null) {
  if (!serie.refDate) return { nextUpdate: null, staleAfter: null };
  const cadencia = spec.cadencia ?? { tipo: 'diaria' };
  // Mercado que não fecha: toda busca pode trazer preço novo, e o guardado
  // vale até o dia seguinte ao da leitura.
  if (cadencia.tipo === 'continua') return { nextUpdate: serie.refDate, staleAfter: dates.addDays(serie.refDate, 1) };
  if (cadencia.tipo === 'copom' && nextEvent) {
    // Decisão à noite, valor novo no SGS no dia seguinte: dois dias úteis de folga.
    return { nextUpdate: nextEvent, staleAfter: _nextBusinessDay(_nextBusinessDay(nextEvent)) };
  }
  if (cadencia.tipo === 'mensal') {
    const months = 1 + cadencia.defasagem;
    return {
      nextUpdate: _monthDay(serie.refDate, months, cadencia.de),
      staleAfter: _monthDay(serie.refDate, months, cadencia.ate),
    };
  }
  const nextUpdate = _nextBusinessDay(serie.refDate);
  return { nextUpdate, staleAfter: _nextBusinessDay(nextUpdate) };
}

/**
 * Leitura guardada ainda vigente: existe, estava disponível e a próxima pode
 * nem ter saído. Documento antigo (sem `nextUpdate`) sempre busca.
 * @param {IndicadorSerie|undefined} last @param {string} today
 */
function _stillCurrent(last, today) {
  return !!last && last.available && last.value != null && !!last.nextUpdate && today < last.nextUpdate;
}

/**
 * Falha de busca: preserva a última leitura boa. Ela continua `available`
 * enquanto a janela de validade dela não venceu; depois, `available:false`.
 * @param {any} spec @param {IndicadorSerie|undefined} last @param {string} today
 * @returns {IndicadorSerie}
 */
function _afterFailure(spec, last, today) {
  if (!last || last.value == null) {
    return { value: null, refDate: null, prevValue: null, prevRefDate: null, history: [], available: false };
  }
  const window = last.staleAfter ? last : validity(spec, last, last.nextEvent ?? null);
  return { ...last, ...window, available: !!window.staleAfter && today <= window.staleAfter };
}

/** O SGS 188 alimenta duas leituras, mas deve ser buscado uma vez: a variação
 * mensal oficial e o acumulado composto de 12 meses.
 * @returns {Promise<{inpc: IndicadorSerie, inpc12: IndicadorSerie}>} */
async function _fetchInpcPair(today = todayISO()) {
  const raw = await client.fetchSgsSeries(SERIES.inpc.code, { start: _isoMonthsAgo(LOOKBACK_MONTHS) });
  const inpc = _collect(raw, false, today);
  const inpc12 = _collect(_rolling12(raw), false, today);
  const inpcWindow = validity(SERIES.inpc, inpc);
  const inpc12Window = validity(SERIES.inpc12, inpc12);
  return {
    inpc: { ...inpc, ...inpcWindow, available: _availableUntil(inpcWindow.staleAfter, today) },
    inpc12: { ...inpc12, ...inpc12Window, available: _availableUntil(inpc12Window.staleAfter, today) },
  };
}

/**
 * Série mensal: carimba `firstSeen`, o dia em que o app leu a competência atual
 * pela primeira vez. O SGS não publica a data de divulgação, e é nesse dia —
 * e só nele — que a variação contra a competência anterior é notícia. Sem
 * leitura guardada não há como datar: `null`, para a primeira execução não
 * anunciar como de hoje uma divulgação de semanas atrás.
 * @param {any} spec @param {IndicadorSerie} serie
 * @param {IndicadorSerie|undefined} last @param {string} today
 * @returns {IndicadorSerie}
 */
function _withFirstSeen(spec, serie, last, today) {
  if (spec.cadencia?.tipo !== 'mensal') return serie;
  if (!last?.refDate || !serie.refDate) return { ...serie, firstSeen: null };
  const firstSeen = serie.refDate > last.refDate ? today : last.firstSeen ?? null;
  if (spec !== SERIES.ipca12) return { ...serie, firstSeen };
  const knownDates = new Map((last.history ?? []).map(point => [point.refDate, point.firstSeen]));
  knownDates.set(last.refDate, last.firstSeen ?? knownDates.get(last.refDate));
  const history = serie.history.map(point => {
    const observedOn = point.refDate === serie.refDate ? firstSeen : knownDates.get(point.refDate);
    return observedOn ? { ...point, firstSeen: observedOn } : point;
  });
  return { ...serie, firstSeen, history };
}

/**
 * Dólar: referência do último aviso, gravada no documento (`alertRef`/`alertRefDate`).
 * Alerta quando o PTAX se afasta `DOLAR_ALERT_PCT` ou mais dela; ao alertar, a
 * referência passa a ser o valor alertado e `alertFrom` guarda a anterior, para o
 * evento seguir idêntico nos ticks do mesmo dia (`buildMacroAlerts`). Se o cruzamento
 * já chega expirado, a referência não avança (o acumulado não se perde). Sem
 * referência (1ª execução, documento antigo) ela vira o valor atual, sem alerta.
 * @param {string} key @param {IndicadorSerie} serie @param {IndicadorSerie|undefined} last @param {string} today
 * @returns {IndicadorSerie}
 */
function _withDolarAlert(key, serie, last, today) {
  if (key !== 'dolar' || serie.value == null || !serie.refDate) return serie;
  const { alertRef, alertFrom, alertRefDate } = last ?? {};
  if (alertFrom != null && alertRefDate === serie.refDate) {
    return { ...serie, alertRef: serie.value, alertFrom, alertRefDate };
  }
  if (alertRef == null || !(alertRef > 0)) return { ...serie, alertRef: serie.value, alertRefDate: serie.refDate };
  // Cruzou, mas o evento já expirou (`today >= nextUpdate`, `buildMacroAlerts` o suprime): mantém a
  // referência antiga e o acumulado segue medido contra ela na leitura seguinte.
  const expirado = serie.nextUpdate != null && today >= serie.nextUpdate;
  if (Math.abs((serie.value / alertRef - 1) * 100) >= DOLAR_ALERT_PCT && !expirado) {
    return { ...serie, alertRef: serie.value, alertFrom: alertRef, alertRefDate: serie.refDate };
  }
  return { ...serie, alertRef, alertRefDate: alertRefDate ?? serie.refDate };
}

/**
 * Uma entrada do catálogo (o par INPC conta como uma: uma chamada ao SGS 188).
 * Pula a busca se a leitura guardada ainda é a vigente.
 * @param {string} key @param {IndicadoresDocument} previous @param {string} today
 * @returns {Promise<{series: Record<string, IndicadorSerie>, fetched: number, failed: number}>}
 */
async function _refreshEntry(key, previous, today) {
  const keys = key === 'inpc' ? ['inpc', 'inpc12'] : [key];
  const last = keys.map(k => previous.series?.[k]);
  if (last.every(serie => _stillCurrent(serie, today))) {
    return { series: Object.fromEntries(keys.map((k, i) => [k, /** @type {IndicadorSerie} */ (last[i])])), fetched: 0, failed: 0 };
  }
  try {
    const read = key === 'inpc' ? await _fetchInpcPair(today) : { [key]: await _fetchSeries(SERIES[key], today) };
    const series = Object.fromEntries(keys.map((k, i) => [k, _withDolarAlert(k, _withFirstSeen(SERIES[k], read[k], last[i], today), last[i], today)]));
    return { series, fetched: keys.length, failed: 0 };
  } catch (error) {
    const series = Object.fromEntries(keys.map((k, i) => [k, _afterFailure(SERIES[k], last[i], today)]));
    const kept = keys.filter(k => series[k].available);
    warn(`⚠️  Indicador "${key}" sem busca: ${errMsg(error)}`
      + (kept.length ? ` — leitura guardada ainda vale (${kept.join(', ')})` : ' — indisponível'));
    return { series, fetched: 0, failed: keys.length };
  }
}

/**
 * O histórico guardado dispensa busca: foi lido neste mês. Entre duas buscas
 * ele anda sozinho — cada tick grava o preço lido como o ponto do dia, e o
 * último ponto de um mês vira o fim de mês dele. A busca mensal só corrige a
 * deriva e os dias em que o app não rodou.
 * @param {IndicadorSerie|undefined} last @param {string} today
 */
function _cryptoHistoryFresh(last, today) {
  return !!last?.historyAt && last.historyAt.slice(0, 7) === today.slice(0, 7);
}

/**
 * Histórico de uma criptomoeda. `fetch` diz se este tick pode buscá-lo (sem
 * chave o limite por minuto é curto — `CRYPTO_HISTORY_PER_TICK`). Falha aqui
 * não derruba o preço: fica o histórico guardado, e a busca se repete no tick
 * seguinte.
 * @param {string} key @param {IndicadorSerie|undefined} last @param {string} today @param {boolean} fetch
 * @returns {Promise<{points: IndicadorPoint[], historyAt: string|null}>}
 */
async function _cryptoHistory(key, last, today, fetch) {
  if (!fetch) return { points: last?.history ?? [], historyAt: last?.historyAt ?? null };
  try {
    return { points: await coingecko.fetchDailyHistory(SERIES[key].id), historyAt: today };
  } catch (error) {
    warn(`⚠️  Histórico de "${key}" sem busca: ${errMsg(error)}`);
    return { points: last?.history ?? [], historyAt: last?.historyAt ?? null };
  }
}

/**
 * Leitura de uma criptomoeda a partir do preço da fonte. `prevValue` é o preço
 * de 24 horas atrás, derivado da variação que a CoinGecko publica — a tela
 * mostra a mesma variação que ela. O último ponto do histórico é o preço lido.
 * O dia de referência é o da COTAÇÃO (`readAt`), não o da busca: fonte parada
 * há dias não passa por leitura de hoje, e vence pela validade como as outras.
 * @param {any} spec @param {{value:number, change24h:number|null, readAt:string}} quote
 * @param {{points: IndicadorPoint[], historyAt: string|null}} history @param {string} today
 * @returns {IndicadorSerie}
 */
function _cryptoSerie(spec, quote, history, today) {
  const refDate = dates.isoDate(new Date(quote.readAt));
  const past = history.points.filter(point => point.refDate < refDate);
  const serie = {
    value: quote.value, refDate, readAt: quote.readAt,
    prevValue: quote.change24h == null ? null : quote.value / (1 + quote.change24h / 100),
    prevRefDate: quote.change24h == null ? null : dates.addDays(refDate, -1),
    history: _monthEnd([...past, { refDate, value: quote.value }]).slice(-HISTORY_POINTS),
    historyAt: history.historyAt,
  };
  const window = validity(spec, serie);
  return { ...serie, ...window, available: !!window.staleAfter && today <= window.staleAfter };
}

/**
 * As criptomoedas do catálogo: UMA chamada traz o preço das quatro. Sem preço,
 * cada uma preserva a leitura guardada enquanto ela vale (`_afterFailure`). O
 * aviso leva a mensagem da fonte — a do limite de requisições (429) é própria,
 * para o log dizer quando a causa foi o limite.
 * @param {IndicadoresDocument} previous @param {string} today
 * @returns {Promise<{series: Record<string, IndicadorSerie>, fetched: number, failed: number}>}
 */
async function _refreshCrypto(previous, today) {
  const last = CRYPTO_KEYS.map(key => previous.series?.[key]);
  if (last.every(serie => _stillCurrent(serie, today))) {
    return { series: Object.fromEntries(CRYPTO_KEYS.map((k, i) => [k, /** @type {IndicadorSerie} */ (last[i])])), fetched: 0, failed: 0 };
  }
  try {
    const quotes = await coingecko.fetchPrices(CRYPTO_KEYS.map(key => SERIES[key].id));
    const perTick = coingecko.hasKey() ? CRYPTO_KEYS.length : CRYPTO_HISTORY_PER_TICK;
    const due = new Set(CRYPTO_KEYS.filter((_, i) => !_cryptoHistoryFresh(last[i], today)).slice(0, perTick));
    /** @type {Record<string, IndicadorSerie>} */
    const series = {};
    for (const [i, key] of CRYPTO_KEYS.entries()) {
      const history = await _cryptoHistory(key, last[i], today, due.has(key));
      series[key] = _cryptoSerie(SERIES[key], quotes[SERIES[key].id], history, today);
    }
    return { series, fetched: CRYPTO_KEYS.length, failed: 0 };
  } catch (error) {
    const series = Object.fromEntries(CRYPTO_KEYS.map((k, i) => [k, _afterFailure(SERIES[k], last[i], today)]));
    const kept = CRYPTO_KEYS.filter(k => series[k].available);
    warn(`⚠️  Criptomoedas sem busca: ${errMsg(error)}`
      + (kept.length ? ` — leitura guardada ainda vale (${kept.join(', ')})` : ' — indisponível'));
    return { series, fetched: 0, failed: CRYPTO_KEYS.length };
  }
}

/**
 * Busca as séries do catálogo cuja leitura guardada pode ter ficado velha.
 * **Em série de propósito**: o SGS do BCB rejeita rajada — oito GETs simultâneos
 * devolveram `ETIMEDOUT`/400 e só o PTAX (outro host) passou. Leitura ainda
 * vigente pela cadência (`validity`) não é buscada; falha de uma série não
 * derruba as demais e preserva a última leitura boa (`_afterFailure`).
 * @param {IndicadoresDocument} [previous] @param {{today?: string}} [opts]
 * @returns {Promise<IndicadoresDocument>}
 */
async function fetchIndicators(previous = indicadoresStore.read(), { today = todayISO() } = {}) {
  const attemptedAt = new Date().toISOString();
  /** @type {Record<string, IndicadorSerie>} */
  const series = {};
  let fetched = 0;
  let failures = 0;
  const entries = [];
  for (const key of SERIES_KEYS) {
    // `inpc12` é preenchido junto com `inpc`; as criptomoedas, numa chamada só.
    if (key === 'inpc12' || SERIES[key].tipo === 'cripto') continue;
    entries.push(await _refreshEntry(key, previous, today));
  }
  entries.push(await _refreshCrypto(previous, today));
  for (const entry of entries) {
    Object.assign(series, entry.series);
    fetched += entry.fetched;
    failures += entry.failed;
  }
  const lastAttemptState = failures === 0 ? 'success'
    : failures === SERIES_KEYS.length ? 'unavailable' : 'partial';
  return {
    schemaVersion: SCHEMA_VERSION,
    // `updatedAt` é a última busca que TROUXE dado: falha total ou leitura toda
    // ainda vigente (nada buscado) não podem dizer "atualizado agora".
    updatedAt: fetched === 0 ? (previous.updatedAt ?? null) : new Date().toISOString(),
    lastAttemptAt: attemptedAt,
    lastAttemptState,
    series,
  };
}

/**
 * O documento guardado tem uma entrada para cada série do catálogo. Série que
 * falhou na primeira busca conta (fica gravada sem valor): o que falta aqui é
 * série que nenhuma busca tentou — o catálogo cresceu depois da última.
 * @param {IndicadoresDocument} doc @returns {boolean}
 */
function coversCatalog(doc) {
  return SERIES_KEYS.every(key => doc.series?.[key] != null);
}

/**
 * Dias corridos de `from` até `to`; sem `from` a troca não tem data e não é
 * evento (Infinity).
 * @param {string|null|undefined} from @param {string} to @returns {number}
 */
function _daysBetween(from, to) {
  if (!from) return Infinity;
  return Math.round((Date.parse(to) - Date.parse(from)) / 86400e3);
}

/** @param {number} v @param {number} [d] @returns {string} */
function _n(v, d = 2) { return v.toFixed(d).replace('.', ','); }

/**
 * Eventos macro lidos do PRÓPRIO documento atual (`value` vs `prevValue`), não
 * de dois snapshots do store: um evento é uma transição, e comparar snapshots
 * fazia o evento sumir para sempre quando a notificação era suprimida ou falhava
 * (o store já tinha avançado). Lendo do documento, o resultado é estável tick a
 * tick e o dedup por fingerprint do sistema de alertas re-tenta até entregar.
 *
 * A lista nunca pode esvaziar com o evento ainda no documento: lista vazia apaga
 * o fingerprint, e o tick seguinte reenvia o mesmo evento. Por isso não há modo
 * "semeia sem alertar" — cada evento se limita pela própria data. A Selic vale
 * enquanto a troca tem até `SELIC_ALERT_DAYS` (o `prevValue` dela é a última
 * leitura diferente em 24 meses: sem o limite, a 1ª execução anunciaria um
 * Copom antigo); a inflação vale só no dia da leitura (`firstSeen`) e o dólar até a próxima leitura
 * poder existir; a referência do dólar é decidida na busca (`_withDolarAlert`).
 * @param {IndicadoresDocument} curr
 * @param {{today?: string}} [opts] YYYY-MM-DD
 * @returns {Array<{id:string, text:string}>}
 */
function buildMacroAlerts(curr, { today = todayISO() } = {}) {
  const c = curr?.series ?? {};
  const out = [];
  const selic = c.selic;
  if (selic?.value != null && selic.prevValue != null && selic.value !== selic.prevValue
    && _daysBetween(selic.since, today) <= SELIC_ALERT_DAYS) {
    const pp = selic.value - selic.prevValue;
    out.push({ id: `selic:${selic.value}`, kind: 'selic', value: selic.value, prevValue: selic.prevValue, pp,
      text: `Selic ${_n(selic.value)}% a.a. (${pp > 0 ? '+' : '−'}${_n(Math.abs(pp))} p.p.)` });
  }
  // Só no dia em que a competência nova foi lida: o valor fica no documento o mês
  // todo, e repetir a linha reenviava o push inteiro quando outro item aparecia.
  for (const key of ['ipca12', 'inpc12']) {
    const before = c[key]?.prevValue, now = c[key]?.value;
    if (c[key]?.firstSeen === today && before != null && now != null && before <= INFLATION_CEILING && now > INFLATION_CEILING) {
      const nome = key === 'ipca12' ? 'IPCA' : 'INPC';
      out.push({ id: `${key}:${now}`, kind: key, value: now, ceiling: INFLATION_CEILING,
        text: `${nome} 12m em ${_n(now)}% (teto ${_n(INFLATION_CEILING, 1)}%)` });
    }
  }
  // O aviso vale pela leitura que o gerou, até a próxima poder existir (`nextUpdate`).
  const d = c.dolar;
  if (d?.value != null && d.alertFrom && d.alertRefDate === d.refDate && (!d.nextUpdate || today < d.nextUpdate)) {
    const pct = ((d.value - d.alertFrom) / d.alertFrom) * 100;
    out.push({ id: `dolar:${d.refDate}:${pct.toFixed(2)}`, kind: 'dolar', value: d.value, prevValue: d.alertFrom, pct,
      text: `Dólar R$ ${_n(d.value)} (${pct >= 0 ? '+' : '−'}${_n(Math.abs(pct), 1)}% desde o último aviso)` });
  }
  return out;
}

/**
 * Payload da página Mercado: somente indicadores oficiais. A interpretação
 * sobre contas e contratos pertence a `/api/contas`. `businessDay` vai pronto
 * porque o calendário de feriados (`lib/dates.js`) não roda no navegador, e
 * `today` porque o dia da leitura nova (`firstSeen`) é o do servidor.
 * @param {IndicadoresDocument} indicators
 * @param {string} [today] YYYY-MM-DD
 */
function buildMercadoData(indicators, today = todayISO()) {
  return {
    updatedAt: indicators.updatedAt, series: _seriesByValidity(indicators.series, today), catalog: catalog(),
    businessDay: dates.isBusinessDay(dates.parseIso(today)), today,
  };
}

/** Reavalia a disponibilidade de UMA leitura contra a janela guardada nela: a
 * sincronização pode ter rodado antes e o dia ter virado depois. Valor, data e
 * histórico continuam como estavam; só o selo `available` muda.
 * @param {IndicadorSerie|undefined} serie @param {string} today
 * @returns {IndicadorSerie|undefined}
 */
function _serieByValidity(serie, today) {
  if (!serie || serie.staleAfter == null) return serie;
  const available = _availableUntil(serie.staleAfter, today);
  return available === serie.available ? serie : { ...serie, available };
}

/** Mesmo recálculo para o documento inteiro, preservando a identidade do objeto
 * quando nenhuma série venceu (o payload não muda à toa).
 * @param {Record<string, IndicadorSerie>|undefined} series @param {string} today
 * @returns {Record<string, IndicadorSerie>|undefined} */
function _seriesByValidity(series, today) {
  if (!series || typeof series !== 'object') return series;
  let changed = false;
  /** @type {Record<string, IndicadorSerie>} */
  const out = {};
  for (const [key, serie] of Object.entries(series)) {
    out[key] = _serieByValidity(serie, today);
    if (out[key] !== serie) changed = true;
  }
  return changed ? out : series;
}

/** Recorte que Contas precisa para explicar valores com proveniência. O valor
 * preservado de uma série indisponível viaja com `available:false` e data: o
 * frontend pode dizer que está desatualizado, nunca maquiá-lo de dado atual.
 * @param {string} [today] YYYY-MM-DD do servidor */
function indicatorsForContas(today = todayISO()) {
  const doc = indicadoresStore.read();
  const keys = ['tr', 'inpc', 'inpc12', 'cdi'];
  const series = Object.fromEntries(keys.map(key => {
    const s = _serieByValidity(doc.series?.[key], today);
    return [key, s ? {
      value: s.value, refDate: s.refDate, available: s.available,
      prevValue: s.prevValue, prevRefDate: s.prevRefDate,
      label: SERIES[key].label, unit: SERIES[key].unit, source: SERIES[key].fonte,
    } : { value: null, refDate: null, available: false, prevValue: null, prevRefDate: null,
      label: SERIES[key].label, unit: SERIES[key].unit, source: SERIES[key].fonte }];
  }));
  return { updatedAt: doc.updatedAt, series };
}

// Campos que descrevem a LEITURA de hoje, não o valor da série: no recorte
// retroativo eles vazariam a data/hora atual para o relatório de um mês antigo
// (referência, "próximo Copom", carimbo de alerta).
const VOLATILE_SERIE_KEYS = new Set([
  'readAt', 'firstSeen', 'nextEvent', 'nextUpdate', 'staleAfter', 'historyAt',
  'alertRef', 'alertFrom', 'alertRefDate',
]);

/** Recorta uma série no último ponto do histórico até `isoDate` (inclusive).
 * `prevValue` vem do ponto anterior, como a leitura daquele fechamento teria.
 * Sem ponto no intervalo, a série fica indisponível e some do e-mail.
 * @param {IndicadorSerie} serie @param {string} isoDate @returns {IndicadorSerie} */
function _serieAsOf(serie, isoDate) {
  const base = /** @type {IndicadorSerie} */ (Object.fromEntries(
    Object.entries(serie || {}).filter(([key]) => !VOLATILE_SERIE_KEYS.has(key)),
  ));
  const points = (serie?.history || [])
    .filter(point => typeof point?.refDate === 'string' && point.refDate <= isoDate);
  const last = points.at(-1);
  if (!last) {
    return { ...base, value: null, refDate: null, prevValue: null, prevRefDate: null, since: null, history: [], available: false };
  }
  const prev = points.at(-2) ?? null;
  return {
    ...base,
    value: last.value,
    refDate: last.refDate,
    prevValue: prev ? prev.value : null,
    prevRefDate: prev ? prev.refDate : null,
    since: null,
    history: points.slice(-HISTORY_POINTS),
    // O e-mail mensal compara a variação da competência: `firstSeen` igual à
    // referência faz a leitura recortada valer como "a do fechamento".
    firstSeen: last.refDate,
    available: true,
  };
}

/** Documento de indicadores como estava no fechamento de `isoDate` — o
 * histórico mensal de cada série reconstrói valor, anterior e referência.
 * @param {IndicadoresDocument} document @param {string} isoDate @returns {IndicadoresDocument} */
function indicatorsAsOf(document, isoDate) {
  const series = Object.fromEntries(
    Object.entries(document?.series || {}).map(([key, serie]) => [key, _serieAsOf(serie, isoDate)]),
  );
  return { ...document, series };
}

/** Leitura para o executivo retroativo: nada posterior ao último dia do mês do
 * relatório (month 1-based). Mês fora do histórico deixa a seção ausente.
 * @param {number} year @param {number} month @returns {IndicadoresDocument} */
function readIndicatorsAsOf(year, month) {
  return indicatorsAsOf(indicadoresStore.read(), dates.isoDate(new Date(year, month, 0)));
}

/**
 * PTAX de venda para somar contas em dólar ao patrimônio — a série `dolar` que
 * a página Mercado já baixa, sem outra fonte. Mês corrente (ou sem `month`): a
 * última leitura disponível. Mês fechado (`YYYY-MM` anterior ao de `today`): o
 * último ponto do mês, a PTAX do último dia útil. Série indisponível, sem ponto
 * no mês ou valor inválido → `null` (quem chama não soma o USD).
 * @param {{month?: string|null, today?: string, document?: IndicadoresDocument}} [opts]
 * @returns {{value: number, refDate: string}|null}
 */
function dolarPtax({ month = null, today = todayISO(), document = indicadoresStore.read() } = {}) {
  let serie = document?.series?.dolar;
  if (month && month < today.slice(0, 7)) {
    const [y, m] = month.split('-').map(Number);
    serie = serie && _serieAsOf(serie, dates.isoDate(new Date(y, m, 0)));
  }
  if (!serie || serie.available === false) return null;
  const value = serie.value;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || !serie.refDate) return null;
  return { value, refDate: serie.refDate };
}

module.exports = {
  dolarPtax, fetchIndicators, coversCatalog, buildMacroAlerts, buildMercadoData, indicatorsForContas,
  readIndicators: () => indicadoresStore.read(),
  readIndicatorsAsOf, indicatorsAsOf,
  validity, _rolling12, _monthEnd, _collect, _fetchSeries, _fetchInpcPair, INFLATION_CEILING, DOLAR_ALERT_PCT, SELIC_ALERT_DAYS,
};
