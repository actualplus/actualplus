'use strict';
require('./_setup');

// Web Push disparado no boot do daemon quando a versão do servidor mudou.
// `../actual` é substituído (como em daemon-restart-exit-code.test.js) para o
// require do daemon não puxar o SDK; `../integrations/webpush` é substituído
// para capturar o payload sem bater na rede. Gate e state são os reais, no
// cache isolado por processo do _setup.

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const actualPath  = require.resolve('../actual');
const webpushPath = require.resolve('../integrations/webpush');

require.cache[actualPath] = /** @type {any} */ ({
  id: actualPath, filename: actualPath, loaded: true,
  exports: {
    loadActualAPI: async () => {}, shutdown: async () => {},
    clearBudgetCache: () => {}, _requestReinit: async () => {},
  },
});

let _configured = true;
let _broadcastThrows = false;
let _broadcastResult = { sent: 1, failed: 0, pruned: 0 };
/** @type {any[]} */
const broadcasts = [];

require.cache[webpushPath] = /** @type {any} */ ({
  id: webpushPath, filename: webpushPath, loaded: true,
  exports: {
    isConfigured: () => _configured,
    broadcastWebPush: async (/** @type {any} */ payload) => {
      broadcasts.push(payload);
      if (_broadcastThrows) throw new Error('push service 500');
      return _broadcastResult;
    },
  },
});

const daemon = require('../daemon/daemon.js');
const state  = require('../lib/state.js');
const { version } = require('../package.json');
const { serverBuild } = require('../lib/server-build.js');
const build = serverBuild(require('../daemon/http.js')._assetToken());

/** @param {{configured?: boolean, throws?: boolean, result?: object, seen?: string, seenBuild?: string}} [o] */
function reset({ configured = true, throws = false, result = { sent: 1, failed: 0, pruned: 0 }, seen, seenBuild } = {}) {
  _configured = configured;
  _broadcastThrows = throws;
  _broadcastResult = result;
  broadcasts.length = 0;
  state.saveState({ lastServerVersionNotified: seen, lastServerBuildNotified: seenBuild });
}

test('versão mudou → broadcast único para /sobre, sem badge, e marca o gate', async () => {
  reset({ seen: '0.0.1' });
  await daemon._notifyServerVersionUpdate();

  assert.equal(broadcasts.length, 1);
  const p = broadcasts[0];
  // O título não repete "Actual+": o iOS já o desenha no ícone e na linha
  // "from Actual+" logo abaixo.
  assert.equal(p.title, `Atualizado para a v${version}`);
  assert.ok(!p.title.includes('Actual+'), `título repete o nome do app: ${p.title}`);
  assert.equal(p.path, '/sobre');
  assert.equal(p.tag, 'actualplus-version');
  // A versão é citada UMA vez, no título. O corpo carrega o que é acionável —
  // recarregar o app — em vez de repetir o número.
  assert.ok(!p.body.includes(`v${version}`), `corpo repete a versão do título: ${p.body}`);
  assert.ok(p.body.length > 0, 'corpo não pode ficar vazio');
  assert.ok(!('badge' in p), 'aviso de versão não pode carregar badge');
  assert.equal(state.loadState().lastServerVersionNotified, version);
  assert.equal(state.loadState().lastServerBuildNotified, build);
});

test('mesma versão e hash → nenhum broadcast no restart', async () => {
  reset({ seen: version, seenBuild: build });
  await daemon._notifyServerVersionUpdate();
  assert.equal(broadcasts.length, 0);
});

test('nova publicação sem bump da versão → envia push de atualização', async () => {
  reset({ seen: version });
  state.saveState({ lastServerBuildNotified: 'publicacao-anterior' });
  await daemon._notifyServerVersionUpdate();
  assert.equal(broadcasts.length, 1, 'publicar código novo deve avisar mesmo com package.json inalterado');
  assert.equal(broadcasts[0].title, 'Atualização disponível');
  assert.equal(state.loadState().lastServerBuildNotified, build);
  await daemon._notifyServerVersionUpdate();
  assert.equal(broadcasts.length, 1, 'restart da mesma publicação não repete o push');
});

test('estado antigo com versão mas sem hash → avisa uma vez ao migrar', async () => {
  reset({ seen: version });
  await daemon._notifyServerVersionUpdate();
  await daemon._notifyServerVersionUpdate();
  assert.equal(broadcasts.length, 1);
  assert.equal(state.loadState().lastServerBuildNotified, build);
});

for (const result of [
  { sent: 0, failed: 1, pruned: 0 },
  { sent: 0, failed: 0, pruned: 0 },
  { sent: 0, failed: 0, pruned: 1 },
]) {
  test(`nenhuma entrega aceita (${JSON.stringify(result)}) → mantém pendente para o próximo boot`, async () => {
    reset({ seen: version, seenBuild: 'anterior', result });
    await daemon._notifyServerVersionUpdate();
    assert.equal(state.loadState().lastServerBuildNotified, 'anterior');
    _broadcastResult = { sent: 1, failed: 0, pruned: 0 };
    await daemon._notifyServerVersionUpdate();
    assert.equal(broadcasts.length, 2);
    assert.equal(state.loadState().lastServerBuildNotified, build);
  });
}

test('primeiro boot (gate ausente) → não notifica, mas registra a versão', async () => {
  reset({ seen: undefined });
  assert.equal(state.loadState().lastServerVersionNotified, undefined);
  await daemon._notifyServerVersionUpdate();
  assert.equal(broadcasts.length, 0);
  assert.equal(state.loadState().lastServerVersionNotified, version);
  assert.equal(state.loadState().lastServerBuildNotified, build);
});

test('Web Push desligado → nenhum broadcast e o gate fica intocado', async () => {
  reset({ configured: false, seen: '0.0.1' });
  await daemon._notifyServerVersionUpdate();
  assert.equal(broadcasts.length, 0);
  assert.equal(state.loadState().lastServerVersionNotified, '0.0.1');
});

test('broadcast lança → sem crash e a versão NÃO é marcada (re-tenta no próximo boot)', async () => {
  reset({ seen: '0.0.1', throws: true });
  await daemon._notifyServerVersionUpdate();
  assert.equal(broadcasts.length, 1);
  assert.equal(state.loadState().lastServerVersionNotified, '0.0.1');
});
