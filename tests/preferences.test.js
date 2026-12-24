'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const fs       = require('fs');

const {
  PREFERENCES_FILE, loadPreferences, setFavoriteAccount, setNextStepDismissed, setSarcasm,
  setUpdateNotice,
} = require('../lib/preferences.js');
const { NEXT_STEP_IDS } = require('../actual/proximos-passos.js');
const { forget, tamper } = require('./_documentos');
const { getDb } = require('../lib/db.js');

// _setup.js configura AB_ACCOUNTS='abc123:Test Account' — é o único id
// configurado, e a validação de escrita se apoia nisso.
const KNOWN_ID = 'abc123';

function reset() {
  fs.rmSync(PREFERENCES_FILE, { force: true });
  forget('preferences');
}

// ─── LEITURA ─────────────────────────────────────────────────────────────────

test('arquivo ausente devolve preferências vazias', () => {
  reset();
  assert.deepEqual(loadPreferences(), { favoriteAccounts: [], dismissedNextSteps: [], sarcasmo: 'desativado', avisarVersaoNova: true });
});

test('arquivo corrompido devolve vazio em vez de derrubar a página', () => {
  // Preferência é acessório: JSON quebrado não pode custar a página Contas.
  reset();
  fs.writeFileSync(PREFERENCES_FILE, '{isso não é json');
  assert.deepEqual(loadPreferences(), { favoriteAccounts: [], dismissedNextSteps: [], sarcasmo: 'desativado', avisarVersaoNova: true });
});

test('entrada não-string é descartada na leitura', () => {
  // O arquivo é editável à mão (e por agente): lixo entra por ali.
  reset();
  tamper('preferences', JSON.stringify({ favoriteAccounts: [KNOWN_ID, 42, null, { id: 'x' }] }));
  assert.deepEqual(loadPreferences().favoriteAccounts, [KNOWN_ID]);
});

// ─── ESCRITA ─────────────────────────────────────────────────────────────────

test('marcar favorita persiste e devolve a lista nova', () => {
  reset();
  assert.deepEqual(setFavoriteAccount(KNOWN_ID, true), [KNOWN_ID]);
  assert.deepEqual(loadPreferences().favoriteAccounts, [KNOWN_ID]);
});

test('marcar duas vezes não duplica', () => {
  reset();
  setFavoriteAccount(KNOWN_ID, true);
  assert.deepEqual(setFavoriteAccount(KNOWN_ID, true), [KNOWN_ID]);
});

test('desmarcar remove da lista', () => {
  reset();
  setFavoriteAccount(KNOWN_ID, true);
  assert.deepEqual(setFavoriteAccount(KNOWN_ID, false), []);
  assert.deepEqual(loadPreferences().favoriteAccounts, []);
});

test('desmarcar conta que não estava marcada é no-op', () => {
  reset();
  assert.deepEqual(setFavoriteAccount(KNOWN_ID, false), []);
});

test('id fora de AB_ACCOUNTS é recusado e não entra no arquivo', () => {
  // Devolve null como normalizeSubscription: quem responde 400 é o handler.
  reset();
  assert.equal(setFavoriteAccount('conta-que-nao-existe', true), null);
  assert.deepEqual(loadPreferences().favoriteAccounts, []);
});

test('desmarcar id desconhecido também é recusado', () => {
  reset();
  assert.equal(setFavoriteAccount('conta-que-nao-existe', false), null);
});

test('o banco é criado com modo 0600', () => {
  // Mesma postura de sessions.json.
  reset();
  setFavoriteAccount(KNOWN_ID, true);
  assert.equal(fs.statSync(getDb().name).mode & 0o777, 0o600);
});

// ─── setNextStepDismissed ────────────────────────────────────────────────────

test('dispensar um item persiste e devolve a lista nova', () => {
  reset();
  const [id] = NEXT_STEP_IDS;
  assert.deepEqual(setNextStepDismissed(id, true), [id]);
  assert.deepEqual(loadPreferences().dismissedNextSteps, [id]);
});

test('dispensar duas vezes não duplica', () => {
  reset();
  const [id] = NEXT_STEP_IDS;
  setNextStepDismissed(id, true);
  assert.deepEqual(setNextStepDismissed(id, true), [id]);
});

test('reativar remove da lista', () => {
  reset();
  const [id] = NEXT_STEP_IDS;
  setNextStepDismissed(id, true);
  assert.deepEqual(setNextStepDismissed(id, false), []);
  assert.deepEqual(loadPreferences().dismissedNextSteps, []);
});

test('id fora de NEXT_STEP_IDS é recusado e não entra no arquivo', () => {
  reset();
  assert.equal(setNextStepDismissed('item-que-nao-existe', true), null);
  assert.deepEqual(loadPreferences().dismissedNextSteps, []);
});

// ─── Regressão: `_save` parcial apagava a outra preferência ────────────────
// O bug real: `setFavoriteAccount` gravava só `{favoriteAccounts}`, e isso
// apagaria `dismissedNextSteps` gravado antes (e vice-versa).

test('favoritar não apaga dispensa, e dispensar não apaga favorita', () => {
  reset();
  const [stepId] = NEXT_STEP_IDS;
  setFavoriteAccount(KNOWN_ID, true);
  setNextStepDismissed(stepId, true);
  assert.deepEqual(loadPreferences(), {
    favoriteAccounts: [KNOWN_ID],
    dismissedNextSteps: [stepId],
    sarcasmo: 'desativado',
    avisarVersaoNova: true,
  });
});

test('a mesma regressão, na ordem inversa de escrita', () => {
  reset();
  const [stepId] = NEXT_STEP_IDS;
  setNextStepDismissed(stepId, true);
  setFavoriteAccount(KNOWN_ID, true);
  assert.deepEqual(loadPreferences(), {
    favoriteAccounts: [KNOWN_ID],
    dismissedNextSteps: [stepId],
    sarcasmo: 'desativado',
    avisarVersaoNova: true,
  });
});

// ─── Sarcasmo (TARS) ─────────────────────────────────────────────────────────

test('sarcasmo vem desativado quando a chave está ausente', () => {
  reset();
  tamper('preferences', JSON.stringify({ favoriteAccounts: [] }));
  assert.equal(loadPreferences().sarcasmo, 'desativado');
});

test('sarcasmo inválido no arquivo cai em desativado em vez de quebrar a tela', () => {
  reset();
  for (const value of ['ligado', 'TARS', true, 42, null, {}]) {
    tamper('preferences', JSON.stringify({ sarcasmo: value }));
    assert.equal(loadPreferences().sarcasmo, 'desativado', `valor ${JSON.stringify(value)}`);
  }
});

test('ligar TARS persiste e desligar volta para desativado', () => {
  reset();
  assert.equal(setSarcasm('tars'), 'tars');
  assert.equal(loadPreferences().sarcasmo, 'tars');
  assert.equal(setSarcasm('desativado'), 'desativado');
  assert.equal(loadPreferences().sarcasmo, 'desativado');
});

test('valor fora do enum é recusado sem alterar o gravado', () => {
  reset();
  setSarcasm('tars');
  for (const value of ['ligado', 'TARS', '', null, true, 1]) {
    assert.equal(setSarcasm(/** @type {any} */ (value)), null);
    assert.equal(loadPreferences().sarcasmo, 'tars');
  }
});

test('trocar o sarcasmo não apaga favoritas nem dispensas', () => {
  reset();
  const [stepId] = NEXT_STEP_IDS;
  setFavoriteAccount(KNOWN_ID, true);
  setNextStepDismissed(stepId, true);
  setSarcasm('tars');
  assert.deepEqual(loadPreferences(), {
    favoriteAccounts: [KNOWN_ID],
    dismissedNextSteps: [stepId],
    sarcasmo: 'tars',
    avisarVersaoNova: true,
  });
});

// ─── Aviso de versão nova ────────────────────────────────────────────────────

test('desligar o aviso de versão nova persiste e religar volta', () => {
  reset();
  assert.equal(setUpdateNotice(false), false);
  assert.equal(loadPreferences().avisarVersaoNova, false);
  assert.equal(setUpdateNotice(true), true);
  assert.equal(loadPreferences().avisarVersaoNova, true);
});

test('aviso de versão nova recusa valor não booleano sem alterar o gravado', () => {
  reset();
  setUpdateNotice(false);
  for (const value of ['false', 'true', 0, 1, null, undefined]) {
    assert.equal(setUpdateNotice(value), null, `valor ${JSON.stringify(value)}`);
  }
  assert.equal(loadPreferences().avisarVersaoNova, false);
});
