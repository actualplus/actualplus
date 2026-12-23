'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

// Salva e restaura fetch global
const originalFetch = global.fetch;

// Versão do @actual-app/api para testes
// @actual-app/api/package.json não é exportado em exports field, ler via fs
const fs = require('fs');
const path = require('path');
const apiEntry = require.resolve('@actual-app/api');
const apiRoot = path.dirname(path.dirname(apiEntry));
const API_VERSION = JSON.parse(fs.readFileSync(path.join(apiRoot, 'package.json'), 'utf8')).version;

test('checkServerCompat: versões iguais → ok:true, mismatch:false', async () => {
  // @ts-ignore
  global.fetch = async () => ({
    ok: true,
    json: async () => ({ build: { version: API_VERSION } }),
  });
  try {
    const { checkServerCompat } = require('../actual/version.js');
    const result = await checkServerCompat();
    assert.equal(result.ok, true);
    assert.equal(result.mismatch, false);
    assert.equal(result.apiVersion, API_VERSION);
    assert.equal(result.serverVersion, API_VERSION);
  } finally {
    global.fetch = originalFetch;
  }
});

test('checkServerCompat: versões diferentes → ok:true, mismatch:true', async () => {
  const otherVersion = '99.0.0';
  // @ts-ignore
  global.fetch = async () => ({
    ok: true,
    json: async () => ({ build: { version: otherVersion } }),
  });
  try {
    const { checkServerCompat } = require('../actual/version.js');
    const result = await checkServerCompat();
    assert.equal(result.ok, true);
    assert.equal(result.mismatch, true);
    assert.equal(result.apiVersion, API_VERSION);
    assert.equal(result.serverVersion, otherVersion);
  } finally {
    global.fetch = originalFetch;
  }
});

test('checkServerCompat: HTTP 500 → ok:false, mismatch:false', async () => {
  // @ts-ignore
  global.fetch = async () => ({
    ok: false,
    status: 500,
  });
  try {
    const { checkServerCompat } = require('../actual/version.js');
    const result = await checkServerCompat();
    assert.equal(result.ok, false);
    assert.equal(result.mismatch, false);
    assert.match(result.error || '', /HTTP 500/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('checkServerCompat: fetch rede falha → ok:false, mismatch:false', async () => {
  // @ts-ignore
  global.fetch = async () => {
    throw new Error('ECONNREFUSED');
  };
  try {
    const { checkServerCompat } = require('../actual/version.js');
    const result = await checkServerCompat();
    assert.equal(result.ok, false);
    assert.equal(result.mismatch, false);
    assert.match(result.error || '', /ECONNREFUSED/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('checkServerCompat: JSON sem build.version → ok:false', async () => {
  // @ts-ignore
  global.fetch = async () => ({
    ok: true,
    json: async () => ({ build: { other: 'field' } }),
  });
  try {
    const { checkServerCompat } = require('../actual/version.js');
    const result = await checkServerCompat();
    assert.equal(result.ok, false);
    assert.equal(result.mismatch, false);
    assert.match(result.error || '', /build.version/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('checkServerCompat: resposta JSON sem build → ok:false', async () => {
  // @ts-ignore
  global.fetch = async () => ({
    ok: true,
    json: async () => ({ other: 'data' }),
  });
  try {
    const { checkServerCompat } = require('../actual/version.js');
    const result = await checkServerCompat();
    assert.equal(result.ok, false);
    assert.equal(result.mismatch, false);
  } finally {
    global.fetch = originalFetch;
  }
});

// ─── Gates ───────────────────────────────────────────────────────────────────

test('shouldSendVersionMismatchAlert: true com estado limpo', () => {
  const { shouldSendVersionMismatchAlert } = require('../lib/gates.js');
  // Limpar estado explicitamente para evitar contaminação de testes anteriores
  require('../lib/state.js').saveState({ lastSdkVersionAlert: null });
  const result = shouldSendVersionMismatchAlert('26.6.0→26.7.0');
  assert.equal(result, true);
});

test('shouldSendVersionMismatchAlert: false para mesmo par após mark', () => {
  const { shouldSendVersionMismatchAlert, markVersionMismatchAlerted } = require('../lib/gates.js');
  const pair = '26.6.0→26.7.0';
  markVersionMismatchAlerted(pair);
  assert.equal(shouldSendVersionMismatchAlert(pair), false);
});

test('shouldSendVersionMismatchAlert: true para novo par', () => {
  const { shouldSendVersionMismatchAlert, markVersionMismatchAlerted } = require('../lib/gates.js');
  const pair1 = '26.6.0→26.7.0';
  const pair2 = '26.6.0→26.8.0';
  markVersionMismatchAlerted(pair1);
  // Pair2 nunca foi alertado, deve retornar true
  assert.equal(shouldSendVersionMismatchAlert(pair2), true);
});

// ─── isApiVersionPublished ───────────────────────────────────────────────────
// Falha fechada de propósito: o auto-reparo instala o que esta função aprovar.

test('isApiVersionPublished: 200 → true', async () => {
  // @ts-ignore
  global.fetch = async () => ({ status: 200 });
  try {
    const { isApiVersionPublished } = require('../actual/version.js');
    assert.equal(await isApiVersionPublished('26.8.1'), true);
  } finally { global.fetch = originalFetch; }
});

test('isApiVersionPublished: 404 (nightly, versão inexistente) → false', async () => {
  // @ts-ignore
  global.fetch = async () => ({ status: 404 });
  try {
    const { isApiVersionPublished } = require('../actual/version.js');
    assert.equal(await isApiVersionPublished('26.9.0-nightly.20260807'), false);
  } finally { global.fetch = originalFetch; }
});

test('isApiVersionPublished: erro de rede → false (não instalo o que não verifiquei)', async () => {
  // @ts-ignore
  global.fetch = async () => { throw new Error('ENOTFOUND registry.npmjs.org'); };
  try {
    const { isApiVersionPublished } = require('../actual/version.js');
    assert.equal(await isApiVersionPublished('26.8.1'), false);
  } finally { global.fetch = originalFetch; }
});

test('isApiVersionPublished: versão vazia → false sem tocar na rede', async () => {
  let called = false;
  // @ts-ignore
  global.fetch = async () => { called = true; return { status: 200 }; };
  try {
    const { isApiVersionPublished } = require('../actual/version.js');
    assert.equal(await isApiVersionPublished(''), false);
    assert.equal(called, false);
  } finally { global.fetch = originalFetch; }
});

// ─── repairSdkVersion ────────────────────────────────────────────────────────

test('repairSdkVersion: monta o npm install com --no-save e --no-package-lock', async () => {
  const { repairSdkVersion } = require('../actual/version.js');
  const calls = [];
  // Alvo = versão realmente instalada, para a releitura do disco bater.
  const result = await repairSdkVersion(API_VERSION, {
    exec: async (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { stdout: '', stderr: '' }; },
  });
  assert.equal(result.ok, true);
  assert.equal(result.installedVersion, API_VERSION);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'npm');
  assert.deepEqual(calls[0].args, [
    'install', `@actual-app/api@${API_VERSION}`, '--no-save', '--no-package-lock',
  ]);
});

test('repairSdkVersion: install que não muda a versão em disco → ok:false', async () => {
  const { repairSdkVersion } = require('../actual/version.js');
  const result = await repairSdkVersion('99.0.0', {
    exec: async () => ({ stdout: '', stderr: '' }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.installedVersion, API_VERSION);
  assert.match(result.error, /esperado 99\.0\.0/);
});

test('repairSdkVersion: npm falhando → ok:false com o erro', async () => {
  const { repairSdkVersion } = require('../actual/version.js');
  const result = await repairSdkVersion('26.8.1', {
    exec: async () => { throw new Error('E404 Not Found'); },
  });
  assert.equal(result.ok, false);
  assert.equal(result.installedVersion, null);
  assert.match(result.error, /E404/);
});

// ─── Gate do auto-reparo ─────────────────────────────────────────────────────
// O teto de uma tentativa por par é a peça de segurança: o reparo termina
// pedindo restart, e sem o teto um install que não resolve viraria loop de
// restart a cada RestartSec.

test('shouldAutoRepairSdk: true com estado limpo', () => {
  const { shouldAutoRepairSdk } = require('../lib/gates.js');
  require('../lib/state.js').saveState({ lastSdkAutoRepair: null });
  assert.equal(shouldAutoRepairSdk('26.8.0→26.8.1'), true);
});

test('shouldAutoRepairSdk: false para o mesmo par depois da tentativa', () => {
  const { shouldAutoRepairSdk, markSdkAutoRepairAttempted } = require('../lib/gates.js');
  const pair = '26.8.0→26.8.1';
  markSdkAutoRepairAttempted(pair);
  assert.equal(shouldAutoRepairSdk(pair), false);
});

test('shouldAutoRepairSdk: par novo volta a liberar', () => {
  const { shouldAutoRepairSdk, markSdkAutoRepairAttempted } = require('../lib/gates.js');
  markSdkAutoRepairAttempted('26.8.0→26.8.1');
  assert.equal(shouldAutoRepairSdk('26.8.1→26.9.0'), true);
});

test('shouldAutoRepairSdk: independente do gate de alerta', () => {
  const { shouldAutoRepairSdk, markVersionMismatchAlerted } = require('../lib/gates.js');
  require('../lib/state.js').saveState({ lastSdkAutoRepair: null });
  markVersionMismatchAlerted('26.8.0→26.8.1');
  assert.equal(shouldAutoRepairSdk('26.8.0→26.8.1'), true,
    'alertar não pode consumir a única tentativa de reparo');
});

// ─── AVISO DE VERSÃO NOVA DO SERVIDOR (Web Push) ────────────────────────────

test('shouldNotifyServerVersionUpdate: false com estado limpo (primeiro boot)', () => {
  const { shouldNotifyServerVersionUpdate } = require('../lib/gates.js');
  require('../lib/state.js').saveState({ lastServerVersionNotified: undefined });
  assert.equal(shouldNotifyServerVersionUpdate('2.150.0'), false);
});

test('shouldNotifyServerVersionUpdate: false para a mesma versão, true para outra', () => {
  const { shouldNotifyServerVersionUpdate, markServerVersionNotified } = require('../lib/gates.js');
  markServerVersionNotified('2.150.0');
  assert.equal(shouldNotifyServerVersionUpdate('2.150.0'), false);
  assert.equal(shouldNotifyServerVersionUpdate('2.151.0'), true, 'deploy re-notifica');
  assert.equal(shouldNotifyServerVersionUpdate('2.149.0'), true, 'rollback também notifica');
});

// ─── repairSdkVersion: o que chega do servidor não vira argumento de npm ─────

test('repairSdkVersion recusa versão fora de X.Y.Z sem chamar o npm', async () => {
  const { repairSdkVersion } = require('../actual/version.js');
  for (const alvo of ['26.9.0-nightly.1', 'latest', '^26.9.0', 'file:../x', '26.9.0 --ignore-scripts=false', '']) {
    let chamou = false;
    const r = await repairSdkVersion(alvo, { exec: async () => { chamou = true; } });
    assert.equal(r.ok, false, alvo);
    assert.equal(chamou, false, `npm não pode rodar para "${alvo}"`);
  }
});

test('repairSdkVersion recusa quando node_modules não é gravável (imagem Docker)', async () => {
  const { repairSdkVersion } = require('../actual/version.js');
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-ro-'));
  let chamou = false;
  const r = await repairSdkVersion('26.9.1', { cwd: dir, exec: async () => { chamou = true; } });
  assert.equal(r.ok, false);
  assert.match(r.error, /node_modules/);
  assert.equal(chamou, false);
});

test('auto-reparo do SDK nasce desligado', () => {
  const { defaultFor } = require('../config/config-schema.js');
  assert.equal(defaultFor('actual.sdkAutoRepair'), false);
  assert.equal(require('../config/config.js').actualBudget.sdkAutoRepair, false);
});
