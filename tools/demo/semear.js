#!/usr/bin/env node
'use strict';
// @ts-check
// =============================================================
//  SEMEADOR DO DEMO — orçamento fictício num Actual Budget de verdade
// =============================================================
//
// Cria (ou recria, com --reset) o orçamento de demonstração no servidor do
// Actual Budget, com os dados da persona das capturas
// (`tools/screenshots/demo/`) deslocados para o dia de hoje, grava os stores
// locais do Actual+ e deixa o `parameters.json` do modo demonstração pronto.
//
// Uso:
//   node tools/demo/semear.js                      # 1ª subida / semear se faltar
//   node tools/demo/semear.js --reset              # apaga tudo e semeia de novo
//   node tools/demo/semear.js --reset --no-reload  # sem avisar o daemon
//
// Variáveis (o compose.demo.yaml já define):
//   DEMO_ACTUAL_URL        servidor do Actual Budget (padrão http://127.0.0.1:5106)
//   DEMO_ACTUAL_PASSWORD   senha do servidor (padrão actualplus, definida no bootstrap)
//   DEMO_BUDGET_NAME       nome do orçamento (padrão "Demonstração")
//   DEMO_FRONTEND_URL      Actual+ para recarregar o orçamento (padrão http://127.0.0.1:8765)
//   DEMO_FRONTEND_PASSWORD senha do Actual+ no modo demo (padrão actualplus)
//
// O semeador é idempotente: sem --reset e com o orçamento já semeado ele não
// toca no orçamento, só reescreve os stores e os parâmetros que estiverem
// faltando.

const fs = require('node:fs');
const path = require('node:path');

const api = require('@actual-app/api');

const config = require('../../config/config.js');
const { saveParameters } = require('../../lib/parameters.js');
const { buildBook, payeeNames, ACCOUNTS, GROUPS, CATEGORIES } = require('./livro.js');
const { demoParameters } = require('./parametros.js');
const { todayInSaoPaulo } = require('./deslocamento.js');

const DEFAULTS = Object.freeze({
  url: process.env.DEMO_ACTUAL_URL || 'http://127.0.0.1:5106',
  password: process.env.DEMO_ACTUAL_PASSWORD || 'actualplus',
  budgetName: process.env.DEMO_BUDGET_NAME || 'Demonstração',
  frontendUrl: process.env.DEMO_FRONTEND_URL || 'http://127.0.0.1:8765',
  frontendPassword: process.env.DEMO_FRONTEND_PASSWORD || 'actualplus',
});

/** Diretório local do SDK dentro do volume do demo. */
const DATA_DIR = path.join(config.CACHE_DIR, 'demo-semente');

/** Handle devolvido por `api.init()`: só ele expõe `send` (create-budget etc.). */
/** @type {{send: (name: string, args?: any) => Promise<any>} | null} */
let sdk = null;
/** @param {string} name @param {any} [args] */
const send = (name, args) => {
  if (!sdk) throw new Error('SDK do Actual não inicializado');
  return sdk.send(name, args);
};

/** @param {string} text */
const say = text => process.stdout.write(`${text}\n`);
/** @param {string} text */
const warn = text => process.stderr.write(`${text}\n`);

/**
 * Repete o sync quando a conexão cai, inclusive após fechar o keep-alive.
 * @param {{sync: () => Promise<unknown>}} [apiRef]
 */
async function syncWithRetry(apiRef = api) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await apiRef.sync();
      return;
    } catch (error) {
      if (error?.code !== 'network-failure' || attempt === 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 500));
      say(`🔄 Sync: nova tentativa ${attempt + 1}/3 após falha de conexão.`);
    }
  }
}

/**
 * @param {string[]} argv
 * @returns {{reset: boolean, reload: boolean, url: string, password: string,
 *   budgetName: string, today: string, help: boolean}}
 */
function parseArgs(argv) {
  const args = {
    reset: false, reload: true, url: DEFAULTS.url, password: DEFAULTS.password,
    budgetName: DEFAULTS.budgetName, today: todayInSaoPaulo(), help: false,
  };
  for (const arg of argv) {
    if (arg === '--reset') args.reset = true;
    else if (arg === '--no-reload') args.reload = false;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg.startsWith('--url=')) args.url = arg.slice('--url='.length);
    else if (arg.startsWith('--password=')) args.password = arg.slice('--password='.length);
    else if (arg.startsWith('--nome=')) args.budgetName = arg.slice('--nome='.length);
    else if (arg.startsWith('--today=')) args.today = arg.slice('--today='.length);
    else throw new Error(`argumento desconhecido: ${arg}`);
  }
  return args;
}

/** @param {string} url @param {RequestInit} [options] */
async function httpJson(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  try { return { status: res.status, body: text ? JSON.parse(text) : null }; }
  catch { return { status: res.status, body: text }; }
}

/**
 * Bootstrap do servidor novo: define a senha do próprio demo. Servidor já
 * configurado segue como está.
 * @param {string} serverURL @param {string} password
 */
async function bootstrapServer(serverURL, password) {
  const { body } = await httpJson(`${serverURL}/account/needs-bootstrap`);
  if (body?.data?.bootstrapped) return false;
  const res = await httpJson(`${serverURL}/account/bootstrap`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  if (res.status !== 200) throw new Error(`bootstrap do servidor falhou (${res.status}): ${JSON.stringify(res.body)}`);
  return true;
}

/** Token de sessão do servidor (para resetar os dados de sync do orçamento). */
async function serverToken(serverURL, password) {
  const res = await httpJson(`${serverURL}/account/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  return res.body?.data?.token ?? null;
}

/** @param {any} budget */
const isLocal = budget => Boolean(budget.id);

/**
 * Orçamentos de demo conhecidos pelo SDK: cópias locais e arquivos remotos,
 * ambos pelo nome.
 * @param {string} name
 * @param {any} [apiRef]
 */
async function demoBudgets(name, apiRef = api) {
  const all = await apiRef.getBudgets();
  return all.filter(budget => budget.name === name);
}

/**
 * Apaga o orçamento de demo: dados de sync no servidor, arquivo e cópia local.
 * @param {{name: string, serverURL: string, password: string}} opts
 * @param {any} [apiRef]
 * @param {(name: string, args?: any) => Promise<any>} [sendFn]
 */
async function deleteDemoBudgets({ name, serverURL, password }, apiRef = api, sendFn = send) {
  const budgets = await demoBudgets(name, apiRef);
  if (budgets.length === 0) return 0;
  const token = await serverToken(serverURL, password).catch(() => null);
  try { await sendFn('close-budget'); } catch { /* orçamento não estava aberto */ }
  for (const budget of budgets) {
    const fileId = budget.cloudFileId;
    if (fileId && token) {
      // Sem isto o grupo de sync fica órfão no disco do servidor a cada reset.
      await httpJson(`${serverURL}/sync/reset-user-file`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-actual-token': token },
        body: JSON.stringify({ fileId }),
      }).catch(() => {});
    }
    await sendFn('delete-budget', { id: budget.id ?? null, cloudFileId: fileId ?? null }).catch(() => {});
  }
  return budgets.length;
}

/**
 * Cria o orçamento e devolve a cópia local dele.
 * @param {{name: string}} opts
 * @param {any} [apiRef]
 * @param {(name: string, args?: any) => Promise<any>} [sendFn]
 * @returns {Promise<{id: string, groupId: string, cloudFileId: string, name: string}>}
 */
async function createDemoBudget({ name }, apiRef = api, sendFn = send) {
  await sendFn('create-budget', { budgetName: name });
  const budgets = await demoBudgets(name, apiRef);
  const local = budgets.find(isLocal);
  if (!local?.id || !local?.groupId) throw new Error('orçamento criado não apareceu em getBudgets()');
  return /** @type {any} */ (local);
}

/**
 * Resolve o orçamento do demo sem apagar o que já existe. Sem `--reset`:
 * reaproveita a cópia local; se não houver, baixa o arquivo remoto pelo grupo;
 * só cria quando não existe em lugar nenhum. Com `--reset`, apaga e recria.
 * @param {{reset: boolean, name: string, serverURL: string, password: string,
 *   apiRef?: any, sendFn?: (name: string, args?: any) => Promise<any>}} opts
 * @returns {Promise<{budget: any, recreated: boolean}>}
 */
async function prepareDemoBudget({ reset, name, serverURL, password, apiRef = api, sendFn = send }) {
  const findLocal = () => demoBudgets(name, apiRef).then(list => list.find(isLocal) ?? null);

  if (reset) {
    const removed = await deleteDemoBudgets({ name, serverURL, password }, apiRef, sendFn);
    if (removed) say(`🗑️  ${removed} orçamento(s) de demo removido(s).`);
    const budget = await createDemoBudget({ name }, apiRef, sendFn);
    say(`📁 Orçamento criado: ${budget.id} (grupo ${budget.groupId})`);
    return { budget, recreated: true };
  }

  const local = await findLocal();
  if (local) return { budget: local, recreated: false };

  // `getBudgets()` lista também os arquivos remotos (sem `id`, com
  // `cloudFileId`/`groupId`). Baixar é o que reaproveita o orçamento semeado
  // quando a cópia local não está no volume.
  const remote = (await demoBudgets(name, apiRef)).find(budget => budget.groupId) ?? null;
  if (remote) {
    await apiRef.downloadBudget(remote.groupId);
    const downloaded = await findLocal();
    if (!downloaded) throw new Error('orçamento remoto baixado não apareceu em getBudgets()');
    say(`📥 Orçamento existente reaproveitado: ${downloaded.id} (grupo ${downloaded.groupId})`);
    return { budget: downloaded, recreated: false };
  }

  const budget = await createDemoBudget({ name }, apiRef, sendFn);
  say(`📁 Orçamento criado: ${budget.id} (grupo ${budget.groupId})`);
  return { budget, recreated: true };
}

/**
 * Liga o modo Tracking (o mesmo do livro) e reabre o orçamento para que a
 * planilha do SDK nasça com as tabelas dele. `preferences.budgetType` também é
 * gravado, então quem baixar o orçamento depois enxerga o mesmo modo.
 * @param {any} apiRef @param {string} budgetId
 */
async function useTrackingMode(apiRef, budgetId) {
  const preferences = await apiRef.getPreferences();
  if (preferences.budgetType === 'tracking') return;
  await apiRef.setPreference('budgetType', 'tracking');
  await send('close-budget');
  await apiRef.loadBudget(budgetId);
}

/**
 * Contas, grupos, categorias e favorecidos do livro.
 * @param {{entries: any[], schedules: any[]}} book
 */
async function seedCatalog({ entries, schedules }) {
  await clearDefaultCatalog();
  /** @type {Record<string, string>} */
  const accountIds = {};
  for (const [id, name, offbudget] of ACCOUNTS) {
    accountIds[String(id)] = await api.createAccount({ name: String(name), offbudget: Boolean(offbudget) });
  }

  /** @type {Record<string, string>} */
  const groupIds = {};
  const incomeGroups = new Set(GROUPS.filter(g => g[2] === 1).map(g => String(g[0])));
  for (const [id, name, income] of GROUPS) {
    groupIds[String(id)] = await api.createCategoryGroup({ name: String(name), is_income: Boolean(income) });
    // A API pública ignora `is_income` na criação (o handler só repassa nome e
    // hidden): o grupo de receita precisa do update para nascer de receita.
    if (income) await api.updateCategoryGroup(groupIds[String(id)], { name: String(name), is_income: true });
  }

  /** @type {Record<string, string>} */
  const categoryIds = {};
  for (const [id, name, group] of CATEGORIES) {
    categoryIds[String(id)] = await api.createCategory({
      name: String(name), group_id: groupIds[String(group)], is_income: incomeGroups.has(String(group)),
    });
  }

  /** @type {Record<string, string>} */
  const payeeIds = {};
  for (const name of payeeNames(entries, schedules)) {
    payeeIds[String(name)] = await api.createPayee({ name: String(name) });
  }

  // Favorecido de transferência: um por conta, criado junto com a conta.
  /** @type {Record<string, string>} */
  const transferPayees = {};
  for (const payee of await api.getPayees()) {
    if (payee.transfer_acct) transferPayees[payee.transfer_acct] = payee.id;
  }
  const transferByCatalog = Object.fromEntries(
    Object.entries(accountIds).map(([catalogId, realId]) => [catalogId, transferPayees[realId]]));

  return { accountIds, groupIds, categoryIds, payeeIds, transferByCatalog };
}

/**
 * Um orçamento novo vem com os grupos de exemplo do Actual ("Usual Expenses",
 * "Income", "Investments and Savings"). Some com eles e com os favorecidos
 * padrão antes de semear: o demo mostra só a persona.
 */
async function clearDefaultCatalog() {
  for (const group of await api.getCategoryGroups()) {
    await api.deleteCategoryGroup(group.id).catch(() => {});
  }
  for (const payee of await api.getPayees()) {
    if (!payee.transfer_acct) await api.deletePayee(payee.id).catch(() => {});
  }
}

/**
 * Agendamentos do livro, com a categoria como ação da regra (a API pública não
 * aceita categoria no create).
 * @param {any[]} schedules @param {Awaited<ReturnType<typeof seedCatalog>>} ids
 * @returns {Promise<Record<string, string>>} id do livro → id do agendamento
 */
async function seedSchedules(schedules, ids) {
  /** @type {Record<string, string>} */
  const scheduleIds = {};
  for (const schedule of schedules) {
    const scheduleId = await api.createSchedule({
      name: schedule.name,
      payee: schedule.transfer ? ids.transferByCatalog[schedule.transfer] : ids.payeeIds[schedule.payee],
      account: ids.accountIds[schedule.acct],
      amount: schedule.amount,
      amountOp: schedule.approx ? 'isapprox' : 'is',
      date: schedule.rule,
      posts_transaction: false,
      completed: false,
    });
    scheduleIds[schedule.id] = scheduleId;
  }

  // Categoria no agendamento = ação `set category` na regra dele.
  const { SCHEDULES } = require('../screenshots/demo/agenda.js');
  const categoryByKey = Object.fromEntries(SCHEDULES.map(([id, , category]) => [id, category]));
  const rules = await api.getRules();
  const current = await api.getSchedules();
  for (const [key, scheduleId] of Object.entries(scheduleIds)) {
    const categoryKey = categoryByKey[key];
    const categoryId = categoryKey ? ids.categoryIds[categoryKey] : null;
    if (!categoryId) continue;
    const schedule = current.find(s => s.id === scheduleId);
    const rule = schedule && rules.find(r => r.id === schedule.rule);
    if (!rule) continue;
    // A ação `link-schedule` que o SDK gravou liga a regra ao agendamento e é o
    // que mantém `schedules_json_paths` (o `v_schedules` lê os caminhos por
    // ela); substituir a lista inteira apagaria esse vínculo.
    const actions = [...(rule.actions ?? [])];
    if (!actions.some(a => a.field === 'category')) actions.push({ op: 'set', field: 'category', value: categoryId });
    await api.updateRule({
      ...rule,
      conditionsOp: rule.conditionsOp ?? 'and',
      stage: rule.stage === 'default' ? null : rule.stage,
      actions,
    });
  }
  return scheduleIds;
}

/**
 * Lança o livro inteiro: abertura, transferências vinculadas, splits e o
 * agendamento pago de cada lançamento.
 * @param {any[]} entries @param {Awaited<ReturnType<typeof seedCatalog>>} ids
 * @param {Record<string, string>} scheduleIds
 */
async function seedTransactions(entries, ids, scheduleIds) {
  /** @type {Map<string, any[]>} */
  const byAccount = new Map();
  for (const entry of entries) {
    const tx = {
      date: entry.date,
      amount: entry.amount,
      notes: entry.notes ?? null,
      cleared: true,
      // Categoria só na ponta do orçamento: transferência entre duas contas do
      // orçamento não tem categoria, e o SDK também a limpa sozinho.
      category: entry.category ? ids.categoryIds[entry.category] : null,
      payee: entry.transfer
        ? ids.transferByCatalog[entry.transfer]
        : (entry.payee ? ids.payeeIds[entry.payee] : null),
      ...(entry.schedule && scheduleIds[entry.schedule] ? { schedule: scheduleIds[entry.schedule] } : {}),
      ...(entry.opening ? { starting_balance_flag: true } : {}),
    };
    if (entry.split) {
      Object.assign(tx, {
        category: null,
        subtransactions: entry.split.map(part => ({
          amount: part.amount,
          notes: part.notes ?? null,
          category: part.category ? ids.categoryIds[part.category] : null,
          ...(part.transfer ? { payee: ids.transferByCatalog[part.transfer] }
            : (entry.payee ? { payee: ids.payeeIds[entry.payee] } : {})),
        })),
      });
    }
    const list = byAccount.get(entry.acct) ?? [];
    list.push(tx);
    byAccount.set(entry.acct, list);
  }

  let total = 0;
  for (const [acct, transactions] of byAccount) {
    // `runTransfers` é o que pareia a contraparte da transferência: a API
    // pública deixa desligado por padrão e o livro depende do par vinculado.
    await api.addTransactions(ids.accountIds[acct], transactions, { runTransfers: true });
    total += transactions.length;
  }
  return total;
}

/**
 * Orçamento Tracking mês a mês.
 * @param {Record<string, Record<string, number>>} budgets
 * @param {Record<string, string>} categoryIds
 */
async function seedBudgets(budgets, categoryIds) {
  let cells = 0;
  await api.batchBudgetUpdates(async () => {
    for (const [month, byCategory] of Object.entries(budgets)) {
      for (const [category, amount] of Object.entries(byCategory)) {
        const categoryId = categoryIds[category];
        if (!categoryId || !amount) continue;
        await api.setBudgetAmount(month, categoryId, amount);
        cells++;
      }
    }
  });
  return cells;
}

/**
 * Grava os stores locais do Actual+ (favoritas, perfis, faturas, contratos,
 * investimentos, holerites e histórico de patrimônio) e o parameters.json.
 * @param {{book: any, url: string, password: string, budget: any, accountIds: Record<string,string>}} opts
 */
function seedLocalState({ book, url, password, budget, accountIds }) {
  saveParameters(demoParameters({
    serverUrl: url, password, budgetId: budget.groupId, budgetName: budget.name, accountIds,
  }));
  // `contas` no parameters.json passou a ter os ids reais: quem valida conta
  // configurada (favoritas) precisa da config nova NO PROCESSO.
  config.reloadParameters();
  require('../screenshots/demo/stores.js').seedStores(book.entries, book.calendar, accountIds);
  require('../../actual/holerite.js').payslipStore.write(book.payslips);
  require('../../lib/state.js').saveState({ netWorthHistory: book.netWorthHistory });
}

/**
 * Avisa o daemon para recarregar o orçamento. Numa primeira subida ele ainda
 * não está de pé — a falha é esperada e não é erro do semeador.
 * @param {{frontendUrl: string, password: string, restart: boolean}} opts
 */
async function reloadDaemon({ frontendUrl, password, restart }) {
  const login = await fetch(`${frontendUrl}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password }).toString(),
    redirect: 'manual',
  }).catch(() => null);
  const cookie = login?.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) return { ok: false, reason: 'login indisponível' };
  const route = restart ? '/api/restart' : '/api/download-budget';
  const res = await fetch(`${frontendUrl}${route}`, { method: 'POST', headers: { cookie } }).catch(() => null);
  return res?.ok ? { ok: true, route } : { ok: false, reason: `HTTP ${res?.status ?? 'sem resposta'}` };
}

/** @param {string} dir */
const _cleanDir = dir => {
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
};

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    say('node tools/demo/semear.js [--reset] [--no-reload] [--url=URL] [--password=SENHA] [--nome=NOME] [--today=AAAA-MM-DD]');
    return;
  }

  say(`🌱 Demo: ${args.url} · orçamento "${args.budgetName}" · data ${args.today}`);
  const bootstrapped = await bootstrapServer(args.url, args.password);
  if (bootstrapped) say('🔑 Servidor novo: senha do demo definida no bootstrap.');

  // Sem `--reset` o diretório local é preservado: ele é a cópia do orçamento
  // já semeado. Apagá-lo antes de saber se o orçamento existe no servidor era
  // o que fazia o `docker compose up -d` recriar o orçamento a cada subida.
  if (args.reset) _cleanDir(DATA_DIR);
  else fs.mkdirSync(DATA_DIR, { recursive: true });
  try {
    sdk = await api.init({ serverURL: args.url, password: args.password, dataDir: DATA_DIR, verbose: false });

    const { budget, recreated } = await prepareDemoBudget({
      reset: args.reset, name: args.budgetName, serverURL: args.url, password: args.password,
    });

    await api.loadBudget(budget.id);
    await useTrackingMode(api, budget.id);

    const existing = await api.getAccounts();
    if (existing.length > 0) {
      if (args.reset) throw new Error('orçamento recriado ainda tem contas: o reset não apagou tudo');
      say(`ℹ️  Orçamento já semeado (${existing.length} contas); nada a fazer no razão.`);
      const book = buildBook(args.today);
      const ids = await accountIdsFromServer();
      seedLocalState({ book, url: args.url, password: args.password, budget, accountIds: ids });
      await finish(args, budget, recreated);
      return;
    }

    const book = buildBook(args.today);
    const ids = await seedCatalog(book);
    const scheduleIds = await seedSchedules(book.schedules, ids);
    const transactions = await seedTransactions(book.entries, ids, scheduleIds);
    const cells = await seedBudgets(book.budgets, ids.categoryIds);
    await syncWithRetry();

    say(`✅ ${Object.keys(ids.accountIds).length} contas · ${Object.keys(ids.categoryIds).length} categorias · `
      + `${Object.keys(ids.payeeIds).length} favorecidos · ${Object.keys(scheduleIds).length} agendamentos`);
    say(`✅ ${transactions} lançamentos (sem contar as contrapartes de transferência) · ${cells} células de orçamento`);

    seedLocalState({ book, url: args.url, password: args.password, budget, accountIds: ids.accountIds });
    await finish(args, budget, recreated);
  } finally {
    await api.shutdown().catch(() => {});
  }
}

/**
 * Ids reais das contas quando o orçamento já existia (casamento pelo nome).
 */
async function accountIdsFromServer() {
  const accounts = await api.getAccounts();
  /** @type {Record<string, string>} */
  const ids = {};
  for (const [id, name] of ACCOUNTS) {
    const found = accounts.find(a => a.name === String(name));
    if (found) ids[String(id)] = found.id;
  }
  return ids;
}

/**
 * Aviso ao daemon no fim da semeadura.
 * @param {ReturnType<typeof parseArgs>} args @param {any} budget @param {boolean} recreated
 */
async function finish(args, budget, recreated) {
  if (recreated) say(`🔄 Orçamento novo: ${budget.groupId}`);
  if (!args.reload) { say('↩️  --no-reload: o daemon não foi avisado.'); return; }
  const result = await reloadDaemon({
    frontendUrl: DEFAULTS.frontendUrl, password: DEFAULTS.frontendPassword, restart: recreated,
  });
  say(result.ok
    ? `🔔 Daemon avisado (${result.route}).`
    : `ℹ️  Daemon não respondeu ainda (${result.reason}); sobe já com os dados novos.`);
}

if (require.main === module) {
  main().catch(error => {
    warn(`semeador do demo: ${error?.stack || error}`);
    process.exitCode = 1;
  });
}

module.exports = {
  parseArgs, clearDefaultCatalog, bootstrapServer, demoBudgets, deleteDemoBudgets, createDemoBudget,
  prepareDemoBudget, useTrackingMode, seedCatalog, seedSchedules, seedTransactions, seedBudgets,
  seedLocalState, reloadDaemon, syncWithRetry, main, DEFAULTS, DATA_DIR,
};
