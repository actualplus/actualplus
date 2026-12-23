'use strict';
// @ts-check
// Fatos exibidos ao modelo e verificação da redação: só valem os números que a tela mostra.
const MAX_NARRATIVE = 600;
const MAX_NARRATION_ROWS = 50;
const MONEY_KEYS = new Set(['amount', 'total', 'perDay', 'current', 'previous']);
/** Chaves em reais da memória de cálculo (`livre_ate_salario` e `plano`); o catálogo do Pergunte reaproveita esta lista. */
const REAIS_KEYS = new Set(['valor', 'resultado', 'soma', 'residual']);
const isPlain = value => !!value && typeof value === 'object' && !Array.isArray(value);

const brl = cents => `${cents < 0 ? '-' : ''}R$ ${(Math.abs(cents) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const usd = cents => `${cents < 0 ? '-' : ''}US$ ${(Math.abs(cents) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const percentual = ratio => `${(Number(ratio) * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

/** Valores em reais (memória do `livre_ate_salario`) viram texto na moeda do bloco; `null` segue `null`. */
function reaisFacts(value, key, currency) {
  if (Array.isArray(value)) return value.map(item => reaisFacts(item, key, currency));
  if (isPlain(value)) {
    const moeda = value.moeda === 'USD' ? 'USD' : currency;
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, reaisFacts(item, name, moeda)]));
  }
  if (!REAIS_KEYS.has(key) || !Number.isFinite(value)) return value;
  const cents = Math.round(value * 100);
  return currency === 'USD' ? usd(cents) : brl(cents);
}

/**
 * Fatos entregues à redação: só o que a tela exibe, com valores já formatados pelo servidor.
 * A moeda da linha/bloco manda (`currency: 'USD'`): lançamento de conta em dólar não vira R$
 * na conferência da narrativa.
 */
function narrationFacts(value, key = '', currency = 'BRL') {
  if (Array.isArray(value)) return value.slice(0, MAX_NARRATION_ROWS).map(item => narrationFacts(item, key, currency));
  if (key === 'percent' && Number.isFinite(value)) return percentual(value);
  if (key === 'componentes' && isPlain(value)) return reaisFacts(value, key, currency);
  if (isPlain(value)) {
    const moeda = value.currency === 'USD' ? 'USD' : value.currency === 'BRL' ? 'BRL' : currency;
    return Object.fromEntries(Object.entries(value).filter(([name]) => name !== 'source')
      .map(([name, item]) => [name, narrationFacts(item, name, moeda)]));
  }
  if (!MONEY_KEYS.has(key) || !Number.isSafeInteger(value)) return value;
  return currency === 'USD' ? usd(value) : brl(value);
}

const MONEY = /([-−])?\s*R\$\s*([-−])?(\d[\d.]*(?:,\d+)?)/g;
const moneyValue = match => (match[1] || match[2] ? -1 : 1) * Number(match[3].replace(/\./g, '').replace(',', '.'));
const moneyValues = text => [...String(text).matchAll(MONEY)].map(moneyValue);

/**
 * Tira o sinal só dos valores que são magnitude de gasto (linhas de lançamentos de despesa, gravadas com
 * sinal negativo pelo banco). Valores com direção (variações, saldos, folga, totais líquidos) mantêm o sinal:
 * `magnitudes` guarda os módulos permitidos; `signed`, os valores com direção, que prevalecem em caso de empate.
 */
function unsignedSpending(text, { magnitudes, signed }) {
  return text.replace(MONEY, (match, lead, tail, digits) => {
    const value = moneyValue([match, lead, tail, digits]);
    return value < 0 && magnitudes.has(-value) && !signed.has(value) ? `R$ ${digits}` : match;
  });
}

/**
 * Aceita a redação só se cada valor em R$ for um valor completo dos fatos e cada outro número existir nos fatos ou na pergunta.
 * `ignoreSign`: confere só o módulo; o texto pode dizer "R$ 90,00" de uma despesa que a ferramenta devolveu como -R$ 90,00.
 */
function checkedNarrative(text, facts, question, { ignoreSign = false } = {}) {
  const clean = String(text || '').trim();
  if (!clean || clean.length > MAX_NARRATIVE) return null;
  const json = JSON.stringify(facts);
  const magnitude = value => (ignoreSign ? Math.abs(value) : value);
  const allowed = new Set(moneyValues(json).map(magnitude));
  if (!moneyValues(clean).every(value => allowed.has(magnitude(value)))) return null;
  const source = json.replace(MONEY, ' ') + ' ' + question;
  const rest = clean.replace(MONEY, ' ');
  const pieces = new Set(source.match(/\d+/g));
  const wholes = new Set((source.match(/\d[\d.,]*/g) || []).map(token => token.replace(/\D/g, '')));
  for (const token of rest.match(/\d[\d.,]*/g) || []) {
    const whole = token.replace(/\D/g, '');
    if (!wholes.has(whole) && !token.split(/[.,]/).every(piece => !piece || pieces.has(piece))) return null;
  }
  return clean;
}

module.exports = { REAIS_KEYS, brl, usd, percentual, unsignedSpending, moneyValues, narrationFacts, checkedNarrative, isPlain };
