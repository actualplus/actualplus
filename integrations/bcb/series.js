'use strict';
// @ts-check

// Catálogo único dos indicadores — a FONTE das séries E da apresentação. Nasceu
// só com séries do BCB (daí a pasta); as criptomoedas, da CoinGecko, entram no
// mesmo catálogo para a página e o store terem uma lista só. `label`
// é o rótulo da página; `short` é o do Resumo diário (mais curto, cabe no KPI);
// `unit` é o complemento que acompanha o número (`a.a.`, `a.m.`, `no mês`);
// `money` diz se o valor é dinheiro (aí o símbolo vem do formatador, nunca de
// `unit`). `tipo` diz COMO buscar. `distinct` marca a série que repete a MESMA
// leitura todo dia (a meta Selic no SGS 432): comparar com a linha anterior não
// acusa a troca, então o `prevValue` passa a ser a última leitura DIFERENTE.
//
// `cadencia` diz QUANDO uma leitura nova pode existir — é o que dá validade ao
// cache (`actual/indicadores.js`, `validity`), medido contra o SGS em 07/10/2026:
// - `copom`: a meta só muda na reunião. O SGS 432 lista a meta dia a dia ATÉ o
//   dia da próxima decisão (o valor novo vale do dia seguinte) — a data da
//   reunião vem da própria série.
// - `diaria`: uma leitura por dia útil (PTAX às 13h; CDI e TR com um dia útil de
//   defasagem).
// - `mensal`: a competência seguinte sai no mês `competência + 1 + defasagem`,
//   entre os dias `de` e `ate` (`ate` além do fim do mês cai no mês seguinte).
//   IPCA/INPC (IBGE): ~dia 10 do mês seguinte à competência. Poupança: o
//   rendimento do mês sai no dia 1. Juros médios PF: ~fim do 2º mês seguinte.
//   Rotativo do cartão (SGS 25477, % a.m.): fim do mês seguinte — ago/2026 saiu
//   em 29/09/2026 (conferido em 08/10/2026). É a média das novas operações; o
//   card Dívida ou Reserva a usa quando o banco não informa a taxa do cartão.
// `reserva` é a fonte oficial alternativa quando a principal falha: o SGS 1 é a
// mesma PTAX de venda (conferido valor a valor), servida por outro host do BCB.
//
// Câmbio além do dólar (medido em 13/10/2026): o euro tem série no SGS (21619,
// PTAX de venda). Guarani e peso argentino não estão no SGS nem no serviço
// PTAX do Olinda, que só cota dez moedas — saem do serviço PTAX_Site, o mesmo
// da página de cotações do BCB (`tipo: 'ptaxMoeda'`; `code` é o código BCB da
// moeda, `moeda` o símbolo dela). Uma unidade delas vale
// frações de centavo: `lote` é quantas unidades o valor exibido cota (reais por
// MIL guaranis), e `inverso` é a unidade da leitura ao contrário, que o cartão
// mostra ao ser clicado (guaranis por real).
//
// Criptomoedas (`tipo: 'cripto'`, `id` da CoinGecko): preço de mercado em
// reais, não cotação oficial. Cadência `continua` — o mercado não fecha, então
// não há dia útil; a leitura é a do último tick completo e vale um dia.
const DIARIA = Object.freeze({ tipo: 'diaria' });
const CONTINUA = Object.freeze({ tipo: 'continua' });
const IBGE = Object.freeze({ tipo: 'mensal', defasagem: 1, de: 5, ate: 15 });
const SERIES = Object.freeze({
  dolar:    Object.freeze({ label: 'Dólar PTAX',      short: 'Dólar',    unit: '',        money: true,  tipo: 'ptax',   fonte: 'BCB PTAX', cadencia: DIARIA, reserva: Object.freeze({ tipo: 'sgs', code: 1 }) }),
  euro:     Object.freeze({ label: 'Euro PTAX',       short: 'Euro',     unit: '',        money: true,  tipo: 'sgs',    code: 21619, fonte: 'BCB SGS 21619', cadencia: DIARIA }),
  guarani:  Object.freeze({ label: 'Guarani PTAX',    short: 'Guarani',  unit: 'por mil guaranis', money: true, lote: 1000, inverso: 'guaranis por real', tipo: 'ptaxMoeda', code: 450, moeda: 'PYG', fonte: 'BCB PTAX', cadencia: DIARIA }),
  pesoArgentino: Object.freeze({ label: 'Peso argentino PTAX', short: 'Peso arg.', unit: 'por mil pesos', money: true, lote: 1000, inverso: 'pesos por real', tipo: 'ptaxMoeda', code: 706, moeda: 'ARS', fonte: 'BCB PTAX', cadencia: DIARIA }),
  selic:    Object.freeze({ label: 'Selic (meta)',    short: 'Selic',    unit: 'a.a.',    money: false, distinct: true, tipo: 'sgs',    code: 432,   fonte: 'BCB SGS 432', cadencia: Object.freeze({ tipo: 'copom' }) }),
  cdi:      Object.freeze({ label: 'CDI',             short: 'CDI',      unit: 'a.a.',    money: false, distinct: true, tipo: 'sgs',    code: 4389,  fonte: 'BCB SGS 4389', cadencia: DIARIA }),
  juros:    Object.freeze({ label: 'Juros médios PF', short: 'Juros',    unit: 'a.a.',    money: false, tipo: 'sgs',    code: 29034, fonte: 'BCB SGS 29034', cadencia: Object.freeze({ tipo: 'mensal', defasagem: 2, de: 20, ate: 35 }) }),
  rotativo: Object.freeze({ label: 'Rotativo médio PF', short: 'Rotativo', unit: 'a.m.', money: false, tipo: 'sgs', code: 25477, fonte: 'BCB SGS 25477', cadencia: Object.freeze({ tipo: 'mensal', defasagem: 1, de: 25, ate: 35 }) }),
  poupanca: Object.freeze({ label: 'Poupança',        short: 'Poupança', unit: 'a.m.',    money: false, tipo: 'sgs',    code: 196,   fonte: 'BCB SGS 196', cadencia: Object.freeze({ tipo: 'mensal', defasagem: 0, de: 1, ate: 5 }) }),
  ipca:     Object.freeze({ label: 'IPCA · mensal',   short: 'IPCA mês', unit: 'no mês', money: false, tipo: 'sgs',    code: 433,   fonte: 'IBGE via BCB SGS 433', cadencia: IBGE }),
  ipca12:   Object.freeze({ label: 'IPCA · 12 meses', short: 'IPCA 12m', unit: 'em 12 meses',        money: false, tipo: 'sgs',    code: 13522, fonte: 'BCB SGS 13522', cadencia: IBGE }),
  inpc:     Object.freeze({ label: 'INPC · mensal',   short: 'INPC mês', unit: 'no mês', money: false, tipo: 'sgs',    code: 188,   fonte: 'IBGE via BCB SGS 188', cadencia: IBGE }),
  inpc12:   Object.freeze({ label: 'INPC · 12 meses', short: 'INPC 12m', unit: 'em 12 meses',        money: false, tipo: 'inpc12', code: 188,   fonte: 'IBGE via BCB SGS 188', cadencia: IBGE }),
  tr:       Object.freeze({ label: 'TR',              short: 'TR',       unit: 'no mês',  money: false, tipo: 'sgs',    code: 226,   fonte: 'BCB SGS 226', cadencia: DIARIA }),
  btc:      Object.freeze({ label: 'Bitcoin (BTC)',   short: 'BTC',      unit: '',        money: true,  tipo: 'cripto', id: 'bitcoin',  fonte: 'CoinGecko', cadencia: CONTINUA }),
  eth:      Object.freeze({ label: 'Ethereum (ETH)',  short: 'ETH',      unit: '',        money: true,  tipo: 'cripto', id: 'ethereum', fonte: 'CoinGecko', cadencia: CONTINUA }),
  xmr:      Object.freeze({ label: 'Monero (XMR)',    short: 'XMR',      unit: '',        money: true,  tipo: 'cripto', id: 'monero',   fonte: 'CoinGecko', cadencia: CONTINUA }),
  xrp:      Object.freeze({ label: 'XRP',             short: 'XRP',      unit: '',        money: true,  tipo: 'cripto', id: 'ripple',   fonte: 'CoinGecko', cadencia: CONTINUA }),
});

const SERIES_KEYS = Object.freeze(Object.keys(SERIES));
const CRYPTO_KEYS = Object.freeze(SERIES_KEYS.filter(key => SERIES[key].tipo === 'cripto'));

/** Apresentação por chave, como o frontend precisa (o browser não lê este
 * módulo; o payload leva o catálogo). `cadencia` viaja como o tipo (`diaria`,
 * `mensal`, `copom`, `continua`): é o que diz se a referência é um dia, uma
 * competência ou o horário da leitura.
 * `lote` e `inverso` só existem nas moedas cotadas por mil unidades.
 * @returns {Array<{key:string,label:string,short:string,unit:string,money:boolean,fonte:string,cadencia:string,lote?:number,inverso?:string}>} */
function catalog() {
  return SERIES_KEYS.map(key => {
    const s = SERIES[key];
    return {
      key, label: s.label, short: s.short, unit: s.unit, money: s.money, fonte: s.fonte, cadencia: s.cadencia.tipo,
      ...(s.lote ? { lote: s.lote, inverso: s.inverso } : {}),
    };
  });
}

// Indexador transcrito do contrato de dívida (`contratos-divida.json`) → chave
// de indicador. Só entra o que existe; IGP-M fica fora de propósito.
const INDEXADOR_KEY = Object.freeze({ TR: 'tr', INPC: 'inpc' });

/** @param {string|null|undefined} indexador @returns {string|null} */
function mapDebtIndexer(indexador) {
  if (!indexador) return null;
  return INDEXADOR_KEY[String(indexador).toUpperCase()] ?? null;
}

module.exports = { SERIES, SERIES_KEYS, CRYPTO_KEYS, catalog, INDEXADOR_KEY, mapDebtIndexer };
