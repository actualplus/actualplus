'use strict';
require('./_setup');

// "Pagar" pela Agenda com o SDK real sobre um orçamento temporário: nada do
// lançamento é simulado; só as falhas são injetadas em volta do SDK.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('@actual-app/api');
const Database = require('better-sqlite3');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'schedule-pay-sdk-'));
// Antes de a configuração carregar: "Já paga" lê o banco do orçamento temporário.
process.env.AB_DATA_DIR = tmpDir;

const { paySchedule, previewSchedulePay } = require('../actual/schedule-pay.js');
const { scheduleOccurrencesStore: occurrences } = require('../actual/schedule-occurrences.js');
const {
  fetchOverdueSchedules, fetchScheduleOccurrences,
} = require('../actual/cash-events.js');
const {
  markScheduleOccurrencePaid, skipScheduleOccurrence,
} = require('../actual/schedule-occurrences-service.js');
const calendar = require('../lib/dates.js');
const { readIntent, writeIntent } = require('../actual/schedule-payments.js');

const today = () => calendar.isoDate(new Date());
const day = offset => calendar.addDays(today(), offset);
// O relógio dos testes só anda para a frente (o CRDT do Actual recusa voltar):
// o vencimento fica para trás deixando o tempo passar.
const pass = days => test.mock.timers.setTime(Date.now() + days * 864e5);
let checking, savings, closedAccount, market, category, budgetId, sequence = 0;

test.before(async () => {
  test.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await api.init({ dataDir: tmpDir });
  await api.runImport('pagar', async () => {
    checking = await api.createAccount({ name: 'Conta Exemplo' }, 0);
    savings = await api.createAccount({ name: 'Reserva Exemplo' }, 0);
    closedAccount = await api.createAccount({ name: 'Encerrada Exemplo' }, 0);
    await api.addTransactions(closedAccount, [{ date: day(-30), amount: 100 }]);
    await api.closeAccount(closedAccount, savings);
    market = await api.createPayee({ name: 'Mercado Exemplo' });
    const group = await api.createCategoryGroup({ name: 'Casa' });
    category = await api.createCategory({ name: 'Moradia', group_id: group });
  });
  const [budget] = await api.internal.send('get-budgets');
  await api.internal.send('load-budget', { id: budget.id });
  budgetId = budget.id;
  // Depois do init: antes dele `api.internal` ainda é nulo.
  online = { ...api, sync: async () => {} };
});
test.after(async () => {
  await api.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const monthly = start => ({ frequency: 'monthly', interval: 1, start, endMode: 'never',
  patterns: [] });

/** `late` = há quantos dias venceu na hora em que o teste age.
 * @param {Record<string, any>} [overrides] */
async function schedule(overrides = {}) {
  const { due = today(), late = 0, ...fields } = overrides;
  const id = await api.createSchedule({
    name: `Agendamento ${++sequence}`, posts_transaction: false, account: checking,
    amount: -10000 - sequence, amountOp: 'is', date: monthly(due), payee: market, ...fields,
  });
  const next = (await find(id)).next_date;
  if (late) pass(late);
  return { id, due: next };
}
const find = async id => (await api.getSchedules()).find(s => s.id === id);
async function linked(id) {
  const { data } = /** @type {{data: any[]}} */ (await api.aqlQuery(api.q('transactions').filter({ schedule: id })
    .select('*').options({ splits: 'grouped' })));
  return data;
}
const ofAccount = async id => (await linked(id)).filter(t => t.account === checking);
const advanceNative = () => api.internal.send('schedule/force-run-service', true);
/** Sem servidor, o `sync` do SDK falha: aqui ele responde sem novidade.
 * @type {typeof api} */
let online;

/** SDK real com uma falha injetada em um comando interno ou no `sync`.
 * @param {{command?: string, sync?: boolean}} [options] */
function failing({ command, sync } = {}) {
  return {
    ...online,
    sync: sync ? async () => { throw new Error('rede fora'); } : online.sync,
    internal: { send: async (name, args) => {
      if (name === command) throw new Error('falha injetada');
      return api.internal.send(name, args);
    } },
  };
}

for (const [label, offset] of /** @type {Array<[string, number]>} */ ([['vencida', -5],
  ['de hoje', 0], ['futura', 10]])) {
  for (const auto of [false, true]) {
    test(`ocorrência ${label} (automático ${auto}): um lançamento hoje e agenda avança`, async () => {
      const { id, due } = await schedule({ due: day(Math.max(offset, 0)),
        late: Math.max(-offset, 0), posts_transaction: auto });
      assert.equal(due, day(offset));
      const result = await paySchedule(online, id, due);
      const [txn, ...rest] = await ofAccount(id);
      assert.equal(rest.length, 0);
      assert.equal(txn.date, today());
      assert.equal(txn.id, result.transactionId);
      assert.equal(txn.imported_id ?? null, null);
      const after = await find(id);
      assert.ok(after.next_date > due, `${after.next_date} depois de ${due}`);
      assert.equal(result.nextDate, after.next_date);
      assert.deepEqual(occurrences.read().schedules[id].occurrences[due],
        { status: 'paga', source: 'vinculo', transactionId: txn.id });
    });
  }
}

for (const auto of [false, true]) {
  test(`futura paga antes: o avanço nativo no vencimento não lança de novo (auto ${auto})`,
    async () => {
      const { id, due } = await schedule({ due: day(10), posts_transaction: auto });
      await paySchedule(online, id, due);
      pass(10);
      assert.equal(today(), due);
      await advanceNative();
      assert.equal((await ofAccount(id)).length, 1);
    });
}

test('data única é concluída, também quando já venceu', async () => {
  for (const offset of [-3, 0, 7]) {
    const { id, due } = await schedule({ date: day(offset) });
    assert.equal(due, day(offset));
    const result = await paySchedule(online, id, due);
    assert.equal(result.completed, true);
    assert.equal(result.nextDate, null);
    assert.equal((await find(id)).completed, true);
    assert.equal((await ofAccount(id)).length, 1);
  }
});

test('última ocorrência de uma série com fim conclui o agendamento', async () => {
  const { id, due } = await schedule({ late: 2,
    date: { ...monthly(today()), endMode: 'after_n_occurrences', endOccurrences: 1 } });
  const result = await paySchedule(online, id, due);
  assert.equal(result.completed, true);
  assert.equal((await find(id)).completed, true);
  assert.equal((await ofAccount(id)).length, 1);
});

test('split: o lançamento sai dividido pelas regras do agendamento', async () => {
  const { id, due } = await schedule({ amount: -9000 });
  const rule = (await api.getRules()).find(item => item.actions.some(a => a.value === id));
  await api.updateRule({ ...rule, actions: [...rule.actions,
    { op: 'set-split-amount', value: -3000, options: { splitIndex: 1, method: 'fixed-amount' } },
    { op: 'set', field: 'category', value: category, options: { splitIndex: 1 } },
    { op: 'set-split-amount', value: null, options: { splitIndex: 2, method: 'remainder' } },
  ] });
  const result = await paySchedule(online, id, due);
  const [parent, ...rest] = await ofAccount(id);
  assert.equal(rest.length, 0);
  assert.equal(parent.id, result.transactionId);
  assert.deepEqual(parent.subtransactions.map(t => t.amount).sort((a, b) => a - b), [-6000, -3000]);
});

test('transferência entre contas cria as duas pernas uma só vez', async () => {
  const transfer = (await api.getPayees()).find(p => p.transfer_acct === savings);
  const { id, due } = await schedule({ payee: transfer.id });
  const result = await paySchedule(online, id, due);
  await paySchedule(online, id, due);
  const [own] = await ofAccount(id);
  assert.equal((await ofAccount(id)).length, 1);
  assert.equal(own.id, result.transactionId);
  assert.ok(own.transfer_id);
  const peers = await api.getTransactions(savings, today(), today());
  assert.equal(peers.filter(t => t.id === own.transfer_id).length, 1);
});

test('valor aproximado e faixa: lança a estimativa e a prévia avisa', async () => {
  for (const [fields, amount] of /** @type {Array<[Record<string, any>, number]>} */ ([
    [{ amountOp: 'isapprox', amount: -12345 }, -12345],
    [{ amountOp: 'isbetween', amount: { num1: -10000, num2: -20000 } }, -15000],
  ])) {
    const { id, due } = await schedule(fields);
    const preview = await previewSchedulePay(online, id, due);
    assert.deepEqual([preview.amount, preview.estimated], [amount, true]);
    await paySchedule(online, id, due);
    assert.equal((await ofAccount(id))[0].amount, amount);
  }
});

test('entrada: prévia e lançamento positivos', async () => {
  const { id, due } = await schedule({ amount: 50000 });
  const preview = await previewSchedulePay(online, id, due);
  assert.deepEqual(preview, { name: (await find(id)).name, amount: 50000, estimated: false,
    accountName: 'Conta Exemplo', today: today(), dueDate: due });
  await paySchedule(online, id, due);
  assert.equal((await ofAccount(id))[0].amount, 50000);
});

test('duas chamadas simultâneas e repetição após sucesso não duplicam', async () => {
  const { id, due } = await schedule();
  const [a, b] = await Promise.all([paySchedule(online, id, due), paySchedule(online, id, due)]);
  const c = await paySchedule(online, id, due);
  assert.equal((await ofAccount(id)).length, 1);
  assert.deepEqual([b.transactionId, c.transactionId], [a.transactionId, a.transactionId]);
  assert.equal(c.nextDate, a.nextDate);
});

for (const command of ['schedule/skip-next-date', 'schedule/post-transaction']) {
  test(`falha em ${command} e nova tentativa: um só lançamento e agenda avançada`, async () => {
    const { id, due } = await schedule({ late: 4 });
    await assert.rejects(paySchedule(failing({ command }), id, due), /falha injetada/);
    const result = await paySchedule(online, id, due);
    assert.equal((await ofAccount(id)).length, 1);
    assert.ok((await find(id)).next_date > due);
    assert.equal(occurrences.read().schedules[id].occurrences[due].transactionId,
      result.transactionId);
  });
}

test('falha depois do avanço nativo: a repetição completa o registro', async () => {
  const { id, due } = await schedule({ due: day(8) });
  const broken = { ...online, getSchedules: async () => {
    if ((await ofAccount(id)).length) throw new Error('resposta perdida');
    return api.getSchedules();
  } };
  await assert.rejects(paySchedule(broken, id, due), /resposta perdida/);
  const result = await paySchedule(online, id, due);
  assert.equal((await ofAccount(id)).length, 1);
  assert.equal(occurrences.read().schedules[id].occurrences[due].transactionId,
    result.transactionId);
});

test('falha de sincronização depois do lançamento é pendência, não erro', async () => {
  const { id, due } = await schedule();
  let calls = 0;
  const offline = { ...online, sync: async () => {
    if (calls++) throw new Error('rede fora');
  } };
  const result = await paySchedule(offline, id, due);
  assert.equal(result.syncPending, true);
  assert.equal((await ofAccount(id)).length, 1);
});

test('lançamento que o SDK não criou é erro, nunca sucesso', async () => {
  const { id, due } = await schedule();
  const silent = { ...online, internal: { send: async () => {} } };
  await assert.rejects(paySchedule(silent, id, due), { code: 'SCHEDULE_UNCONFIRMED' });
  assert.equal((await find(id)).next_date, due);
  assert.equal(occurrences.read().schedules[id], undefined);
});

test('recusa antes de gravar: data que mudou, sem conta, conta encerrada, inexistente',
  async () => {
    const stale = await schedule();
    const none = await schedule({ account: undefined });
    const closed = await schedule({ account: closedAccount });
    for (const [id, date, code] of [
      [stale.id, day(-1), 'SCHEDULE_DATE_MISMATCH'],
      [none.id, none.due, 'SCHEDULE_NO_ACCOUNT'],
      [closed.id, closed.due, 'SCHEDULE_ACCOUNT_CLOSED'],
      ['nao-existe', today, 'SCHEDULE_NOT_FOUND'],
    ]) {
      await assert.rejects(paySchedule(online, id, date), { code });
      await assert.rejects(previewSchedulePay(online, id, date), { code });
      assert.equal((await linked(id)).length, 0);
    }
  });

test('ocorrência que já tem pagamento vinculado fora daqui é recusada', async () => {
  const { id, due } = await schedule();
  await api.addTransactions(checking, [{ date: day(-1), amount: -500, schedule: id }]);
  await assert.rejects(paySchedule(online, id, due), { code: 'SCHEDULE_ALREADY_PAID' });
  assert.equal((await linked(id)).length, 1);
});

test('duas vencidas semanais: cada confirmação lança uma, a mesma data não repete', async () => {
  const { id, due } = await schedule({ late: 15,
    date: { ...monthly(today()), frequency: 'weekly' } });
  const first = await paySchedule(online, id, due);
  assert.equal(first.nextDate, calendar.addDays(due, 7));
  const second = await paySchedule(online, id, first.nextDate);
  assert.notEqual(second.transactionId, first.transactionId);
  assert.equal((await ofAccount(id)).length, 2);
});

test('importação do banco com o mesmo valor até 7 dias depois casa, não duplica', async () => {
  const { id, due } = await schedule({ amount: -777700 });
  const { transactionId } = await paySchedule(online, id, due);
  await api.importTransactions(checking, [{ date: day(7), amount: -777700,
    imported_id: 'banco-1', imported_payee: 'MERCADO EXEMPLO LTDA' }]);
  const rows = (await api.getTransactions(checking, today(), day(10)))
    .filter(t => t.amount === -777700);
  assert.deepEqual(rows.map(t => [t.id, t.imported_id]), [[transactionId, 'banco-1']]);
});

/** SDK real que falha no avanço, já com o lançamento feito. */
async function failingAdvance(_t, id, offset) {
  if (offset <= 0) return failing({ command: 'schedule/skip-next-date' });
  // Na futura quem avança é o próprio Actual: a falha é a primeira leitura depois do lançamento.
  return { ...online, getSchedules: async () => {
    if ((await ofAccount(id)).length) throw new Error('falha injetada');
    return api.getSchedules();
  } };
}
/** SDK real com o registro da ocorrência falhando uma vez. */
function failingRecord(t) {
  t.mock.method(occurrences, 'record', () => { throw new Error('falha injetada'); }, { times: 1 });
  return online;
}

for (const [label, offset] of /** @type {Array<[string, number]>} */ ([['vencida', -5],
  ['de hoje', 0], ['futura', 10]])) {
  for (const [step, broken] of /** @type {Array<[string, Function]>} */ ([
    ['avanço', failingAdvance], ['registro', failingRecord]])) {
    test(`falha no ${step} (${label}): prévia e pagamento concluem sem lançar de novo`,
      async t => {
        const { id, due } = await schedule({ due: day(Math.max(offset, 0)),
          late: Math.max(-offset, 0) });
        await assert.rejects(paySchedule(await broken(t, id, offset), id, due), /falha injetada/);
        const [posted] = await ofAccount(id);
        const preview = await previewSchedulePay(online, id, due);
        assert.deepEqual([preview.postedDate, preview.amount, preview.accountName],
          [posted.date, posted.amount, 'Conta Exemplo']);
        const result = await paySchedule(online, id, due);
        assert.deepEqual([result.alreadyPosted, result.transactionId], [true, posted.id]);
        assert.equal((await ofAccount(id)).length, 1);
        assert.ok((await find(id)).next_date > due);
        assert.equal(occurrences.read().schedules[id].occurrences[due].transactionId, posted.id);
      });
  }
}

/** SDK real em que o dia vira depois da intenção e antes do lançamento.
 * @param {{lost?: boolean}} [options] `lost`: a resposta do lançamento se perde */
function acrossMidnight({ lost } = {}) {
  return { ...online, internal: { send: async (name, args) => {
    if (name !== 'schedule/post-transaction') return api.internal.send(name, args);
    pass(1);
    await api.internal.send(name, args);
    if (lost) throw new Error('falha injetada');
  } } };
}

for (const [label, offset] of /** @type {Array<[string, number]>} */ ([['vencida', -5],
  ['de hoje', 0], ['futura', 10]])) {
  test(`virada do dia no lançamento (${label}): é relatado como criado, um só`, async () => {
    const { id, due } = await schedule({ due: day(Math.max(offset, 0)),
      late: Math.max(-offset, 0) });
    const result = await paySchedule(acrossMidnight(), id, due);
    const [posted, ...rest] = await ofAccount(id);
    assert.equal(rest.length, 0);
    assert.deepEqual([result.transactionId, result.date], [posted.id, today()]);
    assert.equal((await paySchedule(online, id, due)).transactionId, posted.id);
    assert.equal((await ofAccount(id)).length, 1);
  });

  test(`virada do dia e resposta perdida (${label}): a repetição não lança outro`, async () => {
    const { id, due } = await schedule({ due: day(Math.max(offset, 0)),
      late: Math.max(-offset, 0) });
    await assert.rejects(paySchedule(acrossMidnight({ lost: true }), id, due), /falha injetada/);
    assert.equal((await previewSchedulePay(online, id, due)).postedDate, today());
    const result = await paySchedule(online, id, due);
    assert.equal(result.alreadyPosted, true);
    assert.equal((await ofAccount(id)).length, 1);
  });
}

test('repetir com o registro completo não apaga o que ele ganhou depois', async () => {
  const { id, due } = await schedule();
  const { transactionId } = await paySchedule(online, id, due);
  const record = { status: 'paga', source: 'vinculo', transactionId,
    additionalTransactionIds: ['extra'] };
  occurrences.recordBatch({ scheduleId: id, occurrences: [{ date: due, ...record }] });
  await paySchedule(online, id, due);
  assert.deepEqual(occurrences.read().schedules[id].occurrences[due], record);
});

/** O que a Agenda mostra em atraso, lido do banco do orçamento temporário. */
function overdueOf(id) {
  const db = new Database(path.join(tmpDir, budgetId, 'db.sqlite'), { readonly: true });
  try { return fetchOverdueSchedules(db, new Date()).filter(event => event.id === id); }
  finally { db.close(); }
}

for (const [frequency, late] of /** @type {Array<[string, number]>} */ ([
  ['monthly', 35], ['weekly', 10]])) {
  for (const auto of [false, true]) {
    for (const action of ['pagar', 'pular']) {
      test(`${frequency} (auto ${auto}): a segunda vencida segue pendente e dá para ${action}`,
        async () => {
          // Do dia 1º, a terceira data da mensal cai sempre no mês que vem.
          while (!today().endsWith('-01')) pass(1);
          const { id, due } = await schedule({ late, posts_transaction: auto,
            date: { ...monthly(today()), frequency } });
          const first = await paySchedule(online, id, due);
          const second = first.nextDate;
          assert.ok(second < today(), `${second} também vencida`);
          assert.ok(overdueOf(id).some(event => event.dueDate === second));
          pass(1);
          await advanceNative();
          assert.ok((await find(id)).next_date > second, 'o serviço andou a agenda');
          const shown = overdueOf(id).find(event => event.dueDate === second);
          assert.ok(shown, `${second} sumiu`);
          assert.equal(shown.divergence, true);
          const before = (await ofAccount(id)).length;
          if (action === 'pular') {
            await skipScheduleOccurrence(id, second, { skipNext: async () => ({ dryRun: false }) });
            assert.equal(occurrences.read().schedules[id].occurrences[second].status, 'pulada');
          } else {
            const paid = await paySchedule(online, id, second);
            assert.notEqual(paid.transactionId, first.transactionId);
            assert.equal((await ofAccount(id)).length, before + 1);
            assert.equal(occurrences.read().schedules[id].occurrences[second].status, 'paga');
          }
          assert.ok(!overdueOf(id).some(event => event.dueDate === second));
        });
    }
  }
}

/** A sincronização traz o lançamento feito em outro aparelho. */
function remotePayment(id) {
  let arrived = false;
  return { ...online, sync: async () => {
    if (!arrived) await api.addTransactions(checking, [{ date: today(), amount: -500, schedule: id }]);
    arrived = true;
  } };
}

for (const [label, decide] of /** @type {Array<[string, Function]>} */ ([
  ['prévia', previewSchedulePay], ['pagamento', paySchedule]])) {
  test(`${label}: lançamento de outro aparelho chega na sincronização e nada é lançado`,
    async () => {
      const { id, due } = await schedule({ late: 2 });
      await assert.rejects(decide(remotePayment(id), id, due), { code: 'SCHEDULE_ALREADY_PAID' });
      assert.equal((await ofAccount(id)).length, 1);
    });

  test(`${label}: sem sincronizar antes, recusa e não lança`, async () => {
    const { id, due } = await schedule({ late: 2 });
    await assert.rejects(decide(failing({ sync: true }), id, due),
      { code: 'SCHEDULE_SYNC_FAILED' });
    assert.equal((await linked(id)).length, 0);
  });
}

test('sem conexão depois de falha no avanço: conclui o já lançado, com pendência', async () => {
  const { id, due } = await schedule({ late: 3 });
  await assert.rejects(paySchedule(failing({ command: 'schedule/skip-next-date' }), id, due));
  assert.ok((await previewSchedulePay(failing({ sync: true }), id, due)).postedDate);
  const result = await paySchedule(failing({ sync: true }), id, due);
  assert.deepEqual([result.alreadyPosted, result.syncPending], [true, true]);
  assert.equal((await ofAccount(id)).length, 1);
});

const newPayee = () => api.createPayee({ name: `Favorecido ${++sequence}` });
/** Regra do usuário que mexe no que for lançado para o favorecido. */
const ruleFor = (payee, field, value) => api.createRule({ stage: null, conditionsOp: 'and',
  conditions: [{ op: 'is', field: 'payee', value: payee }],
  actions: [{ op: 'set', field, value }] });

/** Agendamento de favorecido próprio com uma regra sobre ele.
 * @param {string} field @param {any} value @param {Record<string, any>} [overrides] */
async function ruled(field, value, overrides = {}) {
  const payee = await newPayee();
  const created = await schedule({ ...overrides, payee });
  await ruleFor(payee, field, value);
  return { ...created, payee };
}

test('regra que muda a data: o lançamento é reconhecido e repetir não duplica', async () => {
  const { id, due } = await ruled('date', day(-20));
  const first = await paySchedule(online, id, due);
  const again = await paySchedule(online, id, due);
  assert.equal(again.transactionId, first.transactionId);
  assert.equal((await ofAccount(id)).length, 1);
});

test('regra que muda o valor: o resultado traz o valor lançado', async () => {
  const { id, due } = await ruled('amount', -70000);
  assert.equal((await paySchedule(online, id, due)).amount, -70000);
});

test('conta do agendamento trocada entre as tentativas: não duplica', async () => {
  const { id, due } = await schedule();
  await assert.rejects(paySchedule(failing({ command: 'schedule/skip-next-date' }), id, due));
  await api.updateSchedule(id, { account: savings });
  assert.equal((await previewSchedulePay(online, id, due)).accountName, 'Conta Exemplo');
  const result = await paySchedule(online, id, due);
  assert.equal(result.alreadyPosted, true);
  assert.equal((await linked(id)).length, 1);
});

test('lançamento registrado em outra ocorrência não é reconhecido como desta', async () => {
  const { id, due } = await schedule({ date: { ...monthly(today()), frequency: 'daily' } });
  await assert.rejects(paySchedule(failing({ command: 'schedule/post-transaction' }), id, due));
  await api.internal.send('schedule/skip-next-date', { id });
  occurrences.record({ scheduleId: id, date: due, status: 'pulada', source: 'pular' });
  pass(1);
  await paySchedule(online, id, (await find(id)).next_date);
  await assert.rejects(paySchedule(online, id, due), { code: 'SCHEDULE_DATE_MISMATCH' });
  assert.equal((await ofAccount(id)).length, 1);
});

test('resultado incerto não lança de novo nem afirma que nada foi lançado', async () => {
  const { id, due } = await schedule();
  const silent = { ...online, internal: { send: async () => {} } };
  await assert.rejects(paySchedule(silent, id, due), { code: 'SCHEDULE_UNCONFIRMED' });
  await assert.rejects(paySchedule(online, id, due), { code: 'SCHEDULE_UNCONFIRMED' });
  await assert.rejects(previewSchedulePay(online, id, due), { code: 'SCHEDULE_UNCONFIRMED' });
  assert.equal((await linked(id)).length, 0);
});

test('serviço diário junto com o clique não duplica', async () => {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const { id, due } = await schedule({ posts_transaction: true });
    const paying = paySchedule(online, id, due)
      .catch(error => assert.match(error.code, /^SCHEDULE_/));
    await Promise.all([paying, advanceNative()]);
    assert.equal((await ofAccount(id)).length, 1, `tentativa ${attempt}`);
  }
});

/** Semanal de três ocorrências. */
const threeWeeks = () => ({ ...monthly(today()), frequency: 'weekly',
  endMode: 'after_n_occurrences', endOccurrences: 3 });

/** Vencimentos na quarta: nenhum cai no fim de semana, quando ainda não há atraso. */
const untilWednesday = () => { while (new Date().getDay() !== 3) pass(1); };

/** Série encerrada: paga a primeira e a última; a do meio ficou para trás. */
async function endedSeries() {
  untilWednesday();
  const { id, due } = await schedule({ late: 8, date: threeWeeks() });
  const first = await paySchedule(online, id, due);
  await advanceNative();
  const last = (await find(id)).next_date;
  assert.equal((await paySchedule(online, id, last)).completed, true);
  return { id, due: first.nextDate };
}

for (const action of ['pagar', 'pular', 'já paga']) {
  test(`série encerrada: a pendente segue na Agenda e dá para ${action}`, async () => {
    const { id, due } = await endedSeries();
    const shown = overdueOf(id);
    assert.deepEqual(shown.map(event => [event.dueDate, event.divergence]), [[due, true]]);
    if (action === 'pagar') {
      assert.equal((await previewSchedulePay(online, id, due)).dueDate, due);
      const paid = await paySchedule(online, id, due);
      assert.deepEqual([paid.completed, paid.nextDate], [true, null]);
      assert.equal((await ofAccount(id)).length, 3);
    } else if (action === 'pular') {
      await skipScheduleOccurrence(id, due);
    } else {
      markScheduleOccurrencePaid(id, due);
    }
    assert.deepEqual(overdueOf(id), []);
  });
}

for (const action of ['pagar', 'pular']) {
  test(`série concluída no Actual com duas pendentes: dá para ${action}`, async () => {
    untilWednesday();
    const { id, due } = await schedule({ late: 15, date: threeWeeks() });
    await paySchedule(online, id, due);
    await api.internal.send('schedule/update', { schedule: { id, completed: true } });
    const [second, last] = [7, 14].map(offset => calendar.addDays(due, offset));
    assert.equal((await find(id)).next_date, second);
    assert.deepEqual(overdueOf(id).map(event => event.dueDate), [second, last]);
    for (const date of [second, last]) {
      if (action === 'pagar') await paySchedule(online, id, date);
      else await skipScheduleOccurrence(id, date);
    }
    assert.deepEqual(overdueOf(id), []);
  });
}

/** SDK real em que o envio volta sem erro e sem lançar. */
const silentPost = () => ({ ...online, internal: { send: async (name, args) =>
  (name === 'schedule/post-transaction' ? undefined : api.internal.send(name, args)) } });

for (const [label, broken, code] of /** @type {Array<[string, Function, RegExp]>} */ ([
  ['com erro', () => failing({ command: 'schedule/post-transaction' }), /falha injetada/],
  ['sem erro', silentPost, /não foi confirmado/]])) {
  test(`envio que falhou ${label}: o lançamento da seguinte não é oferecido`, async () => {
    const { id, due } = await schedule({ late: 8, date: threeWeeks() });
    const second = (await paySchedule(online, id, due)).nextDate;
    await assert.rejects(paySchedule(broken(), id, second), code);
    await advanceNative();
    pass(6);
    await api.internal.send('schedule/post-transaction', { id });
    const before = (await ofAccount(id)).length;
    if (label === 'sem erro') {
      await assert.rejects(previewSchedulePay(online, id, second),
        { code: 'SCHEDULE_UNCONFIRMED' });
      await assert.rejects(paySchedule(online, id, second), { code: 'SCHEDULE_UNCONFIRMED' });
      assert.equal((await ofAccount(id)).length, before);
      return;
    }
    assert.equal((await previewSchedulePay(online, id, second)).postedDate, undefined);
    const paid = await paySchedule(online, id, second);
    assert.equal(paid.alreadyPosted, undefined);
    assert.equal((await ofAccount(id)).length, before + 1);
  });
}

/** SDK real com a sincronização parada a partir da chamada `from`. */
function hanging(from = 1) {
  let calls = 0;
  let release = () => {};
  const stopped = new Promise(resolve => { release = () => resolve(undefined); });
  return { ab: { ...online, sync: () => (++calls >= from ? stopped : Promise.resolve()) },
    release };
}

for (const [label, decide] of /** @type {Array<[string, Function]>} */ ([
  ['prévia', previewSchedulePay], ['pagamento', paySchedule]])) {
  test(`${label}: sincronização parada recusa sem lançar, mesmo se voltar depois`,
    { timeout: 5000 }, async () => {
      const { id, due } = await schedule({ late: 2 });
      const { ab, release } = hanging();
      await assert.rejects(decide(ab, id, due, { syncTimeoutMs: 20 }),
        { code: 'SCHEDULE_SYNC_FAILED' });
      release();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal((await linked(id)).length, 0);
      await paySchedule(online, id, due);
      assert.equal((await ofAccount(id)).length, 1);
    });
}

test('sincronização parada depois do lançamento é pendência', { timeout: 5000 }, async () => {
  const { id, due } = await schedule();
  const result = await paySchedule(hanging(2).ab, id, due, { syncTimeoutMs: 20 });
  assert.equal(result.syncPending, true);
  assert.equal((await ofAccount(id)).length, 1);
});

/** SDK real cuja primeira leitura da agenda depois de um lançamento novo falha. */
async function failingAfterPost(id) {
  const before = (await linked(id)).length;
  return { ...online, getSchedules: async () => {
    if ((await linked(id)).length > before) throw new Error('falha injetada');
    return api.getSchedules();
  } };
}

for (const [label, late] of /** @type {Array<[string, number]>} */ ([['de hoje', 0],
  ['vencida', 5]])) {
  test(`regra leva à ocorrência seguinte e o avanço falha (${label}): um lançamento só`,
    async () => {
      const { id, due } = await ruled('date', day(late + 35), { late });
      await assert.rejects(paySchedule(failing({ command: 'schedule/skip-next-date' }), id, due),
        /falha injetada/);
      const [posted] = await ofAccount(id);
      assert.equal((await previewSchedulePay(online, id, due)).postedDate, posted.date);
      const result = await paySchedule(online, id, due);
      assert.deepEqual([result.alreadyPosted, result.transactionId], [true, posted.id]);
      assert.equal((await ofAccount(id)).length, 1);
    });
}

/** A segunda semanal ficou para trás: o serviço do Actual já andou por ela. */
async function leftBehind() {
  const payee = await newPayee();
  const { id, due } = await schedule({ payee, late: 8, date: threeWeeks() });
  const second = (await paySchedule(online, id, due)).nextDate;
  pass(1);
  await advanceNative();
  assert.ok((await find(id)).next_date > second, 'o serviço andou a agenda');
  return { id, due: second, payee };
}

test('regra leva à seguinte e a falha é na deixada para trás: um lançamento só', async () => {
  const { id, due, payee } = await leftBehind();
  await ruleFor(payee, 'date', calendar.addDays(due, 7));
  const before = (await ofAccount(id)).length;
  await assert.rejects(paySchedule(await failingAfterPost(id), id, due), /falha injetada/);
  assert.equal((await previewSchedulePay(online, id, due)).postedDate, calendar.addDays(due, 7));
  assert.equal((await paySchedule(online, id, due)).alreadyPosted, true);
  assert.equal((await ofAccount(id)).length, before + 1);
});

test('erro no envio depois de criar, com a data mudada: um lançamento só', async () => {
  const { id, due } = await ruled('date', day(35));
  await assert.rejects(paySchedule(acrossMidnight({ lost: true }), id, due), /falha injetada/);
  assert.equal((await paySchedule(online, id, due)).alreadyPosted, true);
  assert.equal((await ofAccount(id)).length, 1);
});

test('lançamento apagado antes da repetição não é dado como pago', async () => {
  const { id, due } = await schedule();
  await assert.rejects(paySchedule(failing({ command: 'schedule/skip-next-date' }), id, due));
  const [deleted] = await ofAccount(id);
  await api.deleteTransaction(deleted.id);
  assert.equal((await previewSchedulePay(online, id, due)).postedDate, undefined);
  const result = await paySchedule(online, id, due);
  assert.equal(result.alreadyPosted, undefined);
  assert.notEqual(result.transactionId, deleted.id);
  assert.equal((await ofAccount(id)).length, 1);
});

/** Deixa a intenção como a versão anterior a gravava: sem o dia nem o lançamento. */
function asPreviousVersion(id, due) {
  const { before, account } = readIntent(id, due);
  writeIntent(id, due, { before, account });
}

for (const [label, field] of /** @type {Array<[string, string]>} */ ([
  ['sem regra', 'notes'], ['com a data mudada por regra', 'date']])) {
  test(`intenção anterior com lançamento novo (${label}): conclui com ele`, async () => {
    const { id, due } = await ruled(field, field === 'date' ? day(35) : 'Exemplo');
    await assert.rejects(paySchedule(failing({ command: 'schedule/skip-next-date' }), id, due));
    asPreviousVersion(id, due);
    const [posted] = await ofAccount(id);
    assert.equal((await previewSchedulePay(online, id, due)).postedDate, posted.date);
    const result = await paySchedule(online, id, due);
    assert.deepEqual([result.alreadyPosted, result.transactionId], [true, posted.id]);
    assert.equal((await ofAccount(id)).length, 1);
  });
}

test('intenção anterior sem lançamento novo: a prévia abre e o pagamento lança um', async () => {
  const { id, due } = await schedule();
  writeIntent(id, due, { before: [], account: checking });
  assert.equal((await previewSchedulePay(online, id, due)).postedDate, undefined);
  await paySchedule(online, id, due);
  assert.equal((await ofAccount(id)).length, 1);
});

test('intenção anterior e vínculo que pode ser da seguinte: não atribui nem lança', async () => {
  const { id, due } = await leftBehind();
  writeIntent(id, due, { before: (await linked(id)).map(row => row.id), account: checking });
  await api.addTransactions(checking,
    [{ date: calendar.addDays(due, 7), amount: -500, schedule: id }]);
  const before = (await linked(id)).length;
  for (const decide of [previewSchedulePay, paySchedule]) {
    await assert.rejects(decide(online, id, due), { code: 'SCHEDULE_UNCONFIRMED' });
  }
  assert.equal((await linked(id)).length, before);
  assert.ok(readIntent(id, due), 'a intenção segue gravada');
});

/** O que a projeção de caixa conta do agendamento, até `toIso`. */
function projectedOf(id, toIso) {
  const db = new Database(path.join(tmpDir, budgetId, 'db.sqlite'), { readonly: true });
  try {
    return fetchScheduleOccurrences(toIso, db, new Date()).filter(event => event.id === id);
  } finally { db.close(); }
}

test('série mensal concluída à mão e paga dois meses depois: nenhum vencimento novo', async () => {
  // Do dia 1º, as datas seguintes caem em meses inteiros depois.
  while (!today().endsWith('-01')) pass(1);
  const { id, due } = await schedule({ late: 35 });
  const second = (await paySchedule(online, id, due)).nextDate;
  await api.internal.send('schedule/update', { schedule: { id, completed: true } });
  pass(62);
  assert.equal((await paySchedule(online, id, second)).completed, true);
  assert.deepEqual(Object.entries(occurrences.read().schedules[id].occurrences)
    .map(([date, record]) => [date, record.status]).sort(), [[due, 'paga'], [second, 'paga']]);
  assert.deepEqual(overdueOf(id), []);
  assert.deepEqual(projectedOf(id, day(90)), []);
});

/** SDK real que cai depois do envio: nada é lido, e o id do lançamento não é gravado.
 * @param {{created?: boolean}} [options] `created: false`: caiu sem o envio criar nada */
function crashing({ created = true } = {}) {
  let down = false;
  return { ...online,
    aqlQuery: async query => {
      if (down) throw new Error('app caiu');
      return api.aqlQuery(query);
    },
    internal: { send: async (name, args) => {
      if (name !== 'schedule/post-transaction') return api.internal.send(name, args);
      if (created) await api.internal.send(name, args);
      down = true;
      if (!created) throw new Error('app caiu');
    } } };
}

/** A repetição não confirma nem oferece o lançamento, e não cria outro. */
async function assertUnconfirmed(id, due, total) {
  assert.equal(readIntent(id, due).posted, undefined);
  for (const decide of [previewSchedulePay, paySchedule]) {
    await assert.rejects(decide(online, id, due), { code: 'SCHEDULE_UNCONFIRMED' });
  }
  assert.equal((await linked(id)).length, total);
}

test('queda depois do envio e regra muda a data, na deixada para trás: não lança outro',
  async () => {
    const { id, due, payee } = await leftBehind();
    await ruleFor(payee, 'date', calendar.addDays(due, 7));
    const before = (await linked(id)).length;
    await assert.rejects(paySchedule(crashing(), id, due), /app caiu/);
    await assertUnconfirmed(id, due, before + 1);
  });

test('queda depois do envio e regra muda data e conta: não lança outro', async () => {
  const { id, due, payee } = await ruled('date', day(35));
  await ruleFor(payee, 'account', savings);
  await assert.rejects(paySchedule(crashing(), id, due), /app caiu/);
  await assertUnconfirmed(id, due, 1);
});

test('queda sem o envio criar nada: a repetição lança uma vez', async () => {
  const { id, due } = await schedule();
  await assert.rejects(paySchedule(crashing({ created: false }), id, due), /app caiu/);
  await paySchedule(online, id, due);
  assert.equal((await ofAccount(id)).length, 1);
});
