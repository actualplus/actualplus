// @ts-check
'use strict';
require('./_setup');
/**
 * Garante que actual/index.js re-exporta todos os símbolos públicos dos
 * submódulos. Roda sem env vars (análise estática de source).
 *
 * Como adicionar uma exclusão intencional:
 *   INTENTIONALLY_INTERNAL.add('nomeDaFuncao');  // + comentário explicando por quê
 */

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { readFileSync } = require('node:fs');

// ─── Símbolos públicos usados apenas dentro de actual/ como primitivas
// internas, não precisam de exposição via facade.
const INTENTIONALLY_INTERNAL = new Set([
  'purchaseKey', // identidade imutável interna do parcelamento
  'buildInstallmentIndex', // índice puro compartilhado por leitores e testes
  'readInstallmentRows', // leitura SQLite usada somente pelos leitores de parcelas
  'withInstallments', // enriquecimento interno das projeções de transações
  'resolveInstallmentEdit', // revalidação interna do adaptador de escrita
  'summarizeFutureInstallments', // núcleo puro; facade publica fetchFutureInstallments
  'installmentError', // mensagens de erro compartilhadas pelo adaptador
  'planCategoryEdits', // planejamento puro da revisão manual
  'fetchCategoryEditPlan', // leitura interna usada pelo SDK
  'CHANGE_MIN', // limiar de reajuste usado direto por holerite-raio-x.js
  'LEGACY_PENSION_BASE', // hash da chave legada do holerite; só os testes o substituem
  'fetchSchedules',     // primitiva usada por insights.js e budget.js diretamente
  'fetchTransactions',  // primitiva usada por insights.js e budget.js diretamente
  'getVerbose',         // helper de debug consumido por budget.js internamente
  'median',             // helper puro de forecast.js; só usado por tools/ e tests/
  'scheduleCategory',   // helper puro de forecast.js; só usado por tools/ e tests/
  'expandSchedule',     // helper puro de forecast.js; só usado por tools/ e tests/
  'MONTH_ABR',          // constante de forecast.js; só usada por tools/ e tests/
  'computeForecastDivergences', // helper puro de forecast.js; consumido por _compute e tests/
  'SAFE_TXN',           // primitiva SQL de db.js; consumida via require('./db.js') pelos demais submódulos
  'withDb',             // primitiva de conexão de db.js; idem
  'findBudgetDbPath',   // primitiva de db.js; idem
  'invalidateBudgetDbPathCache', // invalidação interna de db.js; chamada por sdk.js ao limpar o orçamento
  'NON_MERCHANT_NOTES_PATTERNS', // primitiva de db.js; consumida via require('./db.js') por payee-enrich.js
  'isNonMerchantNotes', // idem
  'CARD_PAYMENT_NOTES_PATTERNS', // primitiva de db.js; consumida via require('./db.js') por insights.js
  'isCardPaymentNotes', // idem
  'getDryRun',          // helper de debug consumido por payee-enrich.js internamente (par de getVerbose)
  'createFinancialProfileStore', // factory injetável só para testes; a facade publica a instância padrão
  'createConsentHealthStore', // factory injetável só para testes; a facade publica a instância padrão
  'createBillsStore', // factory injetável só para testes; a facade publica a instância padrão
  'createLoansStore', // factory injetável só para testes; a facade publica a instância padrão
  'createInstallmentsStore', // factory injetável só para testes; a facade publica a instância padrão
  'loadInstallmentContext', // leitura dos caches usada só pelos leitores de parcelas
  'installmentStamp', // marca de cache do índice de parcelas, usada só por insights.js
  'createInvestmentsStore', // factory injetável só para testes; a facade publica a instância padrão
  'emptyDocument', // fixture/normalizador do store, sem consumidor de aplicação
  'mergeFinancialProfileBatch', // merge puro usado pelo pipeline/dry-run; não é API de domínio da facade
  'isLegacyTrackingDatabase', // compatibilidade interna da fronteira de tabelas; não é API de domínio
  'recordBudgetLoad', // métricas internas; a facade publica apenas publicBudgetObservability
  'recordBudgetFailure', // idem
  'recordReconciliationMismatch', // idem
  'recordDailyBudgetUnavailable', // idem
  'noteBudgetMode', // idem
  'resetBudgetObservability', // idem
  'readWeekendSpending', // consulta injetável para testes; facade expõe fetchWeekendSpending
  'weekendWindow', // calendário puro usado por fixtures e pela consulta semanal
  'readMoneyCost', // consulta injetável para testes; facade expõe fetchMoneyCost
  'COMPONENTS', // ordem e rótulo dos componentes do custo do dinheiro; consumido pela fixture de screenshot
  'PLUGGY_COST', // allowlist exata de categorias da Pluggy; exportada para teste e documentação
  'readPluggyCostRows', // leitor compartilhado com comprometimento.js, que o importa direto
  'readDebtService', // consulta injetável para testes; facade expõe fetchDebtService
  'BCB_REFERENCE', // referência nacional citada no payload; exportada para teste
  'LOOKBACK_DAYS', // janela do último pagamento ligado; exportada para teste e documentação
  'readRecurring', // consulta injetável para testes; facade expõe fetchRecurring
  'detectRecurring', // núcleo puro das séries; consumido por readRecurring e tests/
  'readRecurringEvidence', // consulta injetável para testes; facade expõe fetchRecurringEvidence
  'detectRecurringEvidence', // núcleo puro com identidade; consumido pela fixture MCP e tests/
  'RECURRING_RULES', // regras do detector; consumidas pela ferramenta MCP recorrentes_evidencia
  'recurringKey', // normalização da chave do favorecido; consumida por tests/
  'readOutliers', // consulta injetável para testes; facade expõe fetchOutliers
  'detectOutliers', // núcleo puro da régua de mediana; consumido por readOutliers e tests/
  'guiltFreeCategories', // universo de gasto livre; consumido por weekend-spending.js e dias-sem-gasto.js
  'readSpendFreeDays', // consulta injetável para testes; facade expõe fetchSpendFreeDays
  'summarizeSpendDays', // núcleo puro das contagens e sequências; consumido por tests/
  'buildDestinationLadder', // núcleo puro da escada; consumido pela fixture de screenshot e tests/
  '_overdrafts', // medição por conta exercitada com SQLite em tests/
  'measuredOverdraftRate', // taxa medida do cheque especial; núcleo puro testado em tests/
  'annualFromMonthly', // conversão de taxa; consumida pela fixture de screenshot
  'costlyThreshold', // teto de dívida cara; núcleo puro testado em tests/
  'RESERVE_INCOME_TAX', // IR da Reserva na comparação; exportado para fixture e teste
  'NATURES', 'PAYSLIP_TYPES', 'PayslipError', 'validatePayslip', 'checkPayslip', 'resolveNatures', 'eligibleLoans', // núcleo do import (daemon/holerite.js)
  'createPayslipStore', 'payslipStore', 'payrollSavings', 'payrollSavingsFor', 'latestSummary', 'employerPayslipTypes', // consumidores internos de actual/ e daemon/
  'payrollLoanInstallments', 'balanceDivergences', 'balanceDate', 'previewPayslip', 'applyPayslip', // idem; a facade publica só a API de leitura
  'monthlyInss', 'monthlyIrrf', // IRRF/INSS mensais separados: testes e `monthlyTax`; a facade publica monthlyTax
  'updateNature', 'setBankAccount', // escrita da página Holerite (daemon/holerite.js); fora da API de leitura
  'RATE_WINDOW_MONTHS', // janela da taxa medida; compartilhada com a fixture de screenshot
  'unrecordedPayrollInvestment', // núcleo puro do pilar Investimentos; consumido por insights.js e tests/
  'unrecordedPayrollInvestmentByGroup', // repartição por folha do mesmo núcleo; consumida por insights.js e tests/
  'aporteContributions', // núcleo puro do fluxo de aportes; consumido por fluxo.js e tests/
  'loanChargesFor', // leitura da composição contratual compartilhada pelo plano e por holerite-efeitos.js
  'netContributions', // núcleo puro do resultado após aportes; consumido por big4.js e tests/
]);

// ─── Parsers estáticos ────────────────────────────────────────────────────────

/**
 * Retorna os nomes exportados de um submódulo (shorthand: `{ a, b, c }`).
 * @param {string} file
 * @returns {string[]}
 */
function parseSubmoduleExports(file) {
  const src = readFileSync(file, 'utf8');
  const block = src.match(/module\.exports\s*=\s*\{([^}]+)\}/s)?.[1] ?? '';
  // Strip comments before extracting identifiers
  const cleaned = block
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*/g, '');
  return (cleaned.match(/\b([a-zA-Z_]\w*)\b/g) ?? [])
    .filter(w => w !== 'exports' && w !== 'module');
}

/**
 * Retorna as CHAVES re-exportadas por actual/index.js (formato `key: mod.val`).
 * @param {string} file
 * @returns {string[]}
 */
function parseFacadeKeys(file) {
  const src = readFileSync(file, 'utf8');
  const block = src.match(/module\.exports\s*=\s*\{([^}]+)\}/s)?.[1] ?? '';
  return (block.match(/^\s+(\w+)\s*:/gm) ?? []).map(s => s.trim().replace(/:.*/, '').trim());
}

/**
 * Retorna os pares `{ key, submodule, symbol }` declarados na facade.
 * Ex.: `configure: sdk.configure` → { key:'configure', sub:'sdk', sym:'configure' }
 * @param {string} file
 * @returns {Array<{key:string, sub:string, sym:string}>}
 */
function parseFacadeMappings(file) {
  const src = readFileSync(file, 'utf8');
  const block = src.match(/module\.exports\s*=\s*\{([^}]+)\}/s)?.[1] ?? '';
  const result = [];
  for (const m of block.matchAll(/^\s+(\w+)\s*:\s*(\w+)\.(\w+)/gm)) {
    result.push({ key: m[1], sub: m[2], sym: m[3] });
  }
  return result;
}

// ─── Fixture ──────────────────────────────────────────────────────────────────

const SUBMODULES = {
  holerite:  'actual/holerite.js',
  irpf:      'actual/irpf.js',
  parcelas: 'actual/parcelas.js',
  sdk:       'actual/sdk.js',
  budget:    'actual/budget.js',
  big4:      'actual/big4.js',
  reports:   'actual/reports.js',
  emailRaise: 'actual/email-raise.js',
  insights:  'actual/insights.js',
  historico: 'actual/historico.js',
  forecast:  'actual/forecast.js',
  version:   'actual/version.js',
  db:        'actual/db.js',
  transfers: 'actual/transfers.js',
  payeeEnrich: 'actual/payee-enrich.js',
  plano:    'actual/plano.js',
  aportes:  'actual/aportes.js',
  accountsCheck: 'actual/accounts-check.js',
  balanceCheck: 'actual/balance-check.js',
  creditoCurtoPrazo: 'actual/credito-curto-prazo.js',
  financialProfile: 'actual/financial-profile.js',
  financialProfileStore: 'actual/financial-profile-store.js',
  accountInventory: 'actual/account-inventory.js',
  consentHealth: 'actual/consent-health.js',
  consentHealthStore: 'actual/consent-health-store.js',
  balanceCheckStore: 'actual/balance-check-store.js',
  saldoBancario: 'actual/saldo-bancario.js',
  reserva: 'actual/reserva.js',
  bills: 'actual/bills.js',
  billsStore: 'actual/bills-store.js',
  installmentsStore: 'actual/installments-store.js',
  loans: 'actual/loans.js',
  loansStore: 'actual/loans-store.js',
  investments: 'actual/investments.js',
  investmentsStore: 'actual/investments-store.js',
  budgetSemantics: 'actual/budget-semantics.js',
  budgetObservability: 'actual/budget-observability.js',
  concentracao: 'actual/concentracao.js',
  tendencia: 'actual/tendencia.js',
  horizonteLongo: 'actual/horizonte-longo.js',
  weekendSpending: 'actual/weekend-spending.js',
  moneyCost: 'actual/custo-dinheiro.js',
  debtService: 'actual/comprometimento.js',
  recurring: 'actual/recorrencias.js',
  outliers: 'actual/fora-do-padrao.js',
  spendFreeDays: 'actual/dias-sem-gasto.js',
  debtOrReserve: 'actual/divida-ou-reserva.js',
  dividasDesatualizadas: 'actual/dividas-desatualizadas.js',
  dividasCartoes: 'actual/dividas-cartoes.js',
  scheduleActions: 'actual/schedule-occurrences-service.js',
};

const FACADE = 'actual/index.js';

// ─── Testes ───────────────────────────────────────────────────────────────────

test('actual/index.js re-exporta todos os símbolos públicos dos submódulos', () => {
  const facadeKeys = new Set(parseFacadeKeys(FACADE));
  const missing = [];

  for (const [_alias, file] of Object.entries(SUBMODULES)) {
    const exported = parseSubmoduleExports(file);
    for (const sym of exported) {
      if (sym.startsWith('_'))               continue; // privado por convenção
      if (INTENTIONALLY_INTERNAL.has(sym))   continue; // exclusão documentada
      if (!facadeKeys.has(sym)) {
        missing.push(`${sym}  (de ${file})`);
      }
    }
  }

  assert.deepEqual(
    missing, [],
    `Símbolos ausentes em actual/index.js:\n  ${missing.join('\n  ')}\n` +
    'Adicione-os ao module.exports ou a INTENTIONALLY_INTERNAL com comentário.'
  );
});

test('actual/index.js não tem exports fantasma (símbolo não existe no submódulo)', () => {
  const subExports = {};
  for (const [alias, file] of Object.entries(SUBMODULES)) {
    subExports[alias] = new Set(parseSubmoduleExports(file));
  }

  const phantoms = [];
  for (const { key, sub, sym } of parseFacadeMappings(FACADE)) {
    if (!subExports[sub]) {
      phantoms.push(`${key}: alias '${sub}' desconhecido`);
    } else if (!subExports[sub].has(sym)) {
      phantoms.push(`${key}: ${sub}.${sym} não existe em actual/${sub}.js`);
    }
  }

  assert.deepEqual(
    phantoms, [],
    `Exports fantasma em actual/index.js:\n  ${phantoms.join('\n  ')}`
  );
});
