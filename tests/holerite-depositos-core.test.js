'use strict';
// Depósitos sugeridos pelo holerite nas contas fgts/previdencia (off-budget): planejamento puro,
// idempotência por competência+tipo(+rubrica) e defasagem do saldo. Fixtures fictícias.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const dep = require('../actual/holerite-depositos.js');

const CONTAS = [
  { id: 'fg', rotulo: 'FGTS', papel: 'fgts' },
  { id: 'p1', rotulo: 'Previdência minha', papel: 'previdencia' },
  { id: 'p2', rotulo: 'Plano filhos', papel: 'previdencia' },
  { id: 'cc', rotulo: 'Corrente', papel: 'corrente' },
];
const rub = (codigo, valor, natureza = 'previdencia') => ({ codigo, descricao: `R${codigo}`, referencia: null, tipo: 'desconto', valor, natureza, saldoDevedor: null });
const slip = (over = {}) => ({
  competencia: '2026-09', tipo: 'mensal', parcela: null, disponibilidade: '2026-09-30', fgtsRecolher: 64000,
  rubricas: [rub('2001', 50000), rub('2002', 30000), rub('3001', 90000, 'imposto')], ...over,
});
const docOf = (slips, naturezas = {}) => ({
  schemaVersion: 2, naturezas, bancos: {},
  holerites: Object.fromEntries(slips.map(s => [`${s.competencia}:${s.tipo}`, s])),
});
const noLedger = () => [];

test('uma conta por rubrica previdencia: nunca soma rubricas de contas diferentes num lançamento', () => {
  const doc = docOf([slip()], { 2001: { natureza: 'previdencia', conta: 'p1' }, 2002: { natureza: 'previdencia', conta: 'p2' } });
  const plan = dep.planDeposits({ doc, month: '2026-09', contas: CONTAS, ledgerOf: noLedger });
  const by = Object.fromEntries(plan.items.map(i => [i.importedId, i]));
  assert.equal(plan.items.length, 3);
  assert.deepEqual([by['holerite:2026-09:mensal:fgts'].accountId, by['holerite:2026-09:mensal:fgts'].amount], ['fg', 64000]);
  assert.deepEqual([by['holerite:2026-09:mensal:prev:2001'].accountId, by['holerite:2026-09:mensal:prev:2001'].amount], ['p1', 50000]);
  assert.deepEqual([by['holerite:2026-09:mensal:prev:2002'].accountId, by['holerite:2026-09:mensal:prev:2002'].amount], ['p2', 30000]);
  assert.ok(plan.items.every(i => i.date === '2026-09-30' && i.action === 'add'));
  assert.deepEqual(plan.pending, []);
  assert.deepEqual(plan.pensions.map(c => c.id), ['p1', 'p2']);
});

test('duas contas previdencia e rubrica sem vínculo: pede a escolha e não propõe a rubrica', () => {
  const doc = docOf([slip()], { 2001: { natureza: 'previdencia', conta: 'p1' } });
  const plan = dep.planDeposits({ doc, month: '2026-09', contas: CONTAS, ledgerOf: noLedger });
  assert.deepEqual(plan.items.map(i => i.importedId).sort(), ['holerite:2026-09:mensal:fgts', 'holerite:2026-09:mensal:prev:2001']);
  assert.equal(plan.pending.length, 1);
  assert.equal(plan.pending[0].codigo, '2002');
  assert.deepEqual(plan.pending[0].options.map(o => o.id), ['p1', 'p2']);
});

test('a escolha da prévia (links) vale e vence o vínculo salvo; vínculo para conta que sumiu volta a pedir', () => {
  const doc = docOf([slip()], { 2001: { natureza: 'previdencia', conta: 'p1' }, 2002: { natureza: 'previdencia', conta: 'sumiu' } });
  const plan = dep.planDeposits({ doc, month: '2026-09', contas: CONTAS, links: { 2001: 'p2', 2002: 'p1' }, ledgerOf: noLedger });
  const by = Object.fromEntries(plan.items.map(i => [i.importedId, i.accountId]));
  assert.equal(by['holerite:2026-09:mensal:prev:2001'], 'p2');
  assert.equal(by['holerite:2026-09:mensal:prev:2002'], 'p1');
  const stale = dep.planDeposits({ doc, month: '2026-09', contas: CONTAS, ledgerOf: noLedger });
  assert.deepEqual(stale.pending.map(p => p.codigo), ['2002']);
});

test('uma só conta previdencia liga sozinha todas as rubricas', () => {
  const contas = CONTAS.filter(c => c.id !== 'p2');
  const plan = dep.planDeposits({ doc: docOf([slip()]), month: '2026-09', contas, ledgerOf: noLedger });
  assert.deepEqual(plan.items.filter(i => i.kind === 'previdencia').map(i => i.accountId), ['p1', 'p1']);
  assert.deepEqual(plan.pending, []);
});

test('sem conta com o papel não propõe nada daquele papel; sem nenhuma, plano vazio', () => {
  const soFgts = dep.planDeposits({ doc: docOf([slip()]), month: '2026-09', contas: CONTAS.filter(c => c.papel !== 'previdencia'), ledgerOf: noLedger });
  assert.deepEqual(soFgts.items.map(i => i.kind), ['fgts']);
  assert.deepEqual(soFgts.pending, []);
  const none = dep.planDeposits({ doc: docOf([slip()]), month: '2026-09', contas: [CONTAS[3]], ledgerOf: noLedger });
  assert.deepEqual(none.items, []);
  assert.equal(none.hasTargets, false);
});

test('todos os tipos da competência entram, cada um com a sua marca; sem disponibilidade usa o fim do mês', () => {
  const ferias = slip({ tipo: 'ferias', disponibilidade: null, fgtsRecolher: 10000, rubricas: [] });
  const plan = dep.planDeposits({ doc: docOf([slip(), ferias]), month: '2026-09', contas: CONTAS.filter(c => c.id !== 'p2'), ledgerOf: noLedger });
  const f = plan.items.find(i => i.importedId === 'holerite:2026-09:ferias:fgts');
  assert.equal(f.date, '2026-09-30');
  assert.equal(f.amount, 10000);
  assert.equal(plan.items.length, 4);
});

test('idempotente: lançamento já gravado com o mesmo valor ⇒ skip; reimportar com valor diferente ⇒ ajuste pela diferença', () => {
  const doc = docOf([slip()], { 2001: { natureza: 'previdencia', conta: 'p1' }, 2002: { natureza: 'previdencia', conta: 'p2' } });
  const ledgers = {
    fg: [{ date: '2026-09-30', amount: 64000, importedId: 'holerite:2026-09:mensal:fgts' }],
    p1: [{ date: '2026-09-30', amount: 40000, importedId: 'holerite:2026-09:mensal:prev:2001' }],
    p2: [],
  };
  const plan = dep.planDeposits({ doc, month: '2026-09', contas: CONTAS, ledgerOf: id => ledgers[id] ?? [] });
  const by = Object.fromEntries(plan.items.map(i => [i.importedId, i]));
  assert.equal(by['holerite:2026-09:mensal:fgts'].action, 'skip');
  assert.equal(by['holerite:2026-09:mensal:prev:2001'].action, 'adjust');
  assert.equal(by['holerite:2026-09:mensal:prev:2001'].delta, 10000);
  assert.equal(by['holerite:2026-09:mensal:prev:2001'].txImportedId, 'holerite:2026-09:mensal:prev:2001:aj:1:50000');
  assert.equal(by['holerite:2026-09:mensal:prev:2002'].action, 'add');
  assert.equal(by['holerite:2026-09:mensal:prev:2002'].txImportedId, 'holerite:2026-09:mensal:prev:2002');
  // o ajuste já gravado entra na soma: reaplicar não duplica
  ledgers.p1.push({ date: '2026-09-30', amount: 10000, importedId: 'holerite:2026-09:mensal:prev:2001:aj:1:50000' });
  const again = dep.planDeposits({ doc, month: '2026-09', contas: CONTAS, ledgerOf: id => ledgers[id] ?? [] });
  assert.equal(again.items.find(i => i.kind === 'previdencia' && i.codigo === '2001').action, 'skip');
});

test('correções sucessivas que repetem o alvo: cada ajuste tem marca própria e a conta termina no último valor', () => {
  /** @type {Array<{date: string, amount: number, importedId: string}>} */
  const ledger = [];
  const plan = valor => dep.planDeposits({
    doc: docOf([slip({ fgtsRecolher: valor, rubricas: [] })]), month: '2026-09', contas: CONTAS, ledgerOf: () => ledger });
  // aplica como o worker: não grava de novo uma marca já conhecida
  const aplica = p => {
    for (const item of p.items) {
      if (item.action === 'skip' || ledger.some(r => r.importedId === item.txImportedId)) continue;
      ledger.push({ date: item.date, amount: item.delta, importedId: item.txImportedId });
    }
  };
  for (const valor of [10000, 12000, 10000, 12000]) aplica(plan(valor));
  assert.equal(ledger.reduce((s, r) => s + r.amount, 0), 12000, 'a última aplicação chegou ao alvo');
  assert.equal(new Set(ledger.map(r => r.importedId)).size, ledger.length, 'nenhuma marca repetida');
  assert.equal(plan(12000).items.filter(i => i.action !== 'skip').length, 0, 'replanejar depois de aplicar não propõe nada');
});

test('voltar de zero ao valor inicial usa ajuste com marca nova: o worker não descarta o lançamento', () => {
  /** @type {Array<{date: string, amount: number, importedId: string}>} */
  const ledger = [];
  const plan = valor => dep.planDeposits({
    doc: docOf([slip({ fgtsRecolher: valor, rubricas: [] })]), month: '2026-09', contas: CONTAS, ledgerOf: () => ledger });
  const aplica = p => {
    for (const item of p.items) {
      if (item.action === 'skip' || ledger.some(r => r.importedId === item.txImportedId)) continue;
      ledger.push({ date: item.date, amount: item.delta, importedId: item.txImportedId });
    }
  };
  for (const valor of [10000, 0, 10000]) aplica(plan(valor));
  assert.equal(ledger.reduce((s, r) => s + r.amount, 0), 10000, 'a conta volta ao alvo, não fica em zero');
  assert.equal(new Set(ledger.map(r => r.importedId)).size, ledger.length, 'o ajuste de volta não reusa a marca do lançamento inicial');
  assert.equal(plan(10000).items.filter(i => i.action !== 'skip').length, 0, 'replanejar depois de aplicar não propõe nada');
});

test('rubrica de previdência removida do holerite aplicado é estornada na conta do lançamento anterior', () => {
  /** @type {Record<string, Array<{date: string, amount: number, importedId: string}>>} */
  const ledgers = { p1: [{ date: '2026-09-30', amount: 50000, importedId: 'holerite:2026-09:mensal:prev:2001' }], p2: [] };
  const doc = docOf([slip({ rubricas: [rub('2002', 30000)] })], { 2002: { natureza: 'previdencia', conta: 'p2' } });
  const plan = () => dep.planDeposits({ doc, month: '2026-09', contas: CONTAS, ledgerOf: id => ledgers[id] ?? [] });
  const item = plan().items.find(i => i.codigo === '2001');
  assert.ok(item, 'o código que sumiu do holerite entra na conciliação');
  assert.deepEqual([item.accountId, item.action, item.delta], ['p1', 'adjust', -50000]);
  assert.equal(item.txImportedId, 'holerite:2026-09:mensal:prev:2001:aj:1:0');
  ledgers.p1.push({ date: item.date, amount: item.delta, importedId: item.txImportedId });
  assert.equal(plan().items.find(i => i.codigo === '2001'), undefined, 'replanejar depois do estorno não duplica');
});

test('rubrica que trocou de natureza: o estorno acontece mesmo com o código ainda no holerite', () => {
  const ledgers = { p1: [{ date: '2026-09-30', amount: 50000, importedId: 'holerite:2026-09:mensal:prev:2001' }] };
  const doc = docOf([slip({ rubricas: [rub('2001', 50000, 'imposto')] })]);
  const plan = dep.planDeposits({ doc, month: '2026-09', contas: CONTAS, ledgerOf: id => ledgers[id] ?? [] });
  const item = plan.items.find(i => i.codigo === '2001');
  assert.deepEqual([item.accountId, item.action, item.delta], ['p1', 'adjust', -50000]);
});

test('duas contas de previdência: concilia cada conta com o seu alvo e estorna só a rubrica removida', () => {
  /** @type {Record<string, Array<{date: string, amount: number, importedId: string}>>} */
  const ledgers = {
    p1: [{ date: '2026-09-30', amount: 50000, importedId: 'holerite:2026-09:mensal:prev:2001' }],
    p2: [{ date: '2026-09-30', amount: 30000, importedId: 'holerite:2026-09:mensal:prev:2002' }],
  };
  const doc = docOf([slip({ rubricas: [rub('2002', 45000)] })], { 2002: { natureza: 'previdencia', conta: 'p2' } });
  const plan = dep.planDeposits({ doc, month: '2026-09', contas: CONTAS, ledgerOf: id => ledgers[id] ?? [] });
  const by = Object.fromEntries(plan.items.map(i => [i.accountId, i]));
  assert.deepEqual([by.p1.codigo, by.p1.action, by.p1.delta], ['2001', 'adjust', -50000]);
  assert.deepEqual([by.p2.codigo, by.p2.action, by.p2.delta], ['2002', 'adjust', 15000]);
  assert.equal(by.p2.txImportedId, 'holerite:2026-09:mensal:prev:2002:aj:1:45000');
});

test('rubrica sem conta escolhida (pendente) não estorna o lançamento anterior', () => {
  const ledgers = { p1: [{ date: '2026-09-30', amount: 50000, importedId: 'holerite:2026-09:mensal:prev:2001' }] };
  const plan = dep.planDeposits({ doc: docOf([slip({ rubricas: [rub('2001', 50000)] })]), month: '2026-09',
    contas: CONTAS, ledgerOf: id => ledgers[id] ?? [] });
  assert.deepEqual(plan.pending.map(p => p.codigo), ['2001']);
  assert.equal(plan.items.find(i => i.codigo === '2001'), undefined);
});

test('rubrica que mudou de conta: estorna a conta antiga e lança o alvo na nova', () => {
  const ledgers = { p1: [{ date: '2026-09-30', amount: 50000, importedId: 'holerite:2026-09:mensal:prev:2001' }] };
  const doc = docOf([slip({ rubricas: [rub('2001', 50000)] })], { 2001: { natureza: 'previdencia', conta: 'p2' } });
  const plan = dep.planDeposits({ doc, month: '2026-09', contas: CONTAS, ledgerOf: id => ledgers[id] ?? [] });
  const by = Object.fromEntries(plan.items.filter(i => i.codigo === '2001').map(i => [i.accountId, i]));
  assert.deepEqual([by.p1.action, by.p1.delta], ['adjust', -50000]);
  assert.deepEqual([by.p2.action, by.p2.delta], ['add', 50000]);
});

test('alvo zero explícito de FGTS estorna o lançamento anterior da mesma competência', () => {
  const ledger = [{ date: '2026-09-30', amount: 64000, importedId: 'holerite:2026-09:mensal:fgts' }];
  const plan = dep.planDeposits({ doc: docOf([slip({ fgtsRecolher: 0, rubricas: [] })]), month: '2026-09',
    contas: CONTAS, ledgerOf: () => ledger });
  assert.equal(plan.items.length, 1);
  const fgts = plan.items[0];
  assert.equal(fgts.action, 'adjust');
  assert.equal(fgts.delta, -64000);
  ledger.push({ date: fgts.date, amount: fgts.delta, importedId: fgts.txImportedId });
  const again = dep.planDeposits({ doc: docOf([slip({ fgtsRecolher: 0, rubricas: [] })]), month: '2026-09',
    contas: CONTAS, ledgerOf: () => ledger });
  assert.deepEqual(again.items, [], 'zero com a conta já zerada não lança nada');
});

test('FGTS ausente (null ou undefined) é sem dado, não zero: não estorna o lançamento anterior', () => {
  const ledger = [{ date: '2026-09-30', amount: 64000, importedId: 'holerite:2026-09:mensal:fgts' }];
  for (const over of [{ fgtsRecolher: null }, { fgtsRecolher: undefined }]) {
    const plan = dep.planDeposits({ doc: docOf([slip({ ...over, rubricas: [] })]), month: '2026-09',
      contas: CONTAS, ledgerOf: () => ledger });
    assert.deepEqual(plan.items, [], String(over.fgtsRecolher));
  }
});

test('repetir a mesma aplicação antes de gravar usa a mesma marca; depois de gravada, vira skip', () => {
  const ledger = [{ date: '2026-09-30', amount: 64000, importedId: 'holerite:2026-09:mensal:fgts' }];
  const plan = () => dep.planDeposits({ doc: docOf([slip({ rubricas: [] })]), month: '2026-09', contas: CONTAS, ledgerOf: () => ledger });
  const first = plan().items[0];
  const second = plan().items[0];
  assert.equal(second.txImportedId, first.txImportedId);
  ledger.push({ date: first.date, amount: first.delta, importedId: first.txImportedId });
  assert.equal(plan().items[0].action, 'skip');
  assert.equal(ledger.length, 2, 'uma linha só para o ajuste');
});

test('depósito da mesma competência já lançado pelo extrato do FGTS não é duplicado', () => {
  const ledgers = { fg: [{ date: '2026-09-07', amount: 64000,
    importedId: 'fgts-extrato:linha:2026-10-20:2026-09-07:deposito:2026-09:64000:1' }] };
  const plan = dep.planDeposits({ doc: docOf([slip({ rubricas: [] })]), month: '2026-09', contas: CONTAS,
    ledgerOf: id => ledgers[id] ?? [] });
  assert.deepEqual(plan.items, []);
});

test('marca do extrato que não é depósito (saque) não esconde o depósito do holerite', () => {
  const ledgers = { fg: [{ date: '2026-09-08', amount: -1000000,
    importedId: 'fgts-extrato:linha:2026-10-20:2026-09-08:saque:-1000000:1' }] };
  const plan = dep.planDeposits({ doc: docOf([slip({ rubricas: [] })]), month: '2026-09', contas: CONTAS,
    ledgerOf: id => ledgers[id] ?? [] });
  assert.deepEqual(plan.items.map(i => [i.action, i.amount]), [['add', 64000]]);
});

test('depósito do extrato de OUTRA competência não esconde o do holerite', () => {
  const ledgers = { fg: [{ date: '2026-08-07', amount: 64000,
    importedId: 'fgts-extrato:linha:2026-10-20:2026-08-07:deposito:2026-08:64000:1' }] };
  const plan = dep.planDeposits({ doc: docOf([slip({ rubricas: [] })]), month: '2026-09', contas: CONTAS,
    ledgerOf: id => ledgers[id] ?? [] });
  assert.deepEqual(plan.items.map(i => [i.action, i.amount]), [['add', 64000]]);
});

test('a conta é a do lançamento: depósito gravado em outra conta não conta como já feito', () => {
  const doc = docOf([slip({ rubricas: [] })]);
  const plan = dep.planDeposits({ doc, month: '2026-09', contas: CONTAS, ledgerOf: id => (id === 'cc'
    ? [{ date: '2026-09-30', amount: 64000, importedId: 'holerite:2026-09:mensal:fgts' }] : []) });
  assert.equal(plan.items[0].action, 'add');
});

/** Contas de previdência com a contrapartida configurada (razão 1 = 100%). */
const comContrapartida = (contrapartida, contrapartidaTeto) => CONTAS.map(c =>
  (c.id === 'p1' ? { ...c, contrapartida, ...(contrapartidaTeto === undefined ? {} : { contrapartidaTeto }) } : c));

/** Plano de uma rubrica 2001 ligada a p1, com o razão informado.
 * @param {number|undefined} contrapartida
 * @param {{teto?: number, valor?: number, ledgerOf?: (accountId: string) => any[], doc?: any}} [opts] */
const planoDaContrapartida = (contrapartida, { teto, valor = 50000, ledgerOf = noLedger, doc = null } = {}) =>
  dep.planDeposits({
    doc: doc ?? docOf([slip({ rubricas: [rub('2001', valor)] })], { 2001: { natureza: 'previdencia', conta: 'p1' } }),
    month: '2026-09', contas: comContrapartida(contrapartida, teto).filter(c => c.id !== 'p2'), ledgerOf,
  });

test('contrapartida 100%: item próprio na mesma conta e data, com a marca :pat:', () => {
  const plan = planoDaContrapartida(1);
  const pat = plan.items.find(i => i.kind === 'contrapartida');
  assert.deepEqual([pat.accountId, pat.date, pat.amount, pat.action], ['p1', '2026-09-30', 50000, 'add']);
  assert.equal(pat.importedId, 'holerite:2026-09:mensal:pat:2001');
  assert.equal(pat.txImportedId, 'holerite:2026-09:mensal:pat:2001');
  assert.match(pat.notes, /contrapartida da patrocinadora R2001/);
  const prev = plan.items.find(i => i.kind === 'previdencia');
  assert.equal(prev.amount, 50000, 'a rubrica do participante não muda');
  assert.notEqual(prev.importedId, pat.importedId);
});

test('contrapartida 50% arredonda ao centavo', () => {
  const plan = planoDaContrapartida(0.5, { valor: 33333 });
  assert.equal(plan.items.find(i => i.kind === 'contrapartida').amount, 16667);
});

test('contrapartida respeita o teto mensal', () => {
  const plan = planoDaContrapartida(1, { teto: 30000 });
  assert.equal(plan.items.find(i => i.kind === 'contrapartida').amount, 30000);
});

test('teto por conta e holerite: duas rubricas na mesma conta somam o teto, repartido pelo valor', () => {
  const doc = docOf([slip({ rubricas: [rub('2001', 50000), rub('2002', 30000)] })],
    { 2001: { natureza: 'previdencia', conta: 'p1' }, 2002: { natureza: 'previdencia', conta: 'p1' } });
  const contas = comContrapartida(1, 30000).filter(c => c.id !== 'p2');
  const plan = dep.planDeposits({ doc, month: '2026-09', contas, ledgerOf: noLedger });
  const pats = plan.items.filter(i => i.kind === 'contrapartida');
  assert.deepEqual(Object.fromEntries(pats.map(i => [i.codigo, i.amount])), { 2001: 18750, 2002: 11250 });
  assert.equal(pats.reduce((s, i) => s + i.amount, 0), 30000, 'a soma das rubricas da conta cabe no teto');
});

test('teto por conta: contas diferentes têm teto próprio no mesmo holerite', () => {
  const doc = docOf([slip({ rubricas: [rub('2001', 50000), rub('2002', 40000)] })],
    { 2001: { natureza: 'previdencia', conta: 'p1' }, 2002: { natureza: 'previdencia', conta: 'p2' } });
  const contas = [
    CONTAS[0],
    { id: 'p1', rotulo: 'Previdência minha', papel: 'previdencia', contrapartida: 1, contrapartidaTeto: 30000 },
    { id: 'p2', rotulo: 'Plano filhos', papel: 'previdencia', contrapartida: 1, contrapartidaTeto: 30000 },
    CONTAS[3],
  ];
  const plan = dep.planDeposits({ doc, month: '2026-09', contas, ledgerOf: noLedger });
  const pats = plan.items.filter(i => i.kind === 'contrapartida');
  assert.deepEqual(Object.fromEntries(pats.map(i => [i.accountId, i.amount])), { p1: 30000, p2: 30000 });
  assert.equal(pats.reduce((s, i) => s + i.amount, 0), 60000, 'cada conta tem o seu teto');
});

test('repartição com valores ímpares: soma exata, resto de arredondamento na última rubrica', () => {
  const doc = docOf([slip({ rubricas: [rub('2001', 33333), rub('2002', 33333)] })],
    { 2001: { natureza: 'previdencia', conta: 'p1' }, 2002: { natureza: 'previdencia', conta: 'p1' } });
  const contas = comContrapartida(0.5).filter(c => c.id !== 'p2');
  const plan = dep.planDeposits({ doc, month: '2026-09', contas, ledgerOf: noLedger });
  const pats = plan.items.filter(i => i.kind === 'contrapartida');
  assert.deepEqual(Object.fromEntries(pats.map(i => [i.codigo, i.amount])), { 2001: 16666, 2002: 16667 });
  assert.equal(pats.reduce((s, i) => s + i.amount, 0), 33333);
});

test('poupança na folha usa a mesma repartição dos depósitos planejados', () => {
  const H = require('../actual/holerite.js');
  const doc = docOf([slip({ rubricas: [rub('2001', 50000), rub('2002', 30000)] })],
    { 2001: { natureza: 'previdencia', conta: 'p1' }, 2002: { natureza: 'previdencia', conta: 'p1' } });
  const contas = comContrapartida(1, 30000).filter(c => c.id !== 'p2');
  const plan = dep.planDeposits({ doc, month: '2026-09', contas, ledgerOf: noLedger });
  const planned = plan.items.filter(i => i.kind === 'contrapartida').reduce((s, i) => s + i.amount, 0);
  const savings = H.payrollSavingsFor(doc, '2026-09', contas);
  assert.equal(planned, 30000);
  assert.equal(savings.patrocinadora, planned);
  assert.equal(savings.total, savings.previdencia + planned + savings.fgts);
});

test('sem contrapartida configurada o plano é o atual: nenhum item novo', () => {
  for (const contrapartida of [undefined, 0]) {
    const plan = planoDaContrapartida(contrapartida);
    assert.equal(plan.items.some(i => i.kind === 'contrapartida'), false, String(contrapartida));
    assert.equal(plan.items.find(i => i.kind === 'previdencia').amount, 50000);
  }
});

test('mudar o percentual gera ajuste e reaplicar não duplica', () => {
  /** @type {Array<{date: string, amount: number, importedId: string}>} */
  const ledger = [];
  const plan = contrapartida => planoDaContrapartida(contrapartida, { ledgerOf: () => ledger });
  const aplica = p => {
    for (const item of p.items) {
      if (item.action === 'skip' || ledger.some(r => r.importedId === item.txImportedId)) continue;
      ledger.push({ date: item.date, amount: item.delta, importedId: item.txImportedId });
    }
  };
  aplica(plan(1));
  assert.equal(ledger.reduce((s, r) => s + r.amount, 0), 164000, 'FGTS + participante + patrocinadora');
  const reduzido = plan(0.5);
  const pat = reduzido.items.find(i => i.kind === 'contrapartida');
  assert.deepEqual([pat.action, pat.delta], ['adjust', -25000]);
  assert.equal(pat.txImportedId, 'holerite:2026-09:mensal:pat:2001:aj:1:25000');
  aplica(reduzido);
  assert.equal(plan(0.5).items.filter(i => i.action !== 'skip').length, 0, 'replanejar depois de aplicar não propõe nada');
});

test('percentual que vai a zero estorna a contrapartida e mantém a rubrica do participante', () => {
  const ledger = [
    { date: '2026-09-30', amount: 50000, importedId: 'holerite:2026-09:mensal:prev:2001' },
    { date: '2026-09-30', amount: 50000, importedId: 'holerite:2026-09:mensal:pat:2001' },
  ];
  const plan = planoDaContrapartida(0, { ledgerOf: () => ledger });
  const pat = plan.items.find(i => i.kind === 'contrapartida');
  assert.deepEqual([pat.action, pat.delta], ['adjust', -50000]);
  assert.equal(plan.items.find(i => i.kind === 'previdencia').action, 'skip');
});

test('rubrica removida estorna participante e patrocinadora na conta anterior', () => {
  const ledger = [
    { date: '2026-09-30', amount: 50000, importedId: 'holerite:2026-09:mensal:prev:2001' },
    { date: '2026-09-30', amount: 50000, importedId: 'holerite:2026-09:mensal:pat:2001' },
  ];
  const doc = docOf([slip({ rubricas: [] })]);
  const plan = dep.planDeposits({ doc, month: '2026-09', contas: comContrapartida(1).filter(c => c.id !== 'p2'), ledgerOf: () => ledger });
  const by = Object.fromEntries(plan.items.map(i => [i.kind, i]));
  assert.deepEqual([by.previdencia.action, by.previdencia.delta], ['adjust', -50000]);
  assert.deepEqual([by.contrapartida.action, by.contrapartida.delta], ['adjust', -50000]);
  assert.equal(by.contrapartida.txImportedId, 'holerite:2026-09:mensal:pat:2001:aj:1:0');
  assert.notEqual(by.previdencia.txImportedId, by.contrapartida.txImportedId);
});

test('rubrica mudando de conta estorna a contrapartida antiga e lança a nova', () => {
  const ledger = {
    p1: [
      { date: '2026-09-30', amount: 50000, importedId: 'holerite:2026-09:mensal:prev:2001' },
      { date: '2026-09-30', amount: 50000, importedId: 'holerite:2026-09:mensal:pat:2001' },
    ],
    p2: [],
  };
  const doc = docOf([slip({ rubricas: [rub('2001', 50000)] })], { 2001: { natureza: 'previdencia', conta: 'p2' } });
  const contas = [...comContrapartida(1), { id: 'p2', rotulo: 'Plano filhos', papel: 'previdencia', contrapartida: 0.5 }];
  const plan = dep.planDeposits({ doc, month: '2026-09', contas, ledgerOf: id => ledger[id] ?? [] });
  const p1 = plan.items.filter(i => i.accountId === 'p1');
  const p2 = plan.items.filter(i => i.accountId === 'p2');
  assert.deepEqual(p1.map(i => [i.kind, i.delta]).sort(), [['contrapartida', -50000], ['previdencia', -50000]]);
  assert.deepEqual(p2.map(i => [i.kind, i.amount]).sort(), [['contrapartida', 25000], ['previdencia', 50000]]);
});

test('rubrica pendente sem conta não gera contrapartida', () => {
  const contas = comContrapartida(1);
  const plan = dep.planDeposits({ doc: docOf([slip()]), month: '2026-09', contas, ledgerOf: noLedger });
  assert.deepEqual(plan.pending.map(p => p.codigo), ['2001', '2002']);
  assert.equal(plan.items.some(i => i.kind === 'contrapartida'), false);
});

test('13º com rubrica de previdência também recebe a contrapartida no mesmo tipo', () => {
  const decimo = slip({ competencia: '2026-12', tipo: 'decimoTerceiro', parcela: 2, disponibilidade: '2026-12-20', rubricas: [rub('2001', 20000)] });
  const doc = docOf([decimo], { 2001: { natureza: 'previdencia', conta: 'p1' } });
  const plan = dep.planDeposits({ doc, month: '2026-12', contas: comContrapartida(1), ledgerOf: noLedger });
  const pat = plan.items.find(i => i.kind === 'contrapartida');
  assert.deepEqual([pat.tipo, pat.importedId, pat.amount, pat.date],
    ['decimoTerceiro', 'holerite:2026-12:decimoTerceiro:pat:2001', 20000, '2026-12-20']);
});

test('marca :pat: não é lida como :prev:: participante e contrapartida conciliam separados', () => {
  const ledger = [{ date: '2026-09-30', amount: 50000, importedId: 'holerite:2026-09:mensal:pat:2001' }];
  const plan = planoDaContrapartida(1, { ledgerOf: () => ledger });
  assert.equal(plan.items.find(i => i.kind === 'previdencia').action, 'add', 'a marca da patrocinadora não conta como rubrica');
  assert.equal(plan.items.find(i => i.kind === 'contrapartida').action, 'skip');
});

test('freshness: último lançamento que NÃO veio do holerite e aviso após 90 dias', () => {
  const ledger = [
    { date: '2026-05-10', amount: 1000000, importedId: null },
    { date: '2026-09-30', amount: 64000, importedId: 'holerite:2026-09:mensal:fgts' },
  ];
  const f = dep.statementFreshness(ledger, '2026-10-28');
  assert.equal(f.lastEntry, '2026-09-30');
  assert.equal(f.lastStatement, '2026-05-10');
  assert.equal(f.stale, true);
  assert.equal(dep.statementFreshness(ledger, '2026-08-07').stale, false, '89 dias');
  assert.equal(dep.statementFreshness(ledger, '2026-08-08').stale, false, '90 dias ainda não passa de 90');
  assert.equal(dep.statementFreshness(ledger, '2026-08-09').stale, true, '91 dias');
  assert.deepEqual(dep.statementFreshness([ledger[1]], '2026-10-28'), { lastEntry: '2026-09-30', lastStatement: null, stale: true });
  assert.deepEqual(dep.statementFreshness([], '2026-10-28'), { lastEntry: null, lastStatement: null, stale: true });
});

test('freshness: o extrato do FGTS conta pela DATA DE EMISSÃO aplicada, não pela data do lançamento', () => {
  const ledger = [
    { date: '2026-09-08', amount: -1000000, importedId: 'fgts-extrato:linha:2026-10-20:2026-09-08:saque:-1000000:1' },
    { date: '2026-09-30', amount: 64000, importedId: 'holerite:2026-09:mensal:fgts' },
  ];
  const f = dep.statementFreshness(ledger, '2026-10-28');
  assert.equal(f.lastStatement, '2026-10-20');
  assert.equal(f.stale, false);
  assert.equal(dep.statementFreshness(ledger, '2027-02-01').stale, true, 'mais de 90 dias da emissão');
});

test('freshness: emissão conciliada sem movimento conta pela data registrada', () => {
  const ledger = [{ date: '2026-05-10', amount: 1, importedId: null }];
  const f = dep.statementFreshness(ledger, '2026-10-28', '2026-10-20');
  assert.equal(f.lastStatement, '2026-10-20');
  assert.equal(f.stale, false);
  assert.equal(dep.statementFreshness(ledger, '2027-01-19', '2026-10-20').stale, true, 'mais de 90 dias da emissão');
  const posterior = [...ledger, { date: '2026-11-02', amount: 1, importedId: null }];
  assert.equal(dep.statementFreshness(posterior, '2026-11-10', '2026-10-20').lastStatement, '2026-11-02');
});

test('freshness: abertura do extrato é do extrato e um ajuste manual posterior ainda conta', () => {
  const ledger = [
    { date: '2026-01-01', amount: 1000000, importedId: 'fgts-extrato:abertura:2026-01-01:2026-10-20' },
    { date: '2026-11-02', amount: -5000, importedId: null },
  ];
  assert.equal(dep.statementFreshness(ledger, '2026-11-10').lastStatement, '2026-11-02');
  assert.equal(dep.statementFreshness([ledger[0]], '2026-10-28').lastStatement, '2026-10-20');
});
