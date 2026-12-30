'use strict';
const { writeParameters, baseParameters } = require('./_setup');

/**
 * A camada entre o parameters.json e o `PUT /api/config`.
 *
 * Duas coisas aqui são de segurança, não de conveniência, e é por elas que este
 * arquivo existe:
 *
 *   • **Segredo nunca volta ao browser.** O GET manda `{set: true|false}` no
 *     lugar do valor. Sem isso a senha do Actual, as chaves de API e o CPF do
 *     titular sairiam do servidor para um cliente que pode estar em qualquer
 *     lugar — e o `--force-*` mais inofensivo não desfaz isso.
 *   • **Sentinela para "manter".** Como o campo chega vazio no formulário, um
 *     PUT ingênuo apagaria toda credencial a cada save. O bug seria descoberto
 *     no tick seguinte, com o bank sync falhando por senha em branco.
 */
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const config = require('../config/config.js');
const { loadParameters } = require('../lib/parameters.js');
const {
  KEEP, readForEditor, secretValues, applyEdit, applyDebtLink, applyInvestmentLink, applyIdentityDocumentConfirm, mergeSecrets,
  restartNeededFor,
} = require('../config/config-editor.js');

/** Config completa, com todo segredo preenchido. */
function comSegredos() {
  const p = baseParameters();
  p.actual.password = 'senha-do-actual';
  p.actual.apiKey = 'actual_chave-secreta';
  p.pushover = { user: 'u-secreto', token: 't-secreto' };
  p.llm.anthropic.apiKey = 'sk-ant-secreta';
  p.email.smtpPass = 'senha-smtp';
  p.pluggy.clientSecret = 'client-secreto';
  p.autotransferencia = { documentos: ['111.111.111-11'], modo: 'off' };
  return p;
}

test.afterEach(() => { writeParameters(); });

test('religar o semanal pela Configuração pula as semanas desligadas entre sincronizações', t => {
  const { initPeriodicEmails, dueReportPeriod, markReportPeriodSent } = require('../lib/gates.js');
  const { loadState, saveState } = require('../lib/state.js');
  const fields = ['periodicEmailsStart', 'periodicEmailOutages', 'lastWeeklyEmail', 'lastWeeklyEmailPeriod'];
  const saved = loadState();
  t.after(() => saveState(Object.fromEntries(fields.map(key => [key, saved[key] ?? null]))));
  saveState(Object.fromEntries(fields.map(key => [key, null])));
  const p = baseParameters();
  p.email = { smtpHost: 'smtp.test', smtpPort: 587, smtpUser: 'u', smtpPass: 'p', from: 'a@b.c', to: 'd@e.f' };
  writeParameters(p);
  const started = new Date('2026-10-31T12:00:00-03:00');
  t.mock.timers.enable({ apis: ['Date'], now: started });
  initPeriodicEmails(started);

  t.mock.timers.setTime(Date.parse('2026-11-04T12:00:00-03:00'));
  p.notify.weekly = 'off';
  assert.equal(applyEdit(p).ok, true);
  assert.equal(dueReportPeriod('weekly'), null);

  t.mock.timers.setTime(Date.parse('2026-11-23T12:00:00-03:00'));
  p.notify.weekly = 'email';
  assert.equal(applyEdit(p).ok, true);
  assert.equal(dueReportPeriod('weekly'), '2026-10-31', 'preserva a edição que venceu com o canal ligado');
  markReportPeriodSent('weekly', '2026-10-31');
  assert.equal(dueReportPeriod('weekly'), null, 'pula todas as edições vencidas com o canal desligado');
  t.mock.timers.setTime(Date.parse('2026-11-23T22:00:00-03:00'));
  assert.equal(dueReportPeriod('weekly'), '2026-11-21');
});

// ─── Leitura ─────────────────────────────────────────────────────────────────

test('nenhum segredo aparece no payload do GET', () => {
  writeParameters(comSegredos());
  const { values, secrets } = readForEditor();

  // Varredura no JSON inteiro: uma chave nova marcada como secret que escapasse
  // da censura seria pega aqui, mesmo sem teste próprio.
  const serializado = JSON.stringify(values);
  for (const segredo of ['senha-do-actual', 'actual_chave-secreta', 'u-secreto', 't-secreto', 'sk-ant-secreta',
    'senha-smtp', 'client-secreto', '111.111.111-11', 'test-budget-id']) {
    assert.equal(serializado.includes(segredo), false, `"${segredo}" vazou no GET`);
  }

  // O que o formulário recebe é só a informação de que existe valor gravado.
  assert.equal(secrets['actual.password'], true);
  assert.equal(secrets['actual.apiKey'], true);
  assert.equal(secrets['pushover.token'], true);
  assert.equal(secrets['autotransferencia.documentos'], true);
});

test('secretValues lista cada segredo, inclusive cada documento da lista', () => {
  writeParameters(comSegredos());
  const valores = secretValues();
  for (const segredo of ['senha-do-actual', 't-secreto', 'sk-ant-secreta', 'senha-smtp',
    'client-secreto', '111.111.111-11', '11111111111']) {
    assert.ok(valores.includes(segredo), `"${segredo}" ficou fora da redação`);
  }
});

test('segredo em branco é reportado como não preenchido', () => {
  writeParameters();   // base não tem credencial nenhuma
  const { secrets } = readForEditor();
  assert.equal(secrets['pushover.token'], false);
  assert.equal(secrets['email.smtpPass'], false);
  assert.equal(secrets['autotransferencia.documentos'], false, 'lista vazia conta como vazio');
});

test('o que não é segredo volta inteiro', () => {
  writeParameters(comSegredos());
  const { values } = readForEditor();
  assert.equal(values.actual.serverUrl, 'https://test.invalid');
  assert.deepEqual(values.contas.map(c => c.id), ['abc123', 'inv001', 'eco001']);
  assert.equal(values.plano.fixedRatioMax, 0.70);
});

test('o schema serializado perde as funções mas anuncia que elas existem', () => {
  const { schema } = readForEditor();
  const todas = schema.flatMap(s => s.vars);
  const janelas = todas.find(v => v.path === 'daemon.lightSyncWindows');
  assert.ok(janelas);
  // `validate` não atravessa JSON; sem o aviso, o formulário acharia que a
  // validação dele é a palavra final.
  assert.equal(janelas.validate, undefined);
  assert.equal(janelas.hasValidator, true);
  assert.equal(todas.find(v => v.path === 'actual.serverUrl').hasValidator, true);
  assert.equal(todas.find(v => v.path === 'email.smtpHost').hasValidator, false);
});

test('o GET carrega o estado de setup, para a página abrir já apontando o erro', () => {
  writeParameters({ actual: { serverUrl: '', password: '', budgetId: '', budgetName: '' } });
  const { setupNeeded, errors } = readForEditor();
  assert.equal(setupNeeded, true);
  assert.ok(errors.some(e => e.path === 'actual.serverUrl'));
});

// ─── Sentinela ───────────────────────────────────────────────────────────────

test('a sentinela preserva o segredo gravado', () => {
  const atual = comSegredos();
  const enviado = JSON.parse(JSON.stringify(atual));
  enviado.actual.password = KEEP;
  enviado.pushover.token  = KEEP;

  const mesclado = mergeSecrets(enviado, atual);
  assert.equal(mesclado.actual.password, 'senha-do-actual');
  assert.equal(mesclado.pushover.token, 't-secreto');
});

test('campo de segredo AUSENTE também é "manter"', () => {
  // O formulário pode simplesmente não enviar o que o usuário não tocou.
  const atual = comSegredos();
  const enviado = JSON.parse(JSON.stringify(atual));
  delete enviado.actual.password;
  assert.equal(mergeSecrets(enviado, atual).actual.password, 'senha-do-actual');
});

test('string vazia APAGA o segredo — é como se revoga uma credencial', () => {
  const atual = comSegredos();
  const enviado = JSON.parse(JSON.stringify(atual));
  enviado.pushover.token = '';
  assert.equal(mergeSecrets(enviado, atual).pushover.token, '');
});

test('valor novo sobrescreve', () => {
  const atual = comSegredos();
  const enviado = JSON.parse(JSON.stringify(atual));
  enviado.llm.anthropic.apiKey = 'sk-ant-nova';
  assert.equal(mergeSecrets(enviado, atual).llm.anthropic.apiKey, 'sk-ant-nova');
});

// ─── Gravação ────────────────────────────────────────────────────────────────

test('o ciclo GET → PUT não apaga credencial nenhuma', () => {
  // Este é o teste que importa: é exatamente o que a página faz ao abrir e
  // salvar sem o usuário digitar senha alguma.
  writeParameters(comSegredos());
  const { values } = readForEditor();

  const resultado = applyEdit(values);
  assert.deepEqual(resultado.errors, []);
  assert.equal(resultado.ok, true);

  const gravado = loadParameters().data;
  assert.equal(gravado.actual.password, 'senha-do-actual');
  assert.equal(gravado.pushover.token, 't-secreto');
  assert.equal(gravado.llm.anthropic.apiKey, 'sk-ant-secreta');
  assert.deepEqual(gravado.autotransferencia.documentos, ['111.111.111-11']);
});

test('GET → PUT mantém automático omitido e manual explícito como preferência', () => {
  const automatico = baseParameters();
  automatico.contas[0].chequeEspecial = 1000000;
  writeParameters(automatico);
  assert.equal(readForEditor().values.contas[0].chequeEspecialModo, undefined);
  assert.equal(applyEdit(readForEditor().values).ok, true);
  assert.equal(loadParameters().data.contas[0].chequeEspecialModo, undefined);

  const manual = readForEditor().values;
  manual.contas[0].chequeEspecialModo = 'manual';
  assert.equal(applyEdit(manual).ok, true);
  assert.equal(loadParameters().data.contas[0].chequeEspecialModo, 'manual');
});

test('config inválida é recusada ANTES de tocar o disco', () => {
  writeParameters(comSegredos());
  const antes = JSON.stringify(loadParameters().data);

  const invalida = comSegredos();
  invalida.actual.serverUrl = 'nao-e-url';
  const resultado = applyEdit(invalida);

  assert.equal(resultado.ok, false);
  assert.ok(resultado.errors.some(e => e.path === 'actual.serverUrl'));
  // Gravar um arquivo inválido poria o daemon em setupNeeded e pararia os ticks
  // por causa de um formulário mal preenchido.
  assert.equal(JSON.stringify(loadParameters().data), antes, 'o disco foi tocado');
  assert.equal(config.setupNeeded, false, 'a config viva foi contaminada');
});

test('corpo que não é objeto é recusado sem explodir', () => {
  for (const lixo of [null, [], 'texto', 42]) {
    const r = applyEdit(/** @type {any} */ (lixo));
    assert.equal(r.ok, false, `${JSON.stringify(lixo)} deveria ser recusado`);
  }
});

test('gravar aplica na config viva sem restart', () => {
  writeParameters(comSegredos());
  const alterada = comSegredos();
  alterada.notify.spending = 'off';
  alterada.plano.reserveTargetMonths = 9;

  assert.equal(applyEdit(alterada).ok, true);
  // `reloadParameters` muta in place — o tick seguinte já vê o valor novo.
  assert.equal(config.notify.spending, 'off');
  assert.equal(config.actualBudget.reserveTargetMonths, 9);
});

// ─── Restart ─────────────────────────────────────────────────────────────────

test('só o que é lido no load do módulo pede restart', () => {
  const antes = baseParameters();
  const depois = baseParameters();
  depois.notify.daily = 'off';
  depois.plano.fixedRatioMax = 0.5;
  // Nada disso é lido no load: tudo é lido por chamada e aplica na hora.
  assert.deepEqual(restartNeededFor(antes, depois), []);

  // O provedor do LLM também: `integrations/llm/index.js` escolhe provedor e adaptador a
  // cada chamada, e a projeção é recarregada ao salvar. Trocar principal ou reserva aplica na hora.
  depois.llm.provider = 'openai';
  depois.llm.openai.apiKey = 'sk-openai';
  depois.llm.backupProvider = 'deepseek';
  assert.deepEqual(restartNeededFor(antes, depois), []);
});

test('trocar o provedor do LLM grava e não pede restart', () => {
  writeParameters(comSegredos());
  const alterada = comSegredos();
  alterada.llm.provider = 'openai';
  alterada.llm.openai.apiKey = 'sk-openai';
  alterada.llm.openai.model = 'gpt-5';

  const r = applyEdit(alterada);
  assert.equal(r.ok, true);
  assert.deepEqual(r.restartNeeded, []);
  // Gravou de verdade, e a próxima chamada ao LLM já usa o provedor novo.
  assert.equal(loadParameters().data.llm.provider, 'openai');
});

// ─── Vínculo de dívida (dividaId) ──────────────────────────────────────────
//
// Escrita pequena e dedicada — não passa por `applyEdit`, que espera o
// documento inteiro e a censura de segredo. `dividaId` não é segredo nenhum.

test.beforeEach(() => {
  writeParameters({ contas: [...baseParameters().contas, { id: 'loan001', rotulo: 'Financiamento Exemplo', papel: 'emprestimo' }] });
});

test('applyDebtLink grava dividaId na conta correta', () => {
  const resultado = applyDebtLink('loan001', 'IPOC-1');
  assert.equal(resultado.ok, true);
  const salvo = loadParameters().data;
  assert.equal(salvo.contas.find(c => c.id === 'loan001').dividaId, 'IPOC-1');
});

test('applyDebtLink com dividaId null desvincula', () => {
  applyDebtLink('loan001', 'IPOC-1');
  const resultado = applyDebtLink('loan001', null);
  assert.equal(resultado.ok, true);
  const salvo = loadParameters().data;
  assert.equal(salvo.contas.find(c => c.id === 'loan001').dividaId, null);
});

test('applyDebtLink recusa conta desconhecida', () => {
  const resultado = applyDebtLink('conta-inexistente', 'IPOC-1');
  assert.equal(resultado.ok, false);
  assert.ok(resultado.errors.some(e => e.path === 'contas'));
});

test('applyDebtLink recusa conta que não é papel emprestimo', () => {
  const resultado = applyDebtLink('abc123', 'IPOC-1'); // conta padrão de baseParameters(), papel corrente
  assert.equal(resultado.ok, false);
  assert.ok(resultado.errors.some(e => e.path.includes('dividaId')));
});

test('applyDebtLink não mexe em nenhum outro campo da conta ou do documento', () => {
  const antes = loadParameters().data;
  applyDebtLink('loan001', 'IPOC-1');
  const depois = loadParameters().data;
  assert.equal(depois.contas.find(c => c.id === 'loan001').rotulo, 'Financiamento Exemplo');
  assert.deepEqual(depois.actual, antes.actual);
});

// ─── Vínculo de investimento (investimentoItemIds) ─────────────────────────
//
// Mesmo raciocínio de `applyDebtLink`, mas em array — uma conta investimento/
// reserva pode agregar posições de vários itens Pluggy.

test('applyInvestmentLink: link adiciona o itemId ao array da conta', () => {
  writeParameters({
    contas: [...baseParameters().contas],
  });
  const contaInvest = loadParameters().data.contas.find(c => c.papel === 'investimento');
  const resultado = applyInvestmentLink(contaInvest.id, 'item-1', 'link');
  assert.equal(resultado.ok, true);
  const salvo = loadParameters().data.contas.find(c => c.id === contaInvest.id);
  assert.deepEqual(salvo.investimentoItemIds, ['item-1']);
});

test('applyInvestmentLink: link é idempotente (item já presente não duplica)', () => {
  const contaInvest = loadParameters().data.contas.find(c => c.papel === 'investimento');
  applyInvestmentLink(contaInvest.id, 'item-1', 'link');
  const resultado = applyInvestmentLink(contaInvest.id, 'item-1', 'link');
  assert.equal(resultado.ok, true);
  const salvo = loadParameters().data.contas.find(c => c.id === contaInvest.id);
  assert.deepEqual(salvo.investimentoItemIds, ['item-1']);
});

test('applyInvestmentLink: unlink remove o itemId do array', () => {
  const contaInvest = loadParameters().data.contas.find(c => c.papel === 'investimento');
  applyInvestmentLink(contaInvest.id, 'item-1', 'link');
  const resultado = applyInvestmentLink(contaInvest.id, 'item-1', 'unlink');
  assert.equal(resultado.ok, true);
  const salvo = loadParameters().data.contas.find(c => c.id === contaInvest.id);
  assert.deepEqual(salvo.investimentoItemIds, []);
});

test('applyInvestmentLink: conta desconhecida falha sem escrever', () => {
  const resultado = applyInvestmentLink('conta-inexistente', 'item-1', 'link');
  assert.equal(resultado.ok, false);
});

test('applyInvestmentLink: link em conta papel corrente é recusado pela validação', () => {
  const contaCorrente = loadParameters().data.contas.find(c => c.papel === 'corrente');
  const resultado = applyInvestmentLink(contaCorrente.id, 'item-1', 'link');
  assert.equal(resultado.ok, false);
});

// ─── Identidade — confirmação de candidato ──────────────────────────────────
//
// Escrita pequena e dedicada, mesmo padrão de `applyDebtLink`.

test('applyIdentityDocumentConfirm: acrescenta dígito novo a autotransferencia.documentos', () => {
  writeParameters();
  const resultado = applyIdentityDocumentConfirm('22222222222');
  assert.equal(resultado.ok, true);
  const salvo = loadParameters().data;
  assert.deepEqual(salvo.autotransferencia.documentos, ['22222222222']);
});

test('applyIdentityDocumentConfirm: documento já presente não duplica', () => {
  writeParameters({ autotransferencia: { documentos: ['22222222222'], modo: 'off' } });
  const resultado = applyIdentityDocumentConfirm('22222222222');
  assert.equal(resultado.ok, true);
  const salvo = loadParameters().data;
  assert.deepEqual(salvo.autotransferencia.documentos, ['22222222222']);
});

test('applyIdentityDocumentConfirm: não mexe em nenhum outro campo do documento', () => {
  writeParameters();
  const antes = loadParameters().data;
  applyIdentityDocumentConfirm('22222222222');
  const depois = loadParameters().data;
  assert.deepEqual(depois.actual, antes.actual);
  assert.equal(depois.autotransferencia.modo, antes.autotransferencia.modo);
});

// ─── Endereço sugerido pela imagem completa ──────────────────────────────────

test('ACTUALPLUS_ACTUAL_URL preenche o servidor só enquanto nenhum foi gravado', t => {
  t.after(() => { delete process.env.ACTUALPLUS_ACTUAL_URL; });
  process.env.ACTUALPLUS_ACTUAL_URL = 'http://127.0.0.1:5006';

  const semServidor = baseParameters();
  delete semServidor.actual.serverUrl;
  writeParameters(semServidor);
  assert.equal(readForEditor().values.actual.serverUrl, 'http://127.0.0.1:5006');
  assert.equal(loadParameters().data.actual.serverUrl, undefined, 'a sugestão não é gravada');

  const comServidor = baseParameters();
  comServidor.actual.serverUrl = 'http://outro:5006';
  writeParameters(comServidor);
  assert.equal(readForEditor().values.actual.serverUrl, 'http://outro:5006');
});

test('sem ACTUALPLUS_ACTUAL_URL o campo do servidor continua vazio', () => {
  const semServidor = baseParameters();
  delete semServidor.actual.serverUrl;
  writeParameters(semServidor);
  assert.equal(readForEditor().values.actual.serverUrl, undefined);
});

test('backup restaurado: app carrega, diz o que falta e onde, e não usa a marca', () => {
  const { removerSegredos, MARCA } = require('../lib/segredos-config.js');
  const restaurado = removerSegredos(comSegredos());
  writeParameters(restaurado);
  config.reloadParameters();

  assert.equal(config.setupNeeded, true);
  assert.ok(config.configErrors.some(e => e.path === 'actual.password'));
  assert.equal(config.actualBudget.password, '');
  assert.equal(config.pushover.token, '');
  assert.deepEqual(config.missingSecrets, restaurado[MARCA]);

  const { removedSecrets, secrets } = readForEditor();
  const token = removedSecrets.find(item => item.path === 'pushover.token');
  assert.ok(token.label && token.tab && token.section);
  assert.equal(secrets['pushover.token'], false);
});

test('salvar mantém na marca só o que continua faltando', () => {
  const { removerSegredos, MARCA } = require('../lib/segredos-config.js');
  const completo = comSegredos();
  writeParameters(removerSegredos(completo));
  config.reloadParameters();

  const enviado = readForEditor().values;
  delete enviado[MARCA];
  enviado.actual = { ...enviado.actual, password: completo.actual.password,
    budgetId: completo.actual.budgetId };
  enviado.llm.anthropic.apiKey = completo.llm.anthropic.apiKey;
  const resultado = applyEdit(enviado);
  assert.deepEqual(resultado.errors, []);

  const gravado = loadParameters().data;
  assert.ok(gravado[MARCA].includes('pushover.token'));
  assert.ok(!gravado[MARCA].includes('actual.password'));
  assert.equal(gravado.pushover?.token, undefined);
});

test('GET diz quando o último backup ficou sem a configuração, sem trecho do arquivo', async () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { snapshotCacheDir } = require('../lib/backup.js');
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-backup-'));
  fs.writeFileSync(path.join(cacheDir, 'parameters.json'), '{"actual":{"password":"segredo-x"');
  await snapshotCacheDir({ cacheDir, today: '2026-12-25' });
  writeParameters(comSegredos());

  assert.equal(readForEditor().backupWithoutConfig, null);
  const resposta = readForEditor(undefined, { cacheDir });
  assert.deepEqual(resposta.backupWithoutConfig, { reason: 'json' });
  assert.doesNotMatch(JSON.stringify(resposta), /segredo-x/);
});
