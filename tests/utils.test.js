'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { instantBackoff } = require('./_timers.js');

const {
  overdraftTier,
  overdraftChanges,
  formatAmount,
  isUSDAccount,
  totalNetWorthBRL,
  historicalTotalNetWorth,
  isTransferGroup,
  transferGroupConfigStatus,
  scheduleDisplayCategory,
  classifyNegativeAccounts,
} = require('../lib/utils.js');
const config = require('../config/config.js');

// ─── overdraftChanges ────────────────────────────────────────────────────────

const conta = (/** @type {string} */ name, /** @type {number} */ balance, /** @type {string} */ tier) => ({ name, balance, tier });

test('overdraftChanges: entrou, saiu, piorou e melhorou de faixa', () => {
  const changes = overdraftChanges(
    [conta('A', -10000, 'atencao'), conta('B', -80000, 'critico'), conta('C', -20000, 'ok')],
    [conta('B', -50000, 'atencao'), conta('C', -40000, 'atencao'), conta('D', -5000, 'ok')],
  );
  assert.deepEqual(changes.map(c => [c.name, c.kind, c.from, c.to]), [
    ['A', 'entrou', null, 'atencao'],
    ['B', 'piorou', 'atencao', 'critico'],
    ['C', 'melhorou', 'atencao', 'ok'],
    ['D', 'saiu', 'ok', null],
  ]);
});

test('overdraftChanges: saldo que variou dentro da mesma faixa não é mudança', () => {
  assert.deepEqual(overdraftChanges([conta('A', -61000, 'atencao')], [conta('A', -45000, 'atencao')]), []);
});

test('overdraftChanges: conta sem limite só entra e sai; listas ausentes valem vazio', () => {
  assert.deepEqual(overdraftChanges([conta('A', -90000, 'unknown')], [conta('A', -1000, 'unknown')]), []);
  assert.deepEqual(overdraftChanges(undefined, undefined), []);
  assert.equal(overdraftChanges([conta('A', -1000, 'unknown')], undefined)[0].kind, 'entrou');
});

// ─── overdraftTier ───────────────────────────────────────────────────────────

test('overdraftTier: sem limite → unknown', () => {
  assert.deepEqual(overdraftTier(-5000, 0),    { tier: 'unknown', pct: null });
  assert.deepEqual(overdraftTier(-5000, null), { tier: 'unknown', pct: null });
});

test('overdraftTier: uso ok (<30%)', () => {
  assert.equal(overdraftTier(-2000, 100000).tier, 'ok');
  assert.equal(overdraftTier(-29999, 100000).tier, 'ok');
});

test('overdraftTier: fronteira exata de 30% → atencao', () => {
  assert.equal(overdraftTier(-30000, 100000).tier, 'atencao');
});

test('overdraftTier: faixa atencao 30–69%', () => {
  assert.equal(overdraftTier(-50000, 100000).tier, 'atencao');
  assert.equal(overdraftTier(-69999, 100000).tier, 'atencao');
});

test('overdraftTier: fronteira exata de 70% → critico', () => {
  assert.equal(overdraftTier(-70000, 100000).tier, 'critico');
});

test('overdraftTier: faixa critico 70–99%', () => {
  assert.equal(overdraftTier(-99999, 100000).tier, 'critico');
});

test('overdraftTier: fronteira exata de 100% → estouro', () => {
  assert.equal(overdraftTier(-100000, 100000).tier, 'estouro');
});

test('overdraftTier: acima do limite → estouro', () => {
  assert.equal(overdraftTier(-120000, 100000).tier, 'estouro');
});

test('overdraftTier: pct calculado corretamente', () => {
  const { pct } = overdraftTier(-50000, 100000);
  assert.equal(pct, 0.5);
});

// ─── formatAmount ────────────────────────────────────────────────────────────

test('formatAmount: BRL positivo tem R$', () => {
  const r = formatAmount(150000);
  assert.ok(r.includes('R$'), `esperado R$ em "${r}"`);
  assert.ok(!r.startsWith('-'));
});

test('formatAmount: BRL negativo preserva sinal', () => {
  const r = formatAmount(-50000);
  assert.ok(r.startsWith('-'), `esperado "-" em "${r}"`);
  assert.ok(r.includes('R$'));
});

test('formatAmount: zero não é negativo', () => {
  const r = formatAmount(0);
  assert.ok(!r.startsWith('-'));
  assert.ok(r.includes('0'));
});

test('formatAmount: USD usa $ em inglês', () => {
  const r = formatAmount(100000, 'USD');
  assert.ok(r.includes('$') && !r.includes('R$'), `esperado $ sem R$ em "${r}"`);
});

test('formatAmount: USD negativo preserva sinal', () => {
  const r = formatAmount(-100000, 'USD');
  assert.ok(r.startsWith('-'));
});

// ─── isUSDAccount ────────────────────────────────────────────────────────────

test('isUSDAccount: sufixo " USD"', () => {
  assert.ok(isUSDAccount('Cartão Dólar USD'));
  assert.ok(isUSDAccount('Conta em Dólar USD'));
  assert.ok(isUSDAccount('Conta USD'));
});

test('isUSDAccount: sufixo "(USD)"', () => {
  assert.ok(isUSDAccount('Conta em Dólar (USD)'));
  assert.ok(isUSDAccount('Conta (USD)'));
});

test('isUSDAccount: case insensitive', () => {
  assert.ok(isUSDAccount('amex usd'));
  assert.ok(isUSDAccount('CONTA usd'));
});

test('isUSDAccount: conta BRL retorna false', () => {
  assert.ok(!isUSDAccount('Conta Corrente'));
  assert.ok(!isUSDAccount('Conta B'));
  assert.ok(!isUSDAccount('USD Conta')); // USD no início, não no fim
  assert.ok(!isUSDAccount(''));
});

test('isUSDAccount: não-string retorna false', () => {
  assert.ok(!isUSDAccount(null));
  assert.ok(!isUSDAccount(undefined));
  // @ts-expect-error testando guarda de tipo em runtime com input propositalmente errado
  assert.ok(!isUSDAccount(42));
});

// ─── totalNetWorthBRL / historicalTotalNetWorth ───────────────────────────────
// Patrimônio TOTAL: bruto (on+off, tudo exceto USD), imóvel e financiamento inclusos.

test('totalNetWorthBRL: soma todas as contas BRL incluindo não-líquidas', () => {
  assert.equal(totalNetWorthBRL({ 'Conta B': 100000, 'Imóvel': 900000, 'Dívida Imóvel': -300000 }), 700000);
});

test('totalNetWorthBRL: exclui contas USD', () => {
  assert.equal(totalNetWorthBRL({ 'Conta B': 100000, 'Conta em Dólar (USD)': 999999 }), 100000);
});

test('totalNetWorthBRL: ignora saldo null/undefined', () => {
  assert.equal(totalNetWorthBRL({ 'Conta B': 100000, Fechada: null }), 100000);
});

test('totalNetWorthBRL: mapa vazio ou ausente → 0', () => {
  assert.equal(totalNetWorthBRL({}), 0);
  assert.equal(totalNetWorthBRL(undefined), 0);
});

test('historicalTotalNetWorth: entrada ausente → null', () => {
  assert.equal(historicalTotalNetWorth(null), null);
  assert.equal(historicalTotalNetWorth(undefined), null);
});

test('historicalTotalNetWorth: formato legado retorna como está', () => {
  assert.equal(historicalTotalNetWorth(114651579), 114651579);
});

test('historicalTotalNetWorth: formato novo soma todos os saldos (inclui não-líquidos)', () => {
  assert.equal(
    historicalTotalNetWorth({ balances: { 'Conta B': 100000, 'Imóvel': 900000, 'Dívida Imóvel': -300000 } }),
    700000,
  );
});

// ─── classifyNegativeAccounts ────────────────────────────────────────────────
// Config sem overdraft/cartão configurados: todo negativo vai para negativeAccounts.

test('classifyNegativeAccounts: contas positivas não aparecem', () => {
  const on  = { a1: { name: 'Conta B', balance: 50000 } };
  const off = {};
  const { negativeAccounts, overdraftAccounts, creditCardAccounts } = classifyNegativeAccounts(on, off);
  assert.equal(negativeAccounts.length, 0);
  assert.equal(overdraftAccounts.length, 0);
  assert.equal(creditCardAccounts.length, 0);
});

test('classifyNegativeAccounts: conta negativa sem config → negativeAccounts', () => {
  // Zera overdraft/credit card/loan no config para isolar o teste
  const origOverdraft   = config.actualBudget.overdraftAccounts;
  const origCreditCards = config.actualBudget.creditCardAccounts;
  const origLoans       = config.actualBudget.loanAccounts;
  config.actualBudget.overdraftAccounts   = [];
  config.actualBudget.creditCardAccounts  = [];
  config.actualBudget.loanAccounts        = [];

  const on  = { a1: { name: 'Conta', balance: -10000 } };
  const off = {};
  const { negativeAccounts } = classifyNegativeAccounts(on, off);
  assert.equal(negativeAccounts.length, 1);
  assert.equal(negativeAccounts[0].name, 'Conta');

  config.actualBudget.overdraftAccounts  = origOverdraft;
  config.actualBudget.creditCardAccounts = origCreditCards;
  config.actualBudget.loanAccounts       = origLoans;
});

test('classifyNegativeAccounts: conta de empréstimo negativa → loanAccounts, não negativeAccounts', () => {
  const origLoans = config.actualBudget.loanAccounts;
  config.actualBudget.loanAccounts = ['Dívida Imóvel'];

  const on  = { a1: { name: 'Dívida Imóvel', balance: -500000 } };
  const off = {};
  const { loanAccounts, negativeAccounts } = classifyNegativeAccounts(on, off);
  assert.equal(loanAccounts.length, 1);
  assert.equal(loanAccounts[0].name, 'Dívida Imóvel');
  assert.equal(negativeAccounts.length, 0, 'empréstimo não deve contar como estouro real');

  config.actualBudget.loanAccounts = origLoans;
});

test('classifyNegativeAccounts: empréstimo não configurado cai em negativeAccounts', () => {
  const origOverdraft   = config.actualBudget.overdraftAccounts;
  const origCreditCards = config.actualBudget.creditCardAccounts;
  const origLoans       = config.actualBudget.loanAccounts;
  config.actualBudget.overdraftAccounts  = [];
  config.actualBudget.creditCardAccounts = [];
  config.actualBudget.loanAccounts       = [];

  const on  = { a1: { name: 'Dívida Imóvel', balance: -500000 } };
  const off = {};
  const { loanAccounts, negativeAccounts } = classifyNegativeAccounts(on, off);
  assert.equal(loanAccounts.length, 0);
  assert.equal(negativeAccounts.length, 1);
  assert.equal(negativeAccounts[0].name, 'Dívida Imóvel');

  config.actualBudget.overdraftAccounts  = origOverdraft;
  config.actualBudget.creditCardAccounts = origCreditCards;
  config.actualBudget.loanAccounts       = origLoans;
});

// ─── classifyNegativeAccounts + financialProfiles (Open Finance) ───────────

/** @returns {ResolvedFinancialProfile} */
function resolvedBank({ contracted = 1000000, used = 500000, unarranged = 0,
  tier = 'ok', origin = 'pluggy-current' } = {}) {
  return {
    actualAccountId: 'cef', kind: 'bank', currency: 'BRL', sourceState: 'current',
    sourceUpdatedAt: '2026-08-24T10:00:00.000Z', creditCard: null,
    overdraft: { contracted, bankContracted: contracted, used, available: Math.max(0, contracted - used),
      unarranged, pct: contracted > 0 ? used / contracted : null,
      tier: /** @type {any} */ (tier),
      usageEstimated: false, origin: /** @type {any} */ (origin) },
  };
}
function comLimiteLegado(name, limit, fn) {
  const beforeAccounts = config.actualBudget.overdraftAccounts;
  const beforeLimits = config.actualBudget.overdraftLimits;
  config.actualBudget.overdraftAccounts = [name];
  config.actualBudget.overdraftLimits = { [name]: limit };
  try { return fn(); }
  finally {
    config.actualBudget.overdraftAccounts = beforeAccounts;
    config.actualBudget.overdraftLimits = beforeLimits;
  }
}

test('classificação usa limite automático por ID e mantém nome vivo', () => {
  const balances = { cef: { name: 'Conta Corrente A renomeada', balance: -800000 } };
  const profiles = new Map([['cef', resolvedBank({ contracted: 1000000, used: 800000 })]]);
  const result = classifyNegativeAccounts(balances, {}, profiles);
  assert.equal(result.overdraftAccounts[0].name, 'Conta Corrente A renomeada');
  assert.equal(result.overdraftAccounts[0].limit, 1000000);
  assert.equal(result.overdraftAccounts[0].origin, 'pluggy-current');
});

test('sem perfil continua usando configuração legada', () => {
  comLimiteLegado('Conta Corrente A', 1000000, () => {
    const result = classifyNegativeAccounts({ cef: { name: 'Conta Corrente A', balance: -500000 } }, {}, new Map());
    assert.equal(result.overdraftAccounts[0].limit, 1000000);
    assert.equal(result.overdraftAccounts[0].origin, 'legacy-fallback');
  });
});

test('unarranged automático classifica como estouro mesmo com saldo dentro do override', () => {
  const profiles = new Map([['cef', resolvedBank({ contracted: 2000000, used: 500000, unarranged: 10000, tier: 'estouro' })]]);
  const result = classifyNegativeAccounts({ cef: { name: 'Conta Corrente A', balance: -500000 } }, {}, profiles);
  assert.equal(result.negativeAccounts[0].tier, 'estouro');
});

test('wiring real resolveFinancialProfiles → classifyNegativeAccounts: saldo do razão estima o uso sem perfil automático', () => {
  // Regressão: resolveFinancialProfiles espera `ledgerBalances` como
  // Record<id, number> (ledgerOverdraftUsed exige typeof === 'number').
  // Passar {id: {name, balance}} — o shape de onBudgetBalances/offBudgetBalances
  // — faz a estimativa por saldo falhar em SILÊNCIO (retorna null), e o tier
  // cai para 'unknown' mesmo com limite legado configurado, porque
  // resolvedOverdraftTier's 'unknown' é string truthy e não ativa o fallback
  // de classifyNegativeAccounts. Este teste usa a MESMA construção que
  // orchestration/pipeline.js's doMonthlyReport faz (extrair .balance antes
  // de montar ledgerBalances) para provar que o caminho real funciona.
  const { resolveFinancialProfiles } = require('../actual/financial-profile.js');
  const onBudgetBalances = { cef: { name: 'Conta Corrente A', balance: -200000 } };
  const origContas = config.actualBudget.contas;
  config.actualBudget.contas = [{ id: 'cef', rotulo: 'Conta Corrente A', papel: 'corrente', chequeEspecial: 1000000 }];
  try {
    /** @type {Record<string, number>} */
    const ledgerBalances = {};
    for (const [id, a] of Object.entries(onBudgetBalances)) ledgerBalances[id] = a.balance;
    const financialProfiles = resolveFinancialProfiles({
      document: { schemaVersion: 1, accounts: {} },
      configuredAccounts: config.actualBudget.contas,
      ledgerBalances,
      now: new Date(),
    });
    const result = classifyNegativeAccounts(onBudgetBalances, {}, financialProfiles);
    assert.notEqual(result.overdraftAccounts[0].tier, 'unknown');
    assert.equal(result.overdraftAccounts[0].tier, 'ok');
    assert.equal(result.overdraftAccounts[0].used, 200000);
    assert.ok(result.overdraftAccounts[0].pct > 0);
  } finally {
    config.actualBudget.contas = origContas;
  }
});

test('empréstimo com perfil resolvido (kind bank, sem cheque especial) continua em loanAccounts', () => {
  // resolveFinancialProfile SEMPRE devolve um objeto `overdraft` não-nulo para
  // contas kind='bank' (empréstimo incluso) — sem contracted != null como
  // guarda, todo empréstimo cairia em overdraftAccounts com tier 'unknown'.
  const origLoans = config.actualBudget.loanAccounts;
  config.actualBudget.loanAccounts = ['Dívida Imóvel'];
  /** @type {Map<string, ResolvedFinancialProfile>} */
  const profiles = new Map([['loan', {
    actualAccountId: 'loan', kind: 'bank', currency: 'BRL', sourceState: 'unavailable',
    sourceUpdatedAt: null, creditCard: null,
    overdraft: { contracted: null, bankContracted: null, used: 500000, available: null,
      unarranged: null, pct: null, tier: 'unknown', usageEstimated: true, origin: 'unknown' },
  }]]);
  try {
    const result = classifyNegativeAccounts({ loan: { name: 'Dívida Imóvel', balance: -500000 } }, {}, profiles);
    assert.equal(result.loanAccounts.length, 1);
    assert.equal(result.overdraftAccounts.length, 0);
  } finally {
    config.actualBudget.loanAccounts = origLoans;
  }
});

// ─── isTransferGroup (C1) ────────────────────────────────────────────────────

test('isTransferGroup: nome contendo "xfer" → true', () => {
  assert.ok(isTransferGroup('Xfers'));
  assert.ok(isTransferGroup('🔄 Xfers'));
  assert.ok(isTransferGroup('xfer interno'));
});

test('isTransferGroup: nome normal → false', () => {
  assert.ok(!isTransferGroup('Moradia'));
  assert.ok(!isTransferGroup('Alimentação'));
  assert.ok(!isTransferGroup(null));
  assert.ok(!isTransferGroup(undefined));
});

// ─── scheduleDisplayCategory ─────────────────────────────────────────────────

test('scheduleDisplayCategory: aporte configurado aparece; o resto do grupo técnico não', () => {
  const aportes = new Set(['c-res', 'c-inv']);
  const ids = { '🐷 Reserva': 'c-res', '📈 Investimentos': 'c-inv' };
  const row = (category, group) => ({ category, group, catId: ids[category] ?? 'c-outra' });
  assert.equal(scheduleDisplayCategory(row('🏠 Aluguel', '🏠 Moradia'), aportes), '🏠 Aluguel');
  assert.equal(scheduleDisplayCategory(row('🐷 Reserva', '🔄 Xfers'), aportes), '🐷 Reserva');
  assert.equal(scheduleDisplayCategory(row('📈 Investimentos', '🔄 Xfers'), aportes), '📈 Investimentos');
  assert.equal(scheduleDisplayCategory(row('📥 Empréstimos', '🔄 Xfers'), aportes), null);
  assert.equal(scheduleDisplayCategory(
    { category: '🐷 Reserva', group: '🔄 Xfers', categoryId: 'c-homonima' }, aportes), null);
});

test('scheduleDisplayCategory: sem categoria ou sem aporte configurado', () => {
  assert.equal(scheduleDisplayCategory({ category: null, group: null }, new Set(['🐷 Reserva'])), null);
  assert.equal(scheduleDisplayCategory({ category: '', group: '🏠 Moradia' }, new Set()), null);
  assert.equal(scheduleDisplayCategory({ category: '🐷 Reserva', group: '🔄 Xfers' }, new Set()), null);
  assert.equal(scheduleDisplayCategory({ category: '🏠 Aluguel', group: null }, new Set()), '🏠 Aluguel');
});


// --- isTransientNetworkError ---
// Rede fora do ar não é bug: o daemon saía com exit(1) e o systemd reiniciava em
// loop até o crash storm guard desligar os ticks (apagão de 03–04/08).

test('isTransientNetworkError: reconhece códigos de rede', () => {
  const { isTransientNetworkError } = require('../lib/utils.js');
  for (const code of ['EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET']) {
    assert.ok(isTransientNetworkError(Object.assign(new Error('x'), { code })), code);
  }
});

test('isTransientNetworkError: reconhece network-failure do SDK do Actual', () => {
  const { isTransientNetworkError } = require('../lib/utils.js');
  assert.ok(isTransientNetworkError(new Error('Authentication failed: network-failure')));
});

test('isTransientNetworkError: reconhece código embutido na mensagem', () => {
  const { isTransientNetworkError } = require('../lib/utils.js');
  assert.ok(isTransientNetworkError(new Error('getaddrinfo EAI_AGAIN api.pushover.net')));
});

test('isTransientNetworkError: erro real de código não é transitório', () => {
  const { isTransientNetworkError } = require('../lib/utils.js');
  assert.equal(isTransientNetworkError(new TypeError('x is not a function')), false);
  assert.equal(isTransientNetworkError(new Error('budget não encontrado')), false);
  assert.equal(isTransientNetworkError(null), false);
});

// --- request: timeout e close prematuro (I5) ---
// O timeout do socket gerava erro SEM code: TRANSIENT_NET_CODES.has(e.code)
// era has(undefined) → false, e um hang morria de primeira enquanto reset de
// TCP retentava. E 'error' no response sem listener virava uncaughtException
// no daemon (proxy caindo no meio do body).

test('request: timeout vira ETIMEDOUT e retenta 2× antes de falhar', async t => {
  const delays = instantBackoff(t);
  const http = require('node:http');
  const { request, getHttpRetryCount } = require('../lib/utils.js');
  let connections = 0;
  const server = http.createServer(() => { connections++; });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const port = /** @type {any} */ (server.address()).port;
  const retriesBefore = getHttpRetryCount();
  try {
    await assert.rejects(
      request(`http://127.0.0.1:${port}/`, { timeoutMs: 300 }),
      e => /** @type {any} */ (e).code === 'ETIMEDOUT',
    );
    assert.equal(connections, 3, 'inicial + 2 retries');
    assert.equal(getHttpRetryCount() - retriesBefore, 2);
    assert.deepEqual(delays, [2000, 4000], 'backoff 2s + 4s entre tentativas');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('request: noRetry faz uma tentativa só, sem backoff', async t => {
  const delays = instantBackoff(t);
  const http = require('node:http');
  const { request } = require('../lib/utils.js');
  let connections = 0;
  const server = http.createServer(() => { connections++; });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const port = /** @type {any} */ (server.address()).port;
  try {
    await assert.rejects(
      request(`http://127.0.0.1:${port}/`, { timeoutMs: 300, noRetry: true }),
      e => /** @type {any} */ (e).code === 'ETIMEDOUT',
    );
    assert.equal(connections, 1);
    assert.deepEqual(delays, []);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('request: noRetryTimeout faz uma tentativa só no timeout', async t => {
  const delays = instantBackoff(t);
  const http = require('node:http');
  const { request } = require('../lib/utils.js');
  let connections = 0;
  const server = http.createServer(() => { connections++; });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const port = /** @type {any} */ (server.address()).port;
  try {
    await assert.rejects(
      request(`http://127.0.0.1:${port}/`, { timeoutMs: 300, noRetryTimeout: true }),
      e => /** @type {any} */ (e).code === 'ETIMEDOUT',
    );
    assert.equal(connections, 1);
    assert.deepEqual(delays, []);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('request: noRetryTimeout não impede nova tentativa após ECONNRESET', async t => {
  const delays = instantBackoff(t);
  const http = require('node:http');
  const { request } = require('../lib/utils.js');
  let connections = 0;
  const server = http.createServer((req, res) => {
    if (++connections === 1) { req.socket.destroy(); return; }
    res.end('ok');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const port = /** @type {any} */ (server.address()).port;
  try {
    const res = await request(`http://127.0.0.1:${port}/`, { timeoutMs: 1000, noRetryTimeout: true });
    assert.equal(res.status, 200);
    assert.equal(connections, 2);
    assert.deepEqual(delays, [2000]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('request: deadline — reset tardio não ganha nova tentativa e devolve o erro', async t => {
  const delays = instantBackoff(t);
  const http = require('node:http');
  const { request } = require('../lib/utils.js');
  let connections = 0;
  const server = http.createServer(req => { connections++; setTimeout(() => req.socket.destroy(), 600); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const port = /** @type {any} */ (server.address()).port;
  const started = Date.now();
  const deadline = started + 1000;
  try {
    await assert.rejects(
      request(`http://127.0.0.1:${port}/`, { timeoutMs: 5000, deadline }),
      e => /** @type {any} */ (e).code === 'ECONNRESET',
    );
    // Sobram ~400 ms: a espera de 2 s da nova tentativa não cabe.
    assert.equal(connections, 1);
    assert.deepEqual(delays, []);
    assert.ok(Date.now() - started <= 1000 + 200, 'total dentro do prazo');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('request: deadline — a nova tentativa usa só o saldo como tempo limite', async t => {
  instantBackoff(t);
  const http = require('node:http');
  const { request } = require('../lib/utils.js');
  let connections = 0;
  const server = http.createServer(req => { if (++connections === 1) req.socket.destroy(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const port = /** @type {any} */ (server.address()).port;
  const started = Date.now();
  try {
    await assert.rejects(
      request(`http://127.0.0.1:${port}/`, { timeoutMs: 5000, deadline: started + 2500 }),
      e => /** @type {any} */ (e).code === 'ETIMEDOUT',
    );
    assert.equal(connections, 2);
    assert.ok(Date.now() - started <= 2500 + 300, 'tentativa limitada ao saldo, não aos 5 s');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('request: deadline — reset rápido seguido de sucesso funciona', async t => {
  const delays = instantBackoff(t);
  const http = require('node:http');
  const { request } = require('../lib/utils.js');
  let connections = 0;
  const server = http.createServer((req, res) => {
    if (++connections === 1) { req.socket.destroy(); return; }
    res.end('ok');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const port = /** @type {any} */ (server.address()).port;
  try {
    const res = await request(`http://127.0.0.1:${port}/`, { timeoutMs: 5000, deadline: Date.now() + 60_000 });
    assert.equal(res.status, 200);
    assert.equal(connections, 2);
    assert.deepEqual(delays, [2000]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('request: deadline — chunks contínuos não estendem o prazo total', async () => {
  const http = require('node:http');
  const { request } = require('../lib/utils.js');
  let connections = 0;
  let closed = false;
  const server = http.createServer((req, res) => {
    connections++;
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    const chunks = setInterval(() => res.write('a'), 40);
    res.on('close', () => { closed = true; clearInterval(chunks); });
    // Sem o prazo absoluto, a resposta termina em 700 ms e "vence" o deadline.
    setTimeout(() => { clearInterval(chunks); res.end(); }, 700);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const port = /** @type {any} */ (server.address()).port;
  const started = Date.now();
  try {
    await assert.rejects(
      request(`http://127.0.0.1:${port}/`, { timeoutMs: 5000, deadline: started + 150 }),
      e => /** @type {any} */ (e).code === 'ETIMEDOUT',
    );
    assert.equal(connections, 1, 'sem nova tentativa: o prazo já acabou');
    assert.ok(Date.now() - started <= 150 + 200, 'total dentro do prazo, apesar dos chunks');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(closed, true, 'a requisição ativa é destruída no prazo');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('request: deadline — nova tentativa com chunks contínuos também respeita o prazo', async () => {
  const http = require('node:http');
  const { request } = require('../lib/utils.js');
  let connections = 0;
  const server = http.createServer((req, res) => {
    if (++connections === 1) { req.socket.destroy(); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    const chunks = setInterval(() => res.write('a'), 40);
    res.on('close', () => clearInterval(chunks));
    // Sem o prazo absoluto, a nova tentativa só termina em 3 s (inatividade
    // nunca vence com chunks a cada 40 ms).
    setTimeout(() => { clearInterval(chunks); res.end(); }, 3000);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const port = /** @type {any} */ (server.address()).port;
  const started = Date.now();
  try {
    await assert.rejects(
      request(`http://127.0.0.1:${port}/`, { timeoutMs: 5000, deadline: started + 2300 }),
      e => /** @type {any} */ (e).code === 'ETIMEDOUT',
    );
    assert.equal(connections, 2, 'a nova tentativa ocorreu e também foi limitada');
    assert.ok(Date.now() - started <= 2300 + 300, 'prazo total vale para a chamada inteira');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('request: deadline — timer do prazo é limpo quando a resposta conclui', async () => {
  const http = require('node:http');
  const { request } = require('../lib/utils.js');
  let closed = false;
  let socket = null;
  const server = http.createServer((req, res) => {
    socket = req.socket;
    req.socket.on('close', () => { closed = true; });
    res.end('ok');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const port = /** @type {any} */ (server.address()).port;
  try {
    const res = await request(`http://127.0.0.1:${port}/`, { timeoutMs: 5000, deadline: Date.now() + 150 });
    assert.equal(res.status, 200);
    assert.equal(res.body, 'ok');
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.ok(socket);
    assert.equal(closed, false, 'o timer não destrói uma conexão já concluída');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('request: close prematuro no meio do corpo rejeita (e retenta), sem uncaughtException', async t => {
  instantBackoff(t);
  const http = require('node:http');
  const { request, getHttpRetryCount } = require('../lib/utils.js');
  let connections = 0;
  const server = http.createServer((req, res) => {
    connections++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{"parcial": ');
    // Delay garante que o client RECEBE headers + corpo parcial antes do
    // socket morrer — só nesse caso o erro sai em `res` (não em `req`), que
    // no código antigo não tinha listener de error.
    setTimeout(() => res.socket.destroy(new Error('boom')), 100);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const port = /** @type {any} */ (server.address()).port;
  const retriesBefore = getHttpRetryCount();
  try {
    await assert.rejects(
      request(`http://127.0.0.1:${port}/`),
      (e) => {
        const err = /** @type {any} */ (e);
        return err.code === 'ECONNRESET' || /socket hang up/i.test(err.message);
      },
    );
    assert.equal(connections, 3, 'o erro do corpo segue o caminho de retry');
    assert.equal(getHttpRetryCount() - retriesBefore, 2);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

// ─── prefixo de prioridade do journal ───────────────────────────────────────

test('isJournalFd: só com JOURNAL_STREAM conferindo dev:ino do fd', () => {
  const { isJournalFd } = require('../lib/utils.js');
  const fstat = () => ({ dev: 24, ino: 9001 });
  assert.equal(isJournalFd(2, { JOURNAL_STREAM: '24:9001' }, fstat), true);
  assert.equal(isJournalFd(2, {}, fstat), false);
  assert.equal(isJournalFd(2, { JOURNAL_STREAM: '24:9002' }, fstat), false);
  assert.equal(isJournalFd(2, { JOURNAL_STREAM: 'lixo' }, fstat), false);
  assert.equal(isJournalFd(2, { JOURNAL_STREAM: '24:9001' }, () => { throw new Error('EBADF'); }), false);
});

test('warn/out/log: prefixo por linha no journal, texto intacto fora dele', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  // Diretório próprio: carregar lib/utils.js no filho abre
  // <ACTUALPLUS_CACHE_DIR>/actualplus.sqlite. No tmpdir compartilhado o teste
  // herdava o banco deixado por outra execução/branch (esquema mais novo gera um
  // aviso extra e a saída comparada deixa de bater). O mkdtemp isola o teste e o
  // rmSync no fim não deixa lixo.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-journal-'));
  const script = `
    const u = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'utils.js'))});
    u.warn('a\\nb'); u.out('METRIC:x'); u.log('oi');`;
  const { spawnSync } = require('child_process');
  const arq = path.join(dir, `jrn-${process.pid}.txt`);
  const rodar = (/** @type {number} */ deltaIno) => {
    const fd = fs.openSync(arq, 'w');
    const st = fs.fstatSync(fd);
    try {
      spawnSync(process.execPath, ['-e', script], {
        env: { ...process.env, JOURNAL_STREAM: `${st.dev}:${st.ino + deltaIno}`, ACTUALPLUS_CACHE_DIR: dir },
        stdio: ['ignore', fd, fd], cwd: dir,
      });
    } finally { fs.closeSync(fd); }
    return fs.readFileSync(arq, 'utf8');
  };
  try {
    assert.equal(rodar(0), '<4>a\n<4>b\n<7>METRIC:x\noi\n');
    assert.equal(rodar(1), 'a\nb\nMETRIC:x\noi\n');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('nenhum teste aponta ACTUALPLUS_CACHE_DIR para o tmpdir compartilhado', () => {
  const fs = require('fs');
  const path = require('path');
  // Regressão do teste de prefixo: o cache do filho é <ACTUALPLUS_CACHE_DIR> e
  // lib/db.js cria/abre actualplus.sqlite ali. Apontar para o tmpdir puro faz o
  // teste depender do que outra execução/branch deixou (esquema mais novo). Cada
  // teste deve usar mkdtemp ou um subdiretório próprio.
  const tmpExpr = String.raw`(?:require\(['"](?:node:)?os['"]\)|os)\.tmpdir\(\)`;
  /** @type {string[]} */
  const problemas = [];
  for (const nome of fs.readdirSync(__dirname)) {
    if (!nome.endsWith('.js')) continue;
    const texto = fs.readFileSync(path.join(__dirname, nome), 'utf8');
    // Variáveis que recebem o tmpdir puro; usá-las como cache repete o bug.
    const diretos = new Set();
    const declaracao = new RegExp(
      String.raw`(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*${tmpExpr}\s*;`, 'g');
    for (const m of texto.matchAll(declaracao)) diretos.add(/** @type {string} */ (m[1]));
    for (const [i, linha] of texto.split('\n').entries()) {
      if (!linha.includes('ACTUALPLUS_CACHE_DIR') || /^\s*(?:\/\/|\*)/.test(linha)) continue;
      const capturado = /ACTUALPLUS_CACHE_DIR['"]?\s*[:=]\s*(.+)$/.exec(linha);
      if (!capturado) continue;
      const valor = capturado[1].replace(/\/\/.*$/, '').trim().replace(/[\s,;}]+$/, '');
      const ehTmp = new RegExp(`^(?:${tmpExpr}|['"]/tmp['"])$`).test(valor);
      if (valor && (ehTmp || diretos.has(valor))) problemas.push(`${nome}:${i + 1}: ${linha.trim()}`);
    }
  }
  assert.deepEqual(problemas, [], `cache no tmpdir compartilhado:\n${problemas.join('\n')}`);
});

test('withJournalPrefix: cada linha leva o prefixo', () => {
  const { withJournalPrefix } = require('../lib/utils.js');
  assert.equal(withJournalPrefix('x\ny\nz', '<4>'), '<4>x\n<4>y\n<4>z');
});

test('totalNetWorthBRL: USD entra convertido, com o sinal, só quando há cotação', () => {
  const saldos = { 'Conta B': 100000, 'Conta em Dólar (USD)': -20000 };
  assert.equal(totalNetWorthBRL(saldos), 100000);
  assert.equal(totalNetWorthBRL(saldos, null), 100000);
  assert.equal(totalNetWorthBRL(saldos, 5), 0);
  assert.equal(totalNetWorthBRL({ 'Conta B': 100000, 'Conta em Dólar (USD)': 20000 }, 5), 200000);
});

test('historicalTotalNetWorth: entrada com `usd` soma convertido; entrada antiga não muda', () => {
  assert.equal(historicalTotalNetWorth({ balances: { 'Conta B': 100000 }, usd: { balance: -20000, ptax: 5 } }), 0);
  assert.equal(historicalTotalNetWorth({ balances: { 'Conta B': 100000 } }), 100000);
  assert.equal(historicalTotalNetWorth({ balances: { 'Conta B': 100000 }, usd: { balance: -20000, ptax: NaN } }), 100000);
});

// ─── toCents ──────────────────────────────────────────────────────────────────

test('toCents: reais em centavos inteiros; inválido e negativo viram null por padrão', () => {
  const { toCents } = require('../lib/utils.js');
  assert.equal(toCents(10.5), 1050);
  assert.equal(toCents(0), 0);
  assert.equal(toCents(0.29), 29);
  assert.equal(toCents(1.005), 100);
  assert.equal(toCents(-1), null);
  for (const bad of ['10', null, undefined, NaN, Infinity, {}, true]) assert.equal(toCents(bad), null, String(bad));
  assert.equal(toCents(1e300), null);
});

test('toCents {negative:true}: aceita negativo e mantém o resto da validação', () => {
  const { toCents } = require('../lib/utils.js');
  assert.equal(toCents(-12.34, { negative: true }), -1234);
  assert.equal(toCents(NaN, { negative: true }), null);
  assert.equal(toCents(-1e300, { negative: true }), null);
});

test('toCents {strict}: ausente é null, inválido ou negativo lança o erro pedido', () => {
  const { toCents } = require('../lib/utils.js');
  assert.equal(toCents(null, { strict: true }), null);
  assert.equal(toCents(undefined, { strict: 'X' }), null);
  assert.equal(toCents(5.25, { strict: 'X' }), 525);
  assert.equal(toCents(0, { strict: 'X' }), 0);
  for (const bad of [-1, '5', NaN, Infinity, 1e300]) assert.throws(() => toCents(bad, { strict: 'X' }), { message: 'X' }, String(bad));
  assert.throws(() => toCents('5', { strict: true }), { message: 'INVALID_AMOUNT' });
});

// ─── transferGroupConfigStatus ───────────────────────────────────────────────

test('transferGroupConfigStatus: lista vazia é desligamento intencional, não erro', () => {
  assert.deepEqual(transferGroupConfigStatus(['🔄 Xfers'], []), {
    configured: [], disabled: true, matched: false, issue: 'disabled',
  });
});

test('transferGroupConfigStatus: padrão configurado que casa com grupo vivo está ok', () => {
  assert.deepEqual(transferGroupConfigStatus(['📈 Investimentos', '🔄 Xfers'], ['xfer']), {
    configured: ['xfer'], disabled: false, matched: true, issue: null,
  });
});

test('transferGroupConfigStatus: grupo renomeado sem atualizar o padrão é detectado', () => {
  // O nome vivo deixou de conter "xfer": a proteção por nome não vale mais e o
  // consumo precisa avisar em vez de tratar transferência como receita/despesa.
  assert.deepEqual(transferGroupConfigStatus(['🔄 Transferências', 'Casa'], ['xfer']), {
    configured: ['xfer'], disabled: false, matched: false, issue: 'unmatched',
  });
});

test('transferGroupConfigStatus: padrões vazios/inválidos são ignorados e não fingem casar', () => {
  assert.deepEqual(transferGroupConfigStatus(['🔄 Xfers'], ['', null, '  ']), {
    configured: [], disabled: true, matched: false, issue: 'disabled',
  });
});
