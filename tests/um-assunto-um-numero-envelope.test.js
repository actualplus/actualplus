'use strict';
// "Um assunto, um número" com o orçamento em Envelope. O relatório mensal
// ramifica pelo modo, e o Envelope travava em zero o gasto de cada categoria:
// com reembolso maior que o gasto, a despesa do Plano/Dashboard e de Relatórios
// saía maior que a do Fluxo, de Transações e do Executivo — só neste modo.
// Mesma fixture do guardião do Tracking; processo próprio porque o caminho do
// banco fica em cache no módulo.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-um-numero-envelope-'));
const dbPath = path.join(tmpDir, 'db.sqlite');
config.actualBudget.directDbPath = dbPath;
config.actualBudget.contas = [...config.actualBudget.contas, { id: 'cartao', rotulo: 'Cartão', papel: 'cartao' }];
config.actualBudget.accounts = [...config.actualBudget.accounts, { id: 'cartao', name: 'Cartão' }];

const { buildFixture } = require('./_um-numero-fixture.js');
const { auditMonth, findDivergences } = require('../tools/auditoria-valores.js');

buildFixture(dbPath, { budgetType: 'envelope' });
test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

// Pilares: o corte "Por pilar" do Dashboard × o Plano Consciente, como no Tracking.
const SUBJECTS = ['receita', 'despesa', 'resultado', 'fixos', 'gasto livre', 'outros'];
config.actualBudget.fixedCategories = ['Moradia', 'Encargos'];
config.actualBudget.guiltFreeCategories = ['Pessoal'];
const REGIMES = [
  { label: 'agosto fechado', month: '2026-08', now: new Date(2026, 8, 15, 12) },
  { label: 'setembro, dia 15', month: '2026-09', now: new Date(2026, 8, 15, 12) },
];

for (const regime of REGIMES) {
  for (const subject of SUBJECTS) {
    test(`Envelope: ${subject} tem um número só — ${regime.label}`, t => {
      t.mock.timers.enable({ apis: ['Date'], now: regime.now });
      const audit = auditMonth(regime.month, { now: regime.now });
      const values = Object.entries(audit[subject]).filter(([, value]) => value != null);
      assert.ok(values.length >= 2, `${subject} precisa de duas superfícies para comparar`);
      assert.equal(findDivergences(audit).includes(subject), false, JSON.stringify(audit[subject]));
    });
  }
}
