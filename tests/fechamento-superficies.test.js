'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { boundary, CLOSED, CURRENT, harness, install, readRoutes, sum, variant } =
  require('./_fechamento-superficies.js');
const { checkInventory } = require('./_fechamento-inventario.js');
const { checkCashDays, checkPayloads, checkScheduleMonths, readTools } = require('./_fechamento-fronteiras.js');
const { AGENDA, CONTAS, DASH, EVOLUCAO, HIST, MES, PLANO, PROJ, TX, centavos,
  checkMeasures, checkProjection, measures } = require('./_fechamento-medidas.js');

const HOLERITE = 'GET /api/holerite';
const compared = new Set([AGENDA, CONTAS, DASH, EVOLUCAO, HIST, MES, PLANO, PROJ, TX]);

async function read(month, all = false) {
  const routes = await readRoutes(month, route => all || compared.has(route));
  const { defaultSources, runTool } = require('../daemon/mcp-tool-calls.js');
  const actual = require('../actual');
  const { fetchForecastWithContext } = require('../actual/projecao-emitida.js');
  const { buildBudgetForecastDocument } = require('../email/budget-forecast.js');
  const { buildMonthlySpendingDocument } = require('../email/monthly-spending.js');
  const sources = defaultSources();
  const mcp = {};
  for (const [name, args] of Object.entries({
    resumo_mes: { mes: month }, plano: { mes: month }, listar_contas: { incluirEncerradas: true },
    previsao_saldo: {}, agendamentos: {}, dividas: {},
    buscar_transacoes: { from: month + '-01', to: month + (month === CURRENT ? '-15' : '-28'), limit: 50 },
  })) mcp[name] = await runTool(sources, name, args);
  const { data } = await fetchForecastWithContext();
  const { snapshots, rawByMonth } = await actual.loadBudgetContext([month]);
  const snapshot = snapshots.get(month);
  const report = actual.fetchMonthlySpendingReport(month, undefined, 0, { budgetSnapshot: snapshot });
  const email = {
    forecast: buildBudgetForecastDocument(data, { publicUrl: '' }),
    spending: buildMonthlySpendingDocument(report),
    snapshot,
    allocated: sum(snapshot.groups.filter(group => !group.isIncome), group =>
      sum(group.categories, category => category.allocated)),
    monthOpening: actual.fetchCashOpeningBalance(undefined, 20260901),
  };
  return { routes, mcp, month, current: month === CURRENT, email, sdkMonth: rawByMonth.get(month) };
}

function checkIdentity(data, db) {
  const accounts = data.mcp.listar_contas;
  if (data.current) {
    const cash = data.routes[PROJ].accountCash.accounts.filter(account => account.tipo === 'caixa');
    assert.ok(cash.length > 0);
    for (const account of cash) assert.equal(account.limite, 0, account.id);
  }
  const page = data.routes[CONTAS].accounts;
  for (const row of data.routes[TX].transactions) {
    const original = db.prepare('SELECT transferred_id, description, amount FROM transactions WHERE id = ?').get(row.id);
    assert.equal(row.amount, original.amount, row.id);
    assert.equal(row.payeeId, original.description, row.id);
    if (original.transferred_id) {
      const peer = db.prepare('SELECT id, acct, amount, transferred_id FROM transactions WHERE id = ?')
        .get(original.transferred_id);
      assert.equal(row.transferId, peer.id, row.id);
      assert.equal(row.transferAccountId, peer.acct, row.id);
      assert.equal(peer.amount, -row.amount, row.id);
      assert.equal(peer.transferred_id, row.id, row.id);
    }
  }
  const shown = new Set(data.routes[TX].transactions.map(row => row.id));
  const ledgerRows = db.prepare(`SELECT id FROM transactions WHERE date / 100 = ?
    AND tombstone = 0 AND isParent = 0`).all(Number(data.month.replace('-', '')));
  assert.deepEqual([...shown].sort(), ledgerRows.map(row => row.id).sort(), 'lançamentos do mês por ID');
  const nativeAt = db.prepare(`SELECT COALESCE(SUM(amount), 0) AS amount FROM transactions
    WHERE acct = ? AND date <= ? AND tombstone = 0 AND isParent = 0`);
  for (const account of page.onBudget) {
    const cutoff = Number(account.balanceAsOf.replaceAll('-', ''));
    assert.equal(account.balance, nativeAt.get(account.id, cutoff).amount, account.id);
  }
  for (const row of accounts.rows) {
    const ledger = db.prepare('SELECT closed FROM accounts WHERE id = ?').get(row.id);
    assert.ok(ledger, row.id);
    assert.equal(row.closed, Boolean(ledger.closed), row.id);
    if (data.current && !row.closed) {
      const peer = [...page.onBudget, ...page.offBudget].find(account => account.id === row.id);
      assert.equal(centavos(row.balance), peer?.balance ?? null, row.id);
    }
  }
  const brl = accounts.rows.filter(row => !row.closed && row.currency === 'BRL');
  const usd = accounts.rows.filter(row => !row.closed && row.currency === 'USD');
  const known = brl.every(row => row.balance != null);
  assert.equal(accounts.balancesAvailable, known);
  assert.equal(centavos(accounts.balanceTotalBrl), known ? sum(brl, row => centavos(row.balance)) : null);
  for (const row of data.mcp.buscar_transacoes.rows) {
    assert.equal(row.payeeId, db.prepare('SELECT description FROM transactions WHERE id = ?').get(row.id).description);
    if (row.payeeId == null) {
      assert.equal(row.payee, null, row.id);
      assert.equal(row.payeeMissing, true, row.id);
    }
  }
  assert.equal(centavos(accounts.usd.total), sum(usd, row => centavos(row.balance)));
}

function checkBudgetAndPayroll(data, db) {
  const raw = data.sdkMonth;
  const totals = data.mcp.resumo_mes.totals;
  const plan = data.routes[PLANO];
  const envelope = plan.budgetSemantics.mode === 'envelope';
  const groups = raw.categoryGroups.filter(group => group.id !== 'g_xfers' && !group.is_income);
  assert.equal(centavos(totals.budgeted), (envelope ? -1 : 1) * sum(groups, group => group.budgeted));
  if (!data.current) {
    assert.equal(centavos(totals.spent), sum(groups, group => group.spent));
    assert.equal(centavos(totals.balance), sum(groups, group => group.balance));
  }
  const investment = plan.investimento;
  const deposits = db.prepare(`SELECT COALESCE(SUM(amount), 0) AS amount FROM transactions
    WHERE acct = ? AND date / 100 = ? AND isParent = 0 AND transferred_id IS NOT NULL
    AND date <= 20260915`).get(investment.accountId, Number(data.month.replace('-', ''))).amount;
  const document = require('../actual/holerite.js').payslipStore.read();
  const regular = Object.values(document.holerites).filter(slip => slip.competencia === data.month && slip.tipo === 'mensal');
  const pension = sum(regular, slip => sum(slip.rubricas.filter(item =>
    item.tipo === 'desconto' && item.natureza === 'previdencia'), item => item.valor));
  assert.equal(investment.netContribution, deposits + pension, 'aporte lançado + previdência da folha regular');
  if (plan.payslipClosing) {
    assert.equal(plan.payslipClosing.retained, sum(plan.payslipClosing.terms, row => row.amount));
  }
}

function close(data, db) {
  checkMeasures(measures(data));
  checkProjection(data);
  checkIdentity(data, db);
  checkBudgetAndPayroll(data, db);
  checkGradeGroups(data.routes[HIST].grade);
  checkScheduleMonths(data.routes[AGENDA]);
  checkCashDays(data.routes[MES], db, data.month, data.current ? 20260915 : Number(data.month.replace('-', '') + '31'));
}

function checkGradeGroups(grade) {
  for (const bucket of grade.buckets) {
    const keys = new Set();
    for (const group of bucket.groups) {
      assert.ok(typeof group.key === 'string' && group.key.length, `${bucket.key}: ${group.grp}`);
      assert.ok(!keys.has(group.key), `${bucket.key}: identidade repetida ${group.key}`);
      keys.add(group.key);
      if (group.key.startsWith('synthetic:')) {
        assert.ok(!bucket.groups.some(other => other !== group && other.grp === group.grp),
          `${bucket.key}: grupo sintético duplica ${group.grp}`);
      }
    }
  }
}

function measuredParts(data) {
  const readings = measures(data);
  return Object.fromEntries([
    'receita bancária', 'receita para resultado', 'despesa operacional líquida',
    'resultado realizado', 'aportes líquidos', 'receita-base',
  ].map(name => [name, Object.values(readings[name])[0]]));
}

function transfer(db, id, amount, date, peerDate = date, parent = null) {
  const insert = db.prepare(`INSERT INTO transactions
    (id, acct, amount, date, description, transferred_id, isChild, parent_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  insert.run(id, 'abc123', -amount, date, 'p_cartao', id + '-par', parent ? 1 : 0, parent);
  insert.run(id + '-par', 'cartao', amount, peerDate, 'p_abc', id, 0, null);
}

function split(db, id, transferAmount) {
  const row = db.prepare('SELECT acct, amount, date, category, description FROM transactions WHERE id = ?').get(id);
  db.prepare('UPDATE transactions SET isParent = 1, category = NULL, amount = amount - ? WHERE id = ?')
    .run(transferAmount, id);
  const child = db.prepare(`INSERT INTO transactions (id, acct, amount, date, category, description, isChild, parent_id)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?)`);
  const first = Math.trunc(row.amount / 3);
  for (const [index, amount] of [first, row.amount - first].entries()) {
    child.run(`${id}-${index}`, row.acct, amount, row.date, row.category, row.description, id);
  }
  transfer(db, id + '-interno', transferAmount, row.date, row.date, id);
}

const REESCRITAS = {
  'transferências de mesmo valor e datas diferentes': db => {
    transfer(db, 'interna-1', 8273, 20260810);
    transfer(db, 'interna-2', 8273, 20260810, 20260812);
  },
  'split de uma despesa com transferência': db => split(db, 'aluguel', 813),
  'caixa, acentos e nomes duplicados': db => db.exec(`
    UPDATE payees SET name = 'PÊSSOA c' WHERE id = 'p_pessoa_c';
    UPDATE accounts SET name = 'Cônta repetida' WHERE id IN ('abc123', 'antiga');
    UPDATE categories SET name = 'Despesa repetida' WHERE id IN ('c_aluguel', 'c_mercado');
  `),
  'outras transferências com nome de propriedade herdada': db =>
    db.exec("UPDATE categories SET name = '__proto__' WHERE id = 'c_emprestimos'"),
  'ordem física e de apresentação': db => db.exec(`
    CREATE TEMP TABLE copia AS SELECT * FROM transactions ORDER BY id DESC;
    DELETE FROM transactions;
    INSERT INTO transactions SELECT * FROM copia;
    UPDATE categories SET sort_order = -rowid;
    UPDATE category_groups SET sort_order = -rowid;
  `),
  'nomes arbitrários de grupos e categorias': db => db.exec(`
    UPDATE category_groups SET name = 'constructor' WHERE id = 'g_oculto';
    UPDATE category_groups SET name = '__proto__' WHERE id = 'g_pessoal';
    UPDATE categories SET name = '__proto__' WHERE id = 'c_mercado';
    UPDATE categories SET name = 'toString' WHERE id = 'c_aluguel';
  `),
  'grupo real Outros junto de despesas sem categoria': db =>
    db.exec("UPDATE category_groups SET name = 'Outros' WHERE id = 'g_pessoal'"),
  'grupos homônimos no mesmo bucket': db => db.exec(`
    UPDATE category_groups SET name = 'Moradia' WHERE id = 'g_encargos';
  `),
  'lançamento fora do corte e em outra moeda': db => db.exec(`
    UPDATE transactions SET amount = amount * 3 WHERE acct = 'usd';
    UPDATE transactions SET amount = amount - 39703 WHERE id IN ('parcela-futura', 'parcela-outubro');
  `),
};

async function checkPhysicalOrder(db) {
  const readAll = async () => ({ ...await readRoutes(CLOSED), ...await readTools(CLOSED) });
  const before = await readAll();
  await variant(db, changed => changed.exec(`
    CREATE TEMP TABLE reverse_order AS SELECT * FROM transactions ORDER BY rowid DESC;
    DELETE FROM transactions;
    INSERT INTO transactions SELECT * FROM reverse_order;
  `), async () => checkPayloads(before, await readAll(), 'ordem física do razão'));
}

async function checkSkippedSchedules(t, baseline) {
  const { scheduleOccurrencesStore } = require('../actual/schedule-occurrences.js');
  const read = scheduleOccurrencesStore.read;
  const items = baseline.routes[AGENDA].items.filter(row => row.next?.dueDate && row.inCost && row.direction === 'out');
  assert.ok(items.length > 0);
  const readMock = t.mock.method(scheduleOccurrencesStore, 'read', () => {
    const original = read();
    const schedules = { ...original.schedules };
    for (const { id, next } of items) {
      const item = schedules[id];
      schedules[id] = { nextDate: next.dueDate, ...item,
        occurrences: { ...item?.occurrences, [next.dueDate]: { status: 'pulada', source: 'pular' } } };
    }
    return { ...original, schedules };
  });
  try {
    const routes = await readRoutes(CURRENT, route => route === AGENDA);
    const payload = routes[AGENDA];
    const skipped = payload.months.flatMap(month => month.occurrences.filter(row => row.status === 'skipped'));
    for (const { id, next } of items) {
      assert.ok(skipped.some(row => row.id === id && row.date === next.dueDate), `ocorrência pulada ${id}`);
    }
    checkScheduleMonths(payload);
  } finally {
    readMock.mock.restore();
  }
}

async function checkScheduleRanges(db) {
  const rules = db.prepare('SELECT rule FROM schedules WHERE completed = 0 AND tombstone = 0').all();
  const calls = [];
  boundary.getScheduleDates = async (rule, options) => {
    calls.push({ rule, options });
    throw new Error('projeção do SDK indisponível no razão sintético');
  };
  try {
    await variant(db, changed => {
      const update = changed.prepare(`UPDATE rules SET conditions = json_set(conditions,
        '$[3].value.endMode', 'after_n_occurrences', '$[3].value.endOccurrences', ?) WHERE id = ?`);
      for (const [index, { rule }] of rules.entries()) update.run(index + 2, rule);
    }, async () => {
      const payload = (await readRoutes(CURRENT, route => route === AGENDA))[AGENDA];
      assert.equal(payload.items.length, rules.length);
      const bounded = calls.filter(call => call.options.count != null);
      for (const [index] of rules.entries()) {
        const count = index + 2;
        assert.ok(bounded.some(({ rule, options }) => options.count === count && rule.endOccurrences === count
          && options.start === rule.start && options.end == null), `janela de ${count} ocorrências da regra`);
      }
      checkScheduleMonths(payload);
    });
  } finally {
    boundary.getScheduleDates = null;
  }
}

async function checkPatrimony(t, db) {
  const { accountCurrency } = require('../lib/format-shared.js');
  const { defaultSources, runTool } = require('../daemon/mcp-tool-calls.js');
  const { buildNetWorthSnapshot } = require('../actual/insights.js');
  const foreign = db.prepare('SELECT id, name FROM accounts WHERE closed = 0').all()
    .filter(row => accountCurrency(row.name) === 'USD');
  assert.ok(foreign.length > 0);
  let rate = null;
  const quote = t.mock.method(require('../actual/indicadores.js'), 'dolarPtax', () =>
    rate == null ? null : { value: rate, refDate: CURRENT + '-15' });
  try {
    for (const sign of [1, -1]) {
      await variant(db, changed => {
        const set = changed.prepare('UPDATE transactions SET amount = ? * abs(amount) WHERE acct = ?');
        for (const { id } of foreign) set.run(sign, id);
      }, async () => {
        for (rate of [null, 4.1739]) {
          const routes = await readRoutes(CURRENT, route => route === CONTAS);
          const data = routes[CONTAS];
          const { onBudget, offBudget } = data.accounts;
          const asBalances = rows => Object.fromEntries(rows.map(row => [row.id, row]));
          const all = [...onBudget, ...offBudget];
          const native = currency => sum(all.filter(row => accountCurrency(row.name) === currency), row => row.balance);
          const usd = native('USD');
          assert.equal(Math.sign(usd), sign);
          const converted = rate == null ? null : Math.round(usd * rate);
          const total = native('BRL') + (converted ?? 0);
          const mcp = await runTool(defaultSources(), 'patrimonio', {});
          assert.equal(centavos(mcp.usd.total), usd, 'saldo USD na moeda da conta');
          assert.equal(centavos(mcp.usd.convertedBrl), converted, 'conversão USD com sinal e cotação');
          assert.equal(centavos(mcp.netWorth), total, 'patrimônio MCP');
          assert.equal(centavos(mcp.assets - mcp.liabilities), total, 'ativos menos passivos do MCP');
          const mail = buildNetWorthSnapshot(asBalances(onBudget), asBalances(offBudget), {}, new Date(), { ptax: rate });
          assert.equal(mail.current, total, 'patrimônio do e-mail');
        }
      });
    }
  } finally {
    quote.mock.restore();
  }
}

async function checkCreditFromLedger(db, baseline) {
  const { defaultSources, runTool } = require('../daemon/mcp-tool-calls.js');
  const { actualBudget } = require('../config/config.js');
  const cash = baseline.routes[PROJ].accountCash;
  const banks = cash.accounts.filter(row => row.tipo === 'caixa');
  const configured = actualBudget.contas.find(row => banks.some(bank => bank.id === row.id));
  assert.ok(configured);
  const opening = sum(banks, bank => bank.balance);
  const originalLimit = configured.chequeEspecial;
  const tomorrow = require('../lib/dates.js').addDays(cash.asOf, 1);
  try {
    for (const limit of [0, 11317]) {
      configured.chequeEspecial = limit || undefined;
      const positions = [-1, 0, 1].flatMap(gap => [{ gap, future: false }, { gap, future: true }]);
      for (const { gap, future } of positions) {
        const headroom = future ? 191 : gap;
        await variant(db, changed => {
          changed.exec('UPDATE schedules SET tombstone = 1');
          const insert = changed.prepare(`INSERT INTO transactions (id, acct, date, amount)
            VALUES (?, ?, ?, ?)`);
          insert.run('abertura-reescrita', configured.id, Number(cash.asOf.replaceAll('-', '')), headroom - limit - opening);
          if (future) insert.run('movimento-do-dia-seguinte', configured.id, Number(tomorrow.replaceAll('-', '')), gap - headroom);
        }, async () => {
          const routes = await readRoutes(CURRENT, route => route === EVOLUCAO);
          const expected = { limiteConsiderado: limit, disponivel: Math.max(0, headroom),
            creditoEsgotadoHoje: headroom <= 0, primeiraDataEsgotamento: future && gap <= 0 ? tomorrow : null };
          const scenario = await runTool(defaultSources(), 'simular_cenario', {});
          assert.ok(scenario.janela60Dias.disponivel);
          const mcp = scenario.janela60Dias.antes;
          for (const [field, value] of Object.entries(expected)) {
            const message = `crédito com margem de ${gap} centavo(s): ${field}`;
            const web = routes[EVOLUCAO].creditEnd;
            const ledgers = [web[field], typeof value === 'number' ? centavos(mcp[field]) : mcp[field]];
            assert.deepEqual(ledgers, [value, value], message);
          }
        });
      }
    }
  } finally {
    configured.chequeEspecial = originalLimit;
  }
}

async function checkFutureCash(db) {
  const { actualBudget } = require('../config/config.js');
  const month = '2026-10';
  const accept = route => route === MES || route === DASH;
  const before = await readRoutes(month, accept);
  const expenses = db.prepare(`
    SELECT s.id, r.id AS rule FROM rules r JOIN schedules s ON s.rule = r.id
    WHERE json_extract(r.conditions, '$[2].value') < 0 AND s.completed = 0
  `).all();
  assert.ok(expenses.length > 0);
  const old = actualBudget.debtCategories;
  actualBudget.debtCategories = [{ id: 'c_emprestimos', tipo: 'categoria' }];
  try {
    await variant(db, changed => {
      // Os agendamentos continuam vencendo no mesmo dia e pelo mesmo valor.
      // A conta de destino vira uma terceira parte, em vez de uma conta própria.
      const reclassify = changed.prepare(`UPDATE rules SET
        conditions = json_set(conditions, '$[0].value', 'p_pessoa_c'),
        actions = '[{"field":"category","op":"set","value":"c_emprestimos"}]' WHERE id = ?`);
      for (const { rule } of expenses) reclassify.run(rule);
      changed.exec("UPDATE categories SET name = 'Reclassificada' WHERE id = 'c_emprestimos'");
    }, async () => {
      const routes = await readRoutes(month, accept);
      const { upcoming, scheduled } = routes[DASH];
      for (const { id } of expenses) {
        assert.ok(upcoming.some(row => row.id === id), `saída externa agendada: ${id}`);
      }
      const forecast = routes[MES].timeline.days.map(day => day.forecast);
      assert.equal(scheduled.income, before[DASH].scheduled.income, month);
      assert.equal(scheduled.net, scheduled.income - scheduled.expense, month);
      assert.equal(scheduled.technical, sum(forecast, day => day.technical), month);
      assert.equal(sum(upcoming, row => row.amount), scheduled.net + scheduled.technical, month);
    });
  } finally {
    actualBudget.debtCategories = old;
  }
}

async function checkVariants(db, baseline) {
  const original = measuredParts(baseline);
  for (const [name, edit] of Object.entries(REESCRITAS)) {
    await variant(db, edit, async () => {
      const data = await read(CLOSED);
      close(data, boundary.db);
      const accountTypes = report => Object.fromEntries(report.mcp.listar_contas.rows.map(row => [row.id, row.type]));
      assert.deepEqual(accountTypes(data), accountTypes(baseline), name);
      assert.deepEqual(measuredParts(data), original, name);
      assert.deepEqual(data.mcp.resumo_mes.totals, baseline.mcp.resumo_mes.totals, name);
    });
  }
  const extra = 137;
  await variant(db, changed => changed.prepare("UPDATE transactions SET amount = amount - ? WHERE id = 'aluguel'").run(extra),
    async () => {
      const data = await read(CLOSED);
      close(data, boundary.db);
      assert.deepEqual(measuredParts(data), {
        ...original,
        'despesa operacional líquida': original['despesa operacional líquida'] + extra,
        'resultado realizado': original['resultado realizado'] - extra,
      });
    });
  if (boundary.mode === 'envelope') {
    const plan = baseline.routes[PLANO];
    const sections = require('../web/plano-model.js').plannedSections(plan);
    for (const section of sections) {
      const zone = { fixed: 'fixos', guiltFree: 'guiltFree', other: 'other' }[section.key];
      assert.equal(section.planned, plan[zone].budgeted, `Plano soma a alocação com sinal em ${section.key}`);
    }
  }
}

async function checkContributionSigns(db) {
  const { dailyBudgetGoals } = require('../actual/budget.js');
  for (const amount of [21938, 0, -7340]) {
    await variant(db, changed => {
      const edit = changed.prepare('UPDATE transactions SET amount = ? WHERE id = ?');
      edit.run(-amount, 'aporte-reserva');
      edit.run(amount, 'aporte-reserva-par');
    }, async () => {
      const routes = await readRoutes(CLOSED, route => route === PLANO || route === DASH);
      const plan = routes[PLANO];
      assert.equal(plan.reserva.netFlow, amount);
      assert.equal(dailyBudgetGoals(plan).savingsContributed, amount);
      assert.equal(routes[DASH].allocation.monthResult.aportes, plan.investimento.netFlow + amount);
    });
  }
}

function checkFunding(data) {
  const plan = data.routes[PLANO];
  const zones = [plan.fixos, plan.guiltFree, plan.other];
  const categories = zones.flatMap(zone => zone.groups.flatMap(group => group.categories));
  for (const category of categories) {
    assert.equal(category.capacity, category.allocated + category.carriedIn, category.id);
    const contract = data.email.snapshot.groups.flatMap(group => group.categories)
      .find(row => row.id === category.id);
    assert.equal(category.available, category.capacity - contract.netActivity, category.id);
    if (category.capacity < 0) {
      const line = data.email.spending.text.split('\n').find(line => line.includes(category.name + ':'));
      if (!data.current) {
        assert.ok(line, category.name);
        assert.match(line, /capacidade −R\$/u, category.name);
      }
    }
    if (category.state === 'drawdown') {
      const notice = plan.attention.find(item => item.name === category.name && item.type === 'drawdown');
      assert.equal(notice.amount, category.spent - category.allocated, category.id);
    }
  }
}

async function checkMissingBudget() {
  const model = require('../web/plano-model.js');
  const { defaultSources, runTool } = require('../daemon/mcp-tool-calls.js');
  const ready = boundary.months;
  try {
    for (const month of [CLOSED, CURRENT, '2026-10']) {
      boundary.months = ready.filter(candidate => candidate !== month);
      const routes = await readRoutes(month, route => route === PLANO || route === PROJ);
      const plan = routes[PLANO];
      assert.equal(plan.budgetSemantics.available, false, month);
      assert.ok(plan.budgetSemantics.reason, month);
      assert.equal(plan.incomplete, true, month);
      assert.equal(model.expenseView(plan).funded, null, month);
      if (plan.regime === 'future') {
        for (const pillar of model.pillarViews(plan, false).filter(item => item.mode === 'cap')) {
          const label = `${month}: teto de ${pillar.key} sem snapshot`;
          assert.equal(pillar.amount, null, label);
          assert.equal(pillar.pct, null, label);
          assert.equal(pillar.ok, null, label);
          assert.equal(pillar.state, 'unavailable', label);
        }
      }
      for (const field of ['toBudget', 'allocated']) assert.equal(plan.budgetSemantics[field], null, month);
      const forecast = routes[PROJ].months.find(row => row.ym === Number(month.replace('-', '')));
      if (forecast) {
        assert.equal(forecast.fundingAvailable, false, month);
        for (const field of ['toBudget', 'fundedExpenses', 'fundingGap']) assert.equal(forecast[field], null, month);
      }
      if (month <= CURRENT) await assert.rejects(runTool(defaultSources(), 'resumo_mes', { mes: month }), /month does not exist/);
    }
  } finally {
    boundary.months = ready;
  }
}

async function checkUnknownBalances(data) {
  const { defaultSources, runTool } = require('../daemon/mcp-tool-calls.js');
  const sources = defaultSources();
  const balances = await sources.accountBalances();
  const known = data.mcp.listar_contas.rows.filter(row => row.balance != null && !row.closed);
  for (const row of known) {
    const missing = balances.filter(balance => balance.id !== row.id);
    const payload = await runTool({ ...sources, accountBalances: async () => missing }, 'listar_contas', {});
    const omitted = payload.rows.find(account => account.id === row.id);
    assert.equal(omitted.balance, null, row.id);
    assert.equal(omitted.clearedBalance, null, row.id);
    if (row.currency === 'USD') {
      assert.equal(payload.usd.total, null, row.id);
      assert.equal(payload.usd.convertedBrl, null, row.id);
    } else {
      assert.equal(payload.balanceTotalBrl, null, row.id);
      assert.equal(payload.balancesAvailable, false, row.id);
    }
  }
}

async function checkAccountTypeIdentity(db, data) {
  const { defaultSources, runTool } = require('../daemon/mcp-tool-calls.js');
  const roles = rows => Object.fromEntries(rows.map(row => [row.id, row.type]));
  await variant(db, changed => {
    const { accountCurrency } = require('../lib/format-shared.js');
    const rename = changed.prepare('UPDATE accounts SET name = ? WHERE id = ?');
    for (const { id, name } of changed.prepare('SELECT id, name FROM accounts').all()) {
      rename.run(`Conta sem indicação de papel (${accountCurrency(name)})`, id);
    }
  }, async () => {
    const renamed = await runTool(defaultSources(), 'listar_contas', { incluirEncerradas: true });
    assert.deepEqual(roles(renamed.rows), roles(data.mcp.listar_contas.rows), 'papel da conta após renomear');
  });
}

async function checkTransferCoverage() {
  const { defaultSources, runTool } = require('../daemon/mcp-tool-calls.js');
  const sources = defaultSources();
  const pending = () => runTool(sources, 'pendencias', {});
  const baseline = await pending();
  assert.equal(baseline.transferenciasPendentes.count, 0, 'razão completo sem pendências');
  for (const { id } of require('../config/config.js').actualBudget.accounts) {
    boundary.unreadAccount = id;
    try {
      const degraded = await pending();
      assert.equal(degraded.transferenciasPendentes, null, `pendências com conta indisponível: ${id}`);
    } finally {
      boundary.unreadAccount = null;
    }
  }
}

async function checkUncategorizedCredit(db, baseline) {
  // Cruzar zero mantém o sinal de reembolso no realizado. Somente o gasto
  // sem planejamento do Envelope tem piso em zero.
  const extra = 5000;
  await variant(db, changed => changed.prepare(
    "UPDATE transactions SET amount = amount + ? WHERE id = 'sem-categoria-credito'",
  ).run(extra), async () => {
    const data = await read(CLOSED);
    close(data, boundary.db);
    assert.equal(data.routes[PLANO].expenses.total, baseline.routes[PLANO].expenses.total - extra);
  });
}

async function checkMissingBudgetFields() {
  const { defaultSources, runTool } = require('../daemon/mcp-tool-calls.js');
  const sources = defaultSources();
  const fields = ['totalIncome', 'totalSpent', 'totalBalance', 'totalBudgeted',
    'incomeAvailable', 'lastMonthOverspent', 'forNextMonth', 'toBudget', 'fromLastMonth', 'categoryGroups'];
  const omitNested = [
    raw => delete raw.categoryGroups.find(group => group.is_income).received,
    raw => delete raw.categoryGroups.find(group => !group.is_income).categories[0].spent,
    raw => delete raw.categoryGroups.find(group => !group.is_income).categories[0].balance,
    raw => delete raw.categoryGroups.find(group => !group.is_income).categories[0].budgeted,
    raw => delete raw.categoryGroups.find(group => !group.is_income).categories[0].carryover,
  ];
  try {
    for (const omit of [...fields.map(field => raw => delete raw[field]), ...omitNested]) {
      boundary.alter = raw => {
        if (raw.month === CLOSED) omit(raw);
        return raw;
      };
      const routes = await readRoutes(CLOSED, route => route === PLANO || route === DASH);
      for (const payload of Object.values(routes)) {
        assert.equal(payload.budgetSemantics.available, false);
        assert.equal(payload.budgetSemantics.reason, 'snapshot_invalid');
        assert.equal(payload.budgetSemantics.allocated, null);
        assert.equal(payload.budgetSemantics.toBudget, null);
      }
      await assert.rejects(runTool(sources, 'resumo_mes', { mes: CLOSED }), /month is unavailable/);
    }
  } finally {
    boundary.alter = raw => raw;
  }
}

async function checkMissingTransactions() {
  const { defaultSources, runTool } = require('../daemon/mcp-tool-calls.js');
  const sources = defaultSources();
  const rows = await sources.transactions(CLOSED);
  const args = { from: CLOSED + '-01', to: CLOSED + '-31', limit: 50 };
  const expected = await runTool(sources, 'buscar_transacoes', args);
  for (const selected of expected.rows) {
    const transactions = async () => rows.map(row => row.id === selected.id ? { ...row, amount: null } : row);
    const payload = await runTool({ ...sources, transactions }, 'buscar_transacoes', args);
    assert.equal(payload.partial, true, selected.id);
    assert.equal(payload.missingAmount, 1, selected.id);
    assert.equal(payload.rows.find(row => row.id === selected.id)?.amount ?? null, null, selected.id);
  }
}

async function checkLargestExpense(db) {
  const model = require('../web/transacoes-model.js');
  for (const amount of [90000, 230000]) {
    await variant(db, changed => changed.prepare("UPDATE transactions SET amount = ? WHERE id = 'estorno-salario'")
      .run(-amount), async () => {
      const rows = (await readRoutes(CLOSED, route => route === TX))[TX].transactions;
      const expenses = rows.filter(row => row.flowKind === 'despesa' && row.amount < 0);
      const expected = Math.min(...expenses.map(row => row.amount));
      assert.equal(model.aggregate(rows).largestExpense.amount, expected);
    });
  }
}

async function checkUnknownDebts(data) {
  const account = data.routes[CONTAS].accounts.onBudget.find(row => row.isCreditCard);
  const { defaultSources, runTool } = require('../daemon/mcp-tool-calls.js');
  const sources = defaultSources();
  for (const balance of [null, -31008, 0]) {
    // Três estados no formato da fonte de Contas, com a identidade de uma
    // conta do razão. A fronteira pública precisa preservar o desconhecido.
    const debts = async () => ({ accounts: {}, debts: { cards: [{ accountId: account.id, name: account.name, balance }] } });
    const payload = await runTool({ ...sources, debts }, 'dividas', {});
    assert.equal(payload.rows[0].balance, balance == null ? null : balance / 100);
    assert.equal(payload.rows[0].owed, balance == null ? null : Math.max(0, -balance) / 100);
  }
}

function changedOffBudgetBalances(db, configured) {
  const byId = new Map(configured.map(row => [row.id, row.name]));
  const { accountCurrency } = require('../lib/format-shared.js');
  return db.prepare(`
    SELECT a.id, a.name, SUM(t.amount) AS balance FROM accounts a JOIN transactions t ON t.acct = a.id
    WHERE a.offbudget = 1 AND a.closed = 0 AND t.date < 20260901 AND t.isParent = 0 AND t.tombstone = 0
    GROUP BY a.id
  `).all().filter(row => byId.has(row.id) && accountCurrency(row.name) === 'BRL')
    .map(row => [byId.get(row.id), row.balance + 179]);
}

async function checkSnapshotIdentity(db) {
  const { saveState } = require('../lib/state.js');
  const accountsConfig = require('../config/config.js').actualBudget.accounts;
  await variant(db, changed => changed.exec(`
    INSERT INTO accounts (id, name, offbudget) VALUES ('usd-segunda', 'Segunda (USD)', 1);
    INSERT INTO transactions (id, acct, amount, date) VALUES ('saldo-usd-2', 'usd-segunda', 999, 20260810);
  `), async () => {
    try {
      accountsConfig.push({ id: 'usd-segunda', name: 'Segunda (USD)' });
      const byId = { 'usd-segunda': -8341, usd: 3891 };
      const entry = { balance: sum(Object.values(byId), value => value), ptax: 5.37, byId };
      const closing = Object.fromEntries(changedOffBudgetBalances(boundary.db, accountsConfig));
      assert.ok(Object.keys(closing).length > 0);
      saveState({ netWorthHistory: {
        '2026-07': 100001, [CLOSED]: { total: 100002, balances: { abc123: 100002, ...closing }, usd: entry },
      } });
      const result = await readRoutes(CLOSED, route => route === CONTAS || route === HIST);
      const accounts = result[CONTAS].accounts;
      for (const [id, expected] of Object.entries(byId)) {
        const row = [...accounts.onBudget, ...accounts.offBudget].find(account => account.id === id);
        assert.equal(row.balance, expected, id);
        assert.equal(row.balanceSource, 'fechamento', id);
      }
      for (const account of accounts.offBudget) {
        if (!Object.hasOwn(closing, account.name)) continue;
        assert.equal(account.balance, closing[account.name], account.id);
        assert.equal(account.balanceSource, 'fechamento', account.id);
        delete closing[account.name];
      }
      assert.deepEqual(Object.keys(closing), [], 'contas BRL com retrato de fechamento');
      assert.equal(accounts.usdSnapshotTotal, entry.balance);
      assert.equal(result[HIST].netWorthEntries.find(row => row.month === CLOSED)?.unknown, true);
    } finally {
      accountsConfig.pop();
      saveState({ netWorthHistory: {} });
    }
  });
}

async function checkPensionLedger(db, baseline) {
  const { actualBudget } = require('../config/config.js');
  const document = require('../actual/holerite.js').payslipStore.read();
  const regular = Object.values(document.holerites).filter(slip => slip.tipo === 'mensal');
  const amounts = regular.flatMap(slip => slip.rubricas.filter(rubric =>
    rubric.tipo === 'desconto' && rubric.natureza === 'previdencia'));
  assert.ok(amounts.length > 0);
  const payroll = sum(amounts, row => row.valor);
  const { accountId } = baseline.routes[PLANO].investimento;
  const destinations = actualBudget.contas.filter(row =>
    ['investimento', 'reserva', 'previdencia'].includes(row.papel));
  assert.ok(destinations.length > 1 && destinations.some(row => row.id === accountId));
  const roles = destinations.map(row => row.papel);
  const payees = db.prepare('SELECT id FROM payees WHERE transfer_acct = ?');
  const bank = db.prepare(`
    SELECT a.id FROM payees p JOIN accounts a ON a.id = p.transfer_acct
    WHERE a.closed = 0 AND a.offbudget = 0 ORDER BY a.id
  `).get().id;
  const { month } = baseline;
  const date = Number(month.replace('-', '') + '13');
  try {
    for (const row of destinations) row.papel = 'previdencia';
    await variant(db, changed => {
      const insert = changed.prepare(`INSERT INTO transactions
        (id, acct, date, amount, description, transferred_id) VALUES (?, ?, ?, ?, ?, ?)`);
      // Dois aportes iguais: no máximo um pode representar a mesma retenção.
      for (const index of [1, 2]) {
        const debit = `aporte-adicional-${index}`;
        const credit = debit + '-par';
        insert.run(debit, bank, date, -payroll, payees.get(accountId).id, credit);
        insert.run(credit, accountId, date, payroll, payees.get(bank).id, debit);
      }
    }, async () => {
      for (const { id } of destinations) {
        boundary.alterPayslips = doc => ({ ...doc, naturezas: Object.fromEntries(amounts.map(rubric =>
          [rubric.codigo, { natureza: 'previdencia', conta: id, manual: true }])) });
        const result = await read(month);
        const plan = result.routes[PLANO];
        const { investimento } = plan;
        assert.equal(investimento.accountId, accountId);
        const expected = 2 * payroll + (id === accountId ? 0 : payroll);
        assert.equal(investimento.netContribution, expected, `folha e razão na conta ${id}`);
        assert.equal(result.routes[DASH].allocation.monthResult.aportes,
          expected + plan.reserva.netFlow, `aportes do Dashboard na conta ${id}`);
        const grade = result.routes[HIST].grade;
        assert.equal(grade.months.find(row => row.month === month).aportes,
          expected + plan.reserva.netFlow, `aportes do histórico na conta ${id}`);
      }
    });
  } finally {
    for (const [index, row] of destinations.entries()) row.papel = roles[index];
    boundary.alterPayslips = raw => raw;
  }
}

async function checkPayConference(db) {
  const read = async () => (await readRoutes('2026-06', route => route === HOLERITE))[HOLERITE];
  const baseline = await read();
  const model = require('../web/holerite-model.js');
  const doc = require('../actual/holerite.js').payslipStore.read();
  const rows = baseline.conference.items;
  const credits = new Set(rows.map(row => row.credit?.id));
  assert.equal(rows.length, Object.keys(doc.holerites).length);
  assert.equal(credits.size, rows.length);
  assert.ok(rows.every(row => row.status === 'ok' && row.credit && row.difference === 0));
  for (const target of rows) {
    await variant(db, changed => changed.prepare('UPDATE transactions SET amount = amount + ? WHERE id = ?')
      .run(179, target.credit.id), async () => {
      const result = await readRoutes('2026-06', route => route === HOLERITE || route === PLANO);
      const payload = result[HOLERITE];
      const items = payload.conference.items;
      const expectedMatched = rows.filter(row => row.key !== target.key);
      const payroll = result[PLANO].income.payroll;
      assert.equal(payroll.matchedRegularNet,
        sum(expectedMatched.filter(row => row.tipo === 'mensal'), row => row.credit.amount), target.key);
      const matchedExtraordinary = sum(expectedMatched.filter(row => row.tipo !== 'mensal'), row => row.credit.amount);
      assert.equal(payroll.extraordinaryCreditedNet, matchedExtraordinary, target.key);
      assert.equal(result[PLANO].allocation.extraordinaryIncome,
        payroll.state === 'regular' ? matchedExtraordinary : 0, `fonte extraordinária conciliada em ${target.key}`);
      const view = model.foldsView(payload).conference;
      const selected = items.find(item => item.key === target.key);
      assert.equal(selected.status, 'divergent', target.key);
      assert.equal(selected.difference, 179, target.key);
      assert.ok(view?.autoOpen && view.autoKey?.includes(target.key), target.key);
      assert.equal(items.filter(item => item.status === 'ok').length, rows.length - 1, target.key);
      for (const item of items) {
        const remaining = items.filter(row => row.key !== item.key);
        const reduced = model.foldsView({ ...payload, conference: { items: remaining } }).conference;
        assert.notEqual(view.summary, reduced?.summary, item.key);
      }
    });
  }
}

test('saldo agregado segue as duas pernas pelo dia em que cada uma afeta o banco', () => {
  const { accountCash } = require('../web/liquidez-model.js');
  const accounts = ['origem', 'destino'].map(id => ({ id, tipo: 'caixa', balance: 3000, limite: 0 }));
  const from = '2026-09-15';
  for (const destinationDate of [from, '2026-09-17']) {
    const events = [
      { id: 'envio', peerId: 'chegada', account: 'origem', transferAccount: 'destino', date: from, amount: -1700 },
      { id: 'chegada', peerId: 'envio', account: 'destino', transferAccount: 'origem', date: destinationDate, amount: 1700 },
    ];
    for (const rows of [events, [...events].reverse()]) {
      const { bank } = accountCash({ accounts, events: rows, asOf: from, end: '2026-09-30' });
      assert.equal(bank.opening, sum(accounts, account => account.balance));
      assert.equal(bank.own.minimum, bank.opening - (destinationDate === from ? 0 : 1700));
      assert.equal(bank.own.closing, bank.opening);
    }
  }
});

test('a identidade de um pagamento sobrevive a qualquer divisão ou ordem', () => {
  const { deriveOccurrences, coverageBySchedule } = require('../actual/schedule-occurrences.js');
  const date = 20260910;
  const next = 20261010;
  const representative = { id: 'grupo', date, accountId: 'conta', scheduleAccountId: 'conta', amount: -2300 };
  const peer = { id: 'contraparte', date, accountId: 'outra', scheduleAccountId: 'conta', amount: 500,
    peerId: 'saida' };
  const transferChild = { ...representative, id: 'saida', amount: -500, parentId: representative.id,
    isChild: true, peerId: peer.id };
  for (const size of [2, 4]) {
    const children = Array.from({ length: size }, (_, index) => ({
      ...representative, id: `parte-${index}`, parentId: representative.id, isChild: true, amount: -1800 / size,
    }));
    const other = { ...peer, id: 'sem-vinculo', peerId: null, amount: 500, date };
    const later = { ...representative, id: 'outro-mesmo-valor', date: 20260911 };
    const rows = [representative, ...children, transferChild, peer, other, later];
    for (const linked of [rows, [...rows].reverse()]) {
      const bySchedule = coverageBySchedule(new Map([['serie', linked]]));
      const following = later.date;
      const result = deriveOccurrences({ dates: [date, date, following, next], nextDateInt: next,
        linked: bySchedule.get('serie') });
      assert.deepEqual([...result.paidCounts], [[date, 2], [following, 1]]);
      assert.deepEqual([...result.paymentDueDates.keys()].sort(), rows.map(row => row.id).sort());
      for (const row of rows) assert.equal(result.paymentDueDates.get(row.id), row.date, row.id);
      const canonical = bySchedule.get('serie');
      assert.ok(canonical.find(row => row.id === transferChild.id).aliasIds.includes(peer.id));
      assert.ok(canonical.some(row => row.id === other.id));
    }
  }
});

test('fechamento financeiro em Tracking e Envelope', async t => {
  install(t);
  for (const mode of ['tracking', 'envelope']) {
    await t.test(mode, async t => {
      const db = harness(t, mode);
      boundary.mode = mode;
      const baseline = new Map();
      for (const month of ['2026-06', CLOSED, CURRENT]) {
        const data = await read(month, true);
        assert.equal(data.routes[PLANO].budgetSemantics.mode, mode);
        assert.equal(data.routes[PROJ].budgetMode, mode);
        close(data, db);
        checkInventory(data);
        if (mode === 'envelope') checkFunding(data);
        baseline.set(month, data);
      }
      await checkVariants(db, baseline.get(CLOSED));
      await checkContributionSigns(db);
      await checkUnknownBalances(baseline.get(CURRENT));
      await checkMissingTransactions();
      if (mode === 'tracking') await checkUnknownDebts(baseline.get(CURRENT));
      if (mode === 'tracking') {
        await checkPhysicalOrder(db);
        await checkSkippedSchedules(t, baseline.get(CURRENT));
        await checkScheduleRanges(db);
        await checkFutureCash(db);
        await checkPatrimony(t, db);
        await checkCreditFromLedger(db, baseline.get(CURRENT));
        await checkTransferCoverage();
        await checkAccountTypeIdentity(db, baseline.get(CLOSED));
        await checkSnapshotIdentity(db);
        await checkPayConference(db);
        await checkPensionLedger(db, baseline.get('2026-06'));
        await checkLargestExpense(db);
      }
      if (mode === 'envelope') await checkUncategorizedCredit(db, baseline.get(CLOSED));
      if (mode === 'envelope') {
        await checkMissingBudget();
        await checkMissingBudgetFields();
      }
    });
  }
});
