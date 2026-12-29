'use strict';
// @ts-check
// Recusa temporária do servidor de e-mail: o envio tenta de novo só quando é
// certo que a mensagem não foi aceita, e a falha final chega ao alerta como
// falha de e-mail.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const nodemailer = require('nodemailer');

const config = require('../config/config.js');

const cachePaths = {
  transport: require.resolve('../email/transport.js'),
  utils: require.resolve('../lib/utils.js'),
  actual: require.resolve('../actual'),
  email: require.resolve('../email'),
  notify: require.resolve('../integrations/notify.js'),
  pipeline: require.resolve('../orchestration/pipeline.js'),
};

const EMAIL = {
  smtpHost: 'smtp.example.com', smtpPort: 587, smtpUser: 'usuario@example.com',
  smtpPass: 'senha-ficticia', from: 'de@example.com', to: 'para@example.com',
};
const DOCUMENT = { subject: 'Teste', preheader: 'Teste', html: '<p>Teste</p>', text: 'Teste' };

/** @param {Record<string, any>} fields */
const smtpError = fields => Object.assign(new Error('Message failed: recusado'), fields);
const TEMPORARY = smtpError({ code: 'EMESSAGE', responseCode: 451, command: 'DATA' });

/**
 * Carrega o transporte com `sendMail` roteirizado: cada item de `script` é o erro
 * daquela tentativa; acabado o roteiro, o envio dá certo.
 * @param {import('node:test').TestContext} t @param {Error[]} script
 */
function scripted(t, script) {
  const attempts = { count: 0 };
  t.mock.method(nodemailer, 'createTransport', () => ({
    sendMail: async () => {
      const error = script[attempts.count];
      attempts.count += 1;
      if (error) throw error;
    },
  }));
  const utils = require('../lib/utils.js');
  /** @type {string[]} */ const logs = [];
  const previous = require.cache[cachePaths.utils];
  require.cache[cachePaths.utils] = /** @type {any} */ ({
    id: cachePaths.utils, filename: cachePaths.utils, loaded: true,
    exports: { ...utils, log: (/** @type {string} */ line) => logs.push(line) },
  });
  delete require.cache[cachePaths.transport];
  const transport = require('../email/transport.js');
  require.cache[cachePaths.utils] = previous;
  delete require.cache[cachePaths.transport];
  return { transport, attempts, logs };
}

/**
 * Avança o relógio falso até a promessa terminar; devolve o tempo esperado.
 * @param {import('node:test').TestContext} t @param {Promise<any>} promise
 */
async function elapse(t, promise) {
  let done = false;
  const settled = promise.finally(() => { done = true; });
  settled.catch(() => {});
  let waited = 0;
  while (!done && waited < 60_000) {
    await new Promise(resolve => setImmediate(resolve));
    if (done) break;
    t.mock.timers.tick(1000);
    waited += 1000;
  }
  await settled;
  return waited;
}

test('451 e depois sucesso: envia uma vez, após 5 s, e registra a nova tentativa', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { transport, attempts, logs } = scripted(t, [TEMPORARY]);
  assert.equal(await elapse(t, transport.send(EMAIL, DOCUMENT)), 5000);
  assert.equal(attempts.count, 2);
  const retry = logs.filter(line => /nova tentativa/.test(line));
  assert.equal(retry.length, 1);
  assert.match(retry[0], /451/);
  assert.doesNotMatch(logs.join('\n'), /example\.com|senha-ficticia/);
});

test('451 persistente: três tentativas, 25 s de espera e a falha sobe marcada', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { transport, attempts } = scripted(t, [TEMPORARY, TEMPORARY, TEMPORARY, TEMPORARY]);
  const sending = transport.send(EMAIL, DOCUMENT);
  const failure = sending.then(() => null, e => e);
  assert.equal(await elapse(t, failure), 25_000);
  assert.equal(attempts.count, 3);
  assert.equal((await failure).emailFailureCode, '451');
});

for (const [label, fields] of /** @type {[string, Record<string, any>][]} */ ([
  ['falha de DNS', { code: 'EDNS', command: 'CONN' }],
  ['conexão recusada', { code: 'ESOCKET', syscall: 'connect', command: 'CONN' }],
])) {
  test(`${label} antes do envio repete`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { transport, attempts } = scripted(t, [smtpError(fields)]);
    await elapse(t, transport.send(EMAIL, DOCUMENT));
    assert.equal(attempts.count, 2);
  });
}

for (const [label, fields] of /** @type {[string, Record<string, any>][]} */ ([
  ['550', { code: 'EMESSAGE', responseCode: 550, command: 'DATA' }],
  ['autenticação recusada', { code: 'EAUTH', responseCode: 535, command: 'AUTH PLAIN' }],
  ['autenticação recusada com 4xx', { code: 'EAUTH', responseCode: 454, command: 'AUTH PLAIN' }],
  ['queda durante a transmissão', { code: 'ECONNECTION', command: 'CONN' }],
  ['erro de socket durante a transmissão', { code: 'ESOCKET', syscall: 'write', command: 'CONN' }],
  ['tempo esgotado', { code: 'ETIMEDOUT', command: 'CONN' }],
])) {
  test(`${label} não repete`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { transport, attempts } = scripted(t, [smtpError(fields)]);
    await assert.rejects(elapse(t, transport.send(EMAIL, DOCUMENT)));
    assert.equal(attempts.count, 1);
  });
}

/**
 * Erro que o nodemailer de verdade produz contra um servidor falso em claro.
 * @param {{auth?: string, data?: string|null}} replies  `data: null` derruba a
 *   conexão no meio da transmissão.
 */
async function realError({ auth = '235 ok', data = '250 ok' }) {
  const server = net.createServer(socket => {
    let inData = false;
    socket.write('220 fake ESMTP\r\n');
    socket.on('data', chunk => {
      const text = chunk.toString('utf8');
      if (inData) {
        if (data === null) socket.destroy();
        else if (text.endsWith('\r\n.\r\n')) { inData = false; socket.write(data + '\r\n'); }
        return;
      }
      const verb = text.split(/[ \r]/)[0].toUpperCase();
      if (verb === 'EHLO') socket.write('250-fake\r\n250 AUTH PLAIN\r\n');
      else if (verb === 'AUTH') socket.write(auth + '\r\n');
      else if (verb === 'DATA') { inData = true; socket.write('354 go ahead\r\n'); }
      else if (verb === 'QUIT') socket.end('221 bye\r\n');
      else socket.write('250 ok\r\n');
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const { port } = /** @type {net.AddressInfo} */ (server.address());
  try {
    await nodemailer.createTransport({
      host: '127.0.0.1', port, secure: false, ignoreTLS: true, auth: { user: 'u', pass: 'p' },
    }).sendMail({ from: EMAIL.from, to: EMAIL.to, subject: 'x', text: 'x' });
    throw new Error('o envio deveria ter falhado');
  } catch (e) { return /** @type {any} */ (e); }
  finally { server.close(); }
}

test('erros reais do nodemailer: só a recusa temporária da mensagem é repetível', async () => {
  const { _isSafeToRetry } = require('../email/transport.js');
  assert.equal(_isSafeToRetry(await realError({ data: '451 4.3.0 tente depois' })), true);
  assert.equal(_isSafeToRetry(await realError({ data: '550 5.1.1 recusado' })), false);
  assert.equal(_isSafeToRetry(await realError({ auth: '454 4.7.0 indisponivel' })), false);
  assert.equal(_isSafeToRetry(await realError({ data: null })), false);
});

test('erro real de conexão recusada é repetível', async () => {
  const { _isSafeToRetry } = require('../email/transport.js');
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const { port } = /** @type {net.AddressInfo} */ (server.address());
  await new Promise(resolve => server.close(resolve));
  const error = await nodemailer.createTransport({ host: '127.0.0.1', port })
    .sendMail({ from: EMAIL.from, to: EMAIL.to, text: 'x' }).then(() => null, e => e);
  assert.equal(_isSafeToRetry(error), true);
});

/**
 * Pipeline com a Agenda do dia saindo pelo transporte roteirizado.
 * @param {import('node:test').TestContext} t
 * @param {{script: Error[], locale?: 'pt-BR'|'en', forced?: boolean}} opts
 */
function morning(t, { script, locale = 'pt-BR', forced = false }) {
  const { transport, attempts } = scripted(t, script);
  /** @type {Record<string, any>} */ const cache = require.cache;
  const previous = Object.values(cachePaths).map(path => [path, cache[path]]);
  const fake = (/** @type {string} */ path, /** @type {object} */ exports) => {
    cache[path] = { id: path, filename: path, loaded: true, exports };
  };
  /** @type {{title: string, body: string}[]} */ const alerts = [];
  const sent = { marked: 0 };
  const utils = require('../lib/utils.js');
  fake(cachePaths.utils, {
    ...utils, shouldSendMorningBriefing: () => true, wantsChannel: () => true,
    markMorningBriefingSent: () => { sent.marked += 1; }, isReportLate: () => false,
    loadPreferences: () => ({ favoriteAccounts: [] }), loadState: () => ({}), saveState: () => {},
  });
  fake(cachePaths.actual, { ...require('../actual'), fetchMorningBriefingData: () => ({}) });
  fake(cachePaths.email, { sendMorningBriefing: () => transport.send(EMAIL, DOCUMENT) });
  fake(cachePaths.notify, {
    ...require('../integrations/notify.js'),
    sendErrorAlert: async (/** @type {string} */ title, /** @type {string} */ body) => {
      alerts.push({ title, body });
      return true;
    },
  });
  delete cache[cachePaths.pipeline];
  const original = {
    email: config.email.smtpHost, localization: config.localization,
    pushover: { ...config.pushover }, pluggy: { ...config.pluggy },
  };
  config.email.smtpHost = EMAIL.smtpHost;
  config.localization = { ...config.localization, locale };
  Object.assign(config.pluggy, { clientId: '', clientSecret: '' });
  const pipeline = require('../orchestration/pipeline.js');
  pipeline.setFlags({ DRY_RUN: false, NO_NOTIFY: false, FORCE_MORNING: forced });
  t.after(() => {
    config.email.smtpHost = original.email;
    config.localization = original.localization;
    Object.assign(config.pushover, original.pushover);
    Object.assign(config.pluggy, original.pluggy);
    for (const [path, entry] of previous) {
      if (entry) cache[/** @type {string} */ (path)] = entry;
      else delete cache[/** @type {string} */ (path)];
    }
  });
  const ctx = /** @type {any} */ ({
    warnings: [], abFailed: [], pluggyFailed: [], missedReports: [], overdraftAccounts: [],
    prevFingerprint: { abFailed: [], pluggyFailed: [] },
    currFingerprint: { abFailed: [], pluggyFailed: [] },
    bankSync: { attempted: true, accounts: {}, checkedAccountNames: [], pluggyAccountNames: [] },
  });
  const phase = pipeline.PHASES.find(p => p.name === 'morningBriefing');
  return {
    attempts, sent, alerts,
    async tick() {
      await elapse(t, Promise.resolve(phase?.fn(ctx)));
      await pipeline.doErrorNotifications(ctx);
    },
  };
}

test('Agenda do dia: 451 e depois sucesso marca como enviada e não alerta', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = morning(t, { script: [TEMPORARY] });
  await h.tick();
  assert.equal(h.attempts.count, 2);
  assert.equal(h.sent.marked, 1);
  assert.deepEqual(h.alerts, []);
});

test('Agenda do dia: 451 persistente fica pendente e o alerta diz que foi o e-mail', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = morning(t, { script: [TEMPORARY, TEMPORARY, TEMPORARY] });
  await h.tick();
  assert.equal(h.sent.marked, 0);
  assert.equal(h.alerts.length, 1);
  assert.equal(h.alerts[0].body.split('\n')[0], '• Falha no envio do e-mail da agenda do dia '
    + '(código 451). Será tentado de novo no próximo sync completo.');
});

test('alerta da Agenda do dia em inglês', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = morning(t, { locale: 'en', script: [smtpError({ code: 'EAUTH', responseCode: 535 })] });
  await h.tick();
  assert.equal(h.alerts[0].body.split('\n')[0], '• The daily agenda email could not be sent '
    + '(code 535). It will be retried on the next full sync.');
});

test('envio pedido à mão que falha não promete nova tentativa', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = morning(t, { forced: true, script: [smtpError({ code: 'ETIMEDOUT' })] });
  await h.tick();
  assert.equal(h.alerts[0].body.split('\n')[0],
    '• Falha no envio do e-mail da agenda do dia (código ETIMEDOUT).');
});
