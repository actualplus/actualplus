'use strict';
const { writeParameters, baseParameters } = require('./_setup');

/**
 * TESTE-ÂNCORA DA MIGRAÇÃO `.env` → `parameters.json`.
 *
 * A migração trocou a FONTE da configuração sem mudar a FORMA que o resto do
 * código lê (`config.actualBudget.*`, `config.notify.*`, …) — são ~338 pontos de
 * leitura, e mexer nos dois ao mesmo tempo tornaria impossível dizer qual dos
 * dois quebrou algo. Este arquivo prova que a forma não mudou: parte de um
 * `.env` no formato antigo, passa pela ponte de migração e compara o objeto
 * projetado contra os valores que a semântica antiga produzia.
 *
 * Os valores esperados abaixo são o CONTRATO, e estão escritos à mão de
 * propósito. Derivá-los do mesmo código que está sendo testado provaria apenas
 * que ele concorda consigo mesmo.
 */
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const config = require('../config/config.js');
const { loadParameters, saveParameters } = require('../lib/parameters.js');
const { build } = require('../scripts/migrate-env-to-parameters.js');


/**
 * `.env` sintético no formato antigo: listas de conta casando por NOME sobre
 * um `AB_ACCOUNTS` chaveado por ID, e um exemplar de cada papel.
 */
const ENV_ANTIGO = {
  AB_SERVER_URL: 'https://actual.exemplo.com',
  AB_PASSWORD:   'senha-do-actual',
  AB_BUDGET_ID:  'budget-sync-id',
  AB_ACCOUNTS: 'id-cef:Conta Corrente A,id-visa:Cartão Visa A,id-fin:Dívida Imóvel,'
    + 'id-casa:Imóvel,id-inv:Investimentos,id-eco:Economias,id-cart:Carteira',

  INVESTMENT_ACCOUNT_NAME:  'Investimentos',
  SAVINGS_ACCOUNT_NAME:     'Economias',
  INVESTMENT_CATEGORY_NAME: '📈 Investimentos',
  // SAVINGS_CATEGORY_NAME ausente de propósito: no `.env` ela HERDAVA de
  // SAVINGS_ACCOUNT_NAME. A ponte materializa o valor herdado, porque no
  // formato novo não há fallback cruzado.

  INVESTMENT_TARGET: '50000',
  SAVINGS_TARGET:    '150000',

  FIXED_CATEGORIES:      '🏠 Moradia, 🩺 Plano de Saúde',
  GUILT_FREE_CATEGORIES: '🍴 Restaurante, ✈️ Viagem',

  OVERDRAFT_ACCOUNTS:   'Conta Corrente A:10000, Carteira',
  CREDIT_CARD_ACCOUNTS: 'Cartão Visa A',
  LOAN_ACCOUNTS:        'Dívida Imóvel',
  // Só decide o papel `patrimonio`; a opção `liquida` não existe mais.
  NON_LIQUID_ACCOUNTS:  'Imóvel',
  // "Toro" de propósito: representa uma conexão SEM conta no Actual.
  PLUGGY_ACCOUNTS:      'Conta Corrente A, Cartão Visa A, Toro',

  FORECAST_CADENCE_FOLLOWS: '✈️ Viagem:Férias',
  SELF_TRANSFER_DOCUMENTS:  '111.111.111-11',
  SELF_TRANSFER_LINK:       'apply',

  LLM_SUGGEST_PAYEES: 'on',
  ANTHROPIC_API_KEY:          'sk-ant-teste',

  EMAIL_SMTP_HOST: 'smtp.exemplo.com',
  EMAIL_TO:        'destino@exemplo.com',

  NOTIFY_SPENDING: 'both',
  DAEMON_SYNC_WINDOWS: '7,13,19,22',
  WEBPUSH_DETAIL: 'discreet',
  FRONTEND_PUBLIC_URL: 'https://host.tailnet.ts.net:8765/',
};

/** Migra, grava e recarrega a config. Devolve o objeto de parâmetros. */
function migrarECarregar(env = ENV_ANTIGO) {
  const { parameters, problemas } = build(env);
  assert.deepEqual(problemas, [], 'o .env de referência não deveria ter problemas');
  saveParameters(parameters);
  config.reloadParameters();
  return parameters;
}

test.afterEach(() => { writeParameters(); });

// ─── Contas: sete variáveis viram uma lista ─────────────────────────────────

test('as seis listas por NOME viram um papel por conta, chaveado por ID', () => {
  const { contas } = migrarECarregar();
  assert.deepEqual(contas, [
    { id: 'id-cef',  rotulo: 'Conta Corrente A',            papel: 'corrente',     chequeEspecial: 1000000, pluggy: true },
    { id: 'id-visa', rotulo: 'Cartão Visa A',     papel: 'cartao',       pluggy: true },
    { id: 'id-fin',  rotulo: 'Dívida Imóvel',  papel: 'emprestimo' },
    { id: 'id-casa', rotulo: 'Imóvel',           papel: 'patrimonio' },
    { id: 'id-inv',  rotulo: 'Investimentos',  papel: 'investimento' },
    { id: 'id-eco',  rotulo: 'Economias',      papel: 'reserva' },
    // `chequeEspecial: 0` é "tem cheque especial, sem limite monitorado" — o
    // mesmo que `OVERDRAFT_ACCOUNTS=Carteira` sem `:limite`. Distinto de
    // ausente, que é conta sem cheque especial nenhum.
    { id: 'id-cart', rotulo: 'Carteira',       papel: 'corrente',     chequeEspecial: 0 },
  ]);
});

test('a projeção reconstrói as listas por nome que o código ainda consome', () => {
  migrarECarregar();
  const ab = config.actualBudget;
  assert.deepEqual(ab.accounts.map(a => a.id), [
    'id-cef', 'id-visa', 'id-fin', 'id-casa', 'id-inv', 'id-eco', 'id-cart']);
  assert.deepEqual(ab.overdraftAccounts,  ['Conta Corrente A', 'Carteira']);
  assert.deepEqual(ab.overdraftLimits,    { 'Conta Corrente A': 1000000 });
  assert.deepEqual(ab.creditCardAccounts, ['Cartão Visa A']);
  assert.deepEqual(ab.loanAccounts,       ['Dívida Imóvel']);
  assert.equal(ab.investmentAccountName,  'Investimentos');
  assert.equal(ab.savingsAccountName,     'Economias');
  assert.deepEqual(config.pluggy.accounts, ['Conta Corrente A', 'Cartão Visa A']);
});

test('contrapartida e teto da previdência chegam à projeção; ausente vira 0 e sem teto', () => {
  const p = baseParameters();
  p.contas.push({ id: 'prev001', rotulo: 'Previdência', papel: 'previdencia', contrapartida: 1, contrapartidaTeto: 30000 });
  writeParameters(p);
  config.reloadParameters();
  const prev = config.actualBudget.contas.find(c => c.id === 'prev001');
  assert.deepEqual([prev.contrapartida, prev.contrapartidaTeto], [1, 30000]);
  const corrente = config.actualBudget.contas.find(c => c.id === 'abc123');
  assert.deepEqual([corrente.contrapartida, corrente.contrapartidaTeto], [0, null]);
});

test('ausência do modo projeta automático sem regravar o documento', () => {
  const p = baseParameters();
  p.contas[0].chequeEspecial = 1000000;
  delete p.contas[0].chequeEspecialModo;
  writeParameters(p);

  assert.equal(config.actualBudget.contas[0].chequeEspecialModo, 'auto');
  assert.equal(loadParameters().data.contas[0].chequeEspecialModo, undefined);
});

test('extratoDiaUtil ausente projeta false; marcado projeta true', () => {
  const p = baseParameters();
  p.contas[0].extratoDiaUtil = true;
  delete p.contas[1].extratoDiaUtil;
  writeParameters(p);

  assert.equal(config.actualBudget.contas[0].extratoDiaUtil, true);
  assert.equal(config.actualBudget.contas[1].extratoDiaUtil, false);
});

test('PLUGGY_ACCOUNTS marca contas do Actual e nome fora do roster só avisa', () => {
  const { parameters, problemas, avisos } = build(ENV_ANTIGO);
  assert.deepEqual(problemas, [], 'conexão sem conta NÃO é erro de migração');
  assert.ok(avisos.some(a => /Toro/.test(a)), 'mas precisa avisar');
  assert.deepEqual(parameters.contas.filter(c => c.pluggy).map(c => c.rotulo), ['Conta Corrente A', 'Cartão Visa A']);
  assert.equal(parameters.pluggy.connections, undefined);
  assert.equal(parameters.pluggy.githubPassword, undefined);
  assert.deepEqual(parameters.pluggy.itemIds, []);

  saveParameters(parameters);
  config.reloadParameters();
  assert.deepEqual(config.pluggy.accounts, ['Conta Corrente A', 'Cartão Visa A'], 'contas do Actual');
});

test('a herança categoria←conta é materializada, e some do formato novo', () => {
  const parameters = migrarECarregar();
  assert.equal(parameters.categorias.investimento, '📈 Investimentos');
  // Herdou de SAVINGS_ACCOUNT_NAME, que estava só no `.env`.
  assert.equal(parameters.categorias.reserva, 'Economias');

  // E a herança não sobrevive: trocar a conta não mexe mais na categoria.
  saveParameters({
    ...parameters,
    contas: parameters.contas.map(c => (c.papel === 'reserva' ? { ...c, rotulo: 'Reserva' } : c)),
  });
  config.reloadParameters();
  assert.equal(config.actualBudget.savingsAccountName,  'Reserva');
  assert.equal(config.actualBudget.savingsCategoryName, 'Economias');
});

// ─── O resto do contrato ─────────────────────────────────────────────────────

test('a projeção reproduz a semântica antiga campo a campo', () => {
  migrarECarregar();
  const ab = config.actualBudget;

  assert.equal(ab.serverURL, 'https://actual.exemplo.com');
  assert.equal(ab.password,  'senha-do-actual');
  assert.equal(ab.budgetId,  'budget-sync-id');

  // Reais no `.env`, centavos na config — a conversão era `* 100`.
  assert.equal(ab.investmentTarget, 5000000);
  assert.equal(ab.savingsTarget,   15000000);

  assert.deepEqual(ab.fixedCategories,     ['🏠 Moradia', '🩺 Plano de Saúde']);
  assert.deepEqual(ab.guiltFreeCategories, ['🍴 Restaurante', '✈️ Viagem']);
  // Default preservado: RECURRING_INCOME_CATEGORIES não estava no `.env`.
  assert.deepEqual(ab.recurringIncomeCategories, ['💼 Salário Líquido']);
  assert.deepEqual(ab.transferGroupPatterns,     ['xfer']);

  assert.equal(ab.fixedRatioMax,       0.70);
  assert.equal(ab.guiltFreeRatioMax,   0.20);
  assert.equal(ab.reserveTargetMonths, 6);

  assert.deepEqual(ab.cadenceFollows, [{ category: '✈️ Viagem', schedule: 'Férias' }]);
  // CPF normalizado para dígitos — o match compara contra imported_payee cru.
  assert.deepEqual(ab.selfTransferDocuments, ['11111111111']);
  assert.equal(ab.selfTransferLink, 'apply');

  // Constantes de tuning, que nunca foram configuráveis.
  assert.equal(ab.bankSyncTimeoutMs, 30000);

  assert.equal(config.llm.provider, 'anthropic');
  assert.equal(config.llm.apiKey,   'sk-ant-teste');
  assert.equal(config.llm.model,    'claude-opus-5-5', 'sem CLAUDE_MODEL vale o default do schema');
  // 'on'/'off' no `.env` viraram booleano de verdade no JSON.
  assert.equal(config.llm.suggestPayees, true);
  // Provider anthropic zera o baseUrl do OpenAI — derivação, não cópia.
  assert.equal(config.llm.openaiBaseUrl, '');

  assert.equal(config.email.smtpHost, 'smtp.exemplo.com');
  assert.equal(config.email.smtpPort, 587);

  // O `.env` pedia E-mail e Pushover; relatório só sai por e-mail.
  assert.equal(config.notify.spending, 'email');
  assert.equal(config.notify.errors,   'pushover');
  assert.equal(config.notify.daily,    'email');

  assert.deepEqual(config.daemon.syncWindows, [7, 13, 19, 22]);
  assert.deepEqual(config.daemon.lightSyncWindows,
    [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);

  // A barra final é aparada, e o mesmo valor serve aos dois consumidores.
  assert.equal(config.frontend.publicUrl, 'https://host.tailnet.ts.net:8765');
  assert.equal(config.email.publicUrl,    'https://host.tailnet.ts.net:8765');

  // Credencial ausente vira null, e não '' — é assim que o código testa presença.
  assert.equal(config.pluggy.clientId, null);

  assert.equal(config.setupNeeded, false, `sobraram erros: ${JSON.stringify(config.configErrors)}`);
});

test('a projeção preserva referências de categoria por ID sem tocar em transferencia', () => {
  const p = baseParameters();
  p.categorias = {
    ...p.categorias,
    fixos: [
      { id: 'g-casa', rotulo: '🏠 Moradia', tipo: 'grupo' },
      ' Saúde ',
    ],
    gastoLivre: [{ id: 'c-lazer', rotulo: '🎮 Lazer', tipo: 'categoria' }],
    receitaRecorrente: [{ id: 'c-salario', rotulo: '💼 Salário', tipo: 'categoria' }],
    investimento: { id: 'c-inv', rotulo: '📈 Investimentos', tipo: 'categoria' },
    reserva: { id: 'c-res', rotulo: '🐷 Reserva', tipo: 'categoria' },
    transferencia: [' XFER ', { id: 'g-nao-e-pattern', rotulo: 'ignorar' }],
  };
  writeParameters(p);
  config.reloadParameters();

  assert.deepEqual(config.actualBudget.fixedCategories, [
    { id: 'g-casa', rotulo: '🏠 Moradia', tipo: 'grupo' },
    'Saúde',
  ]);
  assert.deepEqual(config.actualBudget.guiltFreeCategories,
    [{ id: 'c-lazer', rotulo: '🎮 Lazer', tipo: 'categoria' }]);
  assert.deepEqual(config.actualBudget.recurringIncomeCategories,
    [{ id: 'c-salario', rotulo: '💼 Salário', tipo: 'categoria' }]);
  assert.deepEqual(config.actualBudget.investmentCategoryName,
    { id: 'c-inv', rotulo: '📈 Investimentos', tipo: 'categoria' });
  assert.deepEqual(config.actualBudget.savingsCategoryName,
    { id: 'c-res', rotulo: '🐷 Reserva', tipo: 'categoria' });
  assert.deepEqual(config.actualBudget.transferGroupPatterns, ['xfer']);
});

// ─── A ponte recusa o que hoje falha em silêncio ────────────────────────────

test('nome de conta fora do AB_ACCOUNTS aborta a migração em vez de sumir', () => {
  // Hoje o código simplesmente não classifica a conta: nenhum erro, nenhum log,
  // e o número sai errado na tela. É a classe de bug de actual/accounts-check.js.
  const { problemas } = build({ ...ENV_ANTIGO, CREDIT_CARD_ACCOUNTS: 'Cartão Fantasma' });
  assert.equal(problemas.length, 1);
  assert.match(problemas[0], /Cartão Fantasma.*não aparece em AB_ACCOUNTS/);
});

test('conta de reserva renomeada só no app do Actual também é pega', () => {
  const { problemas } = build({ ...ENV_ANTIGO, SAVINGS_ACCOUNT_NAME: 'Reserva' });
  assert.equal(problemas.length, 1);
  assert.match(problemas[0], /SAVINGS_ACCOUNT_NAME="Reserva"/);
});

// ─── Fail-soft ───────────────────────────────────────────────────────────────

test('config incompleta não lança no require — lança no caminho de sync', () => {
  saveParameters({ actual: { serverUrl: '', password: '' }, contas: [] });
  // Não lança: é isto que mantém o servidor HTTP de pé para servir a tela de
  // conserto. Lançar aqui trocaria uma tela por um lockout de SSH.
  assert.doesNotThrow(() => config.reloadParameters());
  assert.equal(config.setupNeeded, true);

  const caminhos = config.configErrors.map(e => e.path);
  assert.deepEqual(caminhos.sort(), [
    'actual.budgetId', 'actual.password', 'actual.serverUrl',
    // As categorias de aporte são obrigatórias desde que pararam de herdar do
    // nome da conta: sem elas o Big 4 acha o agendamento de aporte de ninguém.
    'categorias.investimento', 'categorias.reserva',
    'contas',
  ]);

  // E o caminho de sync não roda com isso.
  assert.throws(() => config.assertConfigured('O tick'), /O tick exige uma configuração válida/);
});

test('assertConfigured lista cada problema e diz onde consertar', () => {
  saveParameters({ actual: { serverUrl: 'nao-e-url', password: 'x', budgetId: 'b' }, contas: [] });
  config.reloadParameters();
  assert.throws(() => config.assertConfigured(), (e) => {
    const msg = /** @type {Error} */ (e).message;
    assert.match(msg, /actual\.serverUrl: Não é uma URL válida/);
    assert.match(msg, /contas: Configure ao menos uma conta/);
    assert.match(msg, /\/configuracao/);
    return true;
  });
});

test('config válida não deixa resto de erro para trás', () => {
  saveParameters({ actual: { serverUrl: '' }, contas: [] });
  config.reloadParameters();
  assert.equal(config.setupNeeded, true);

  migrarECarregar();
  assert.equal(config.setupNeeded, false);
  assert.deepEqual(config.configErrors, []);
});

// ─── Reload in place ─────────────────────────────────────────────────────────

test('reloadParameters muta os namespaces in place, sem trocar a referência', () => {
  migrarECarregar();
  // Módulos guardam `const ab = config.actualBudget` no load. Trocar o objeto
  // deixaria essas cópias apontando para a configuração velha para sempre.
  const ab     = config.actualBudget;
  const notify = config.notify;

  writeParameters({ notify: { ...require('./_setup').baseParameters().notify, spending: 'off' } });

  assert.equal(config.actualBudget, ab,  'actualBudget trocou de identidade');
  assert.equal(config.notify,       notify, 'notify trocou de identidade');
  assert.equal(notify.spending, 'off', 'a referência antiga não enxergou o valor novo');
});

test('relatório gravado com Pushover fica só com o canal que ele entrega, com WARN', () => {
  // Cair no default mandaria e-mail que nunca saiu: `pushover` sempre foi
  // relatório desligado, e `both` sempre foi só e-mail. Falhas mantém o Pushover.
  const erros = [];
  const original = console.error;
  console.error = (msg) => erros.push(String(msg));
  try {
    writeParameters({ notify: {
      ...require('./_setup').baseParameters().notify, daily: 'both', weekly: 'pushover', errors: 'both',
    } });
  } finally { console.error = original; }

  assert.equal(config.notify.daily,  'email');
  assert.equal(config.notify.weekly, 'off');
  assert.equal(config.notify.errors, 'both');
  assert.equal(config.setupNeeded, false);
  assert.ok(erros.some(e => /notify\.daily="both": este relatório não sai por Pushover/.test(e)), `sem WARN: ${erros}`);
  assert.ok(erros.some(e => /notify\.weekly="pushover"/.test(e)), `sem WARN: ${erros}`);
  assert.ok(!erros.some(e => /notify\.errors/.test(e)), `WARN indevido: ${erros}`);
});

test('canal de notificação inválido cai no default com WARN, sem invalidar a config', () => {
  // Um canal torto não pode parar o sistema: ele segue notificando por um canal
  // razoável. É o único campo com essa semântica, e ela é anterior à migração.
  const erros = [];
  const original = console.error;
  console.error = (msg) => erros.push(String(msg));
  try {
    writeParameters({ notify: { ...require('./_setup').baseParameters().notify, spending: 'telepatia' } });
  } finally { console.error = original; }

  assert.equal(config.notify.spending, 'email');
  assert.equal(config.setupNeeded, false);
  assert.ok(erros.some(e => /notify\.spending="telepatia"/.test(e)), `sem WARN: ${erros}`);
});
