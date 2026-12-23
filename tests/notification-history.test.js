'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const {
  createNotificationHistory, sanitizeText, safeHref,
} = require('../lib/notification-history.js');
const { openDatabase } = require('../lib/db.js');

/** @param {object} [opts] */
function fixture(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sino-historico-'));
  const filePath = path.join(dir, 'notificacoes.json');
  const dbPath = path.join(dir, 'historico.sqlite');
  const db = openDatabase(dbPath);
  let agora = new Date('2026-11-22T12:00:00.000Z');
  const history = createNotificationHistory({
    db,
    filePath,
    now: () => agora,
    onWarning: () => {},
    ...opts,
  });
  return {
    dir, filePath, dbPath, db, history,
    avanca: (/** @type {number} */ ms) => { agora = new Date(agora.getTime() + ms); },
    agora: () => agora,
  };
}

const alerta = (/** @type {string} */ id, /** @type {string} */ text, extra = {}) => ({
  key: 'alert:row:' + id, kind: 'alert', tone: 'bad', title: text, href: '/contas', ...extra,
});

test('registra, persiste entre instâncias e sobrevive ao reinício', () => {
  const { filePath, db, history } = fixture();
  assert.equal(history.record({
    key: 'report:daily:2026-11-22', kind: 'report', tone: 'ok',
    title: 'Resumo diário', href: '/', channel: 'email',
  }), true);

  const outra = createNotificationHistory({ db, filePath, onWarning: () => {} });
  const lista = outra.list({ limit: 10 });
  assert.equal(lista.items.length, 1);
  assert.equal(lista.items[0].key, 'report:daily:2026-11-22');
  assert.deepEqual(lista.items[0].channels, ['email']);
  assert.equal(lista.unread, 1);
  assert.equal(lista.total, 1);
  assert.equal(fs.statSync(path.join(path.dirname(filePath), 'historico.sqlite')).mode & 0o777, 0o600);
});

test('retentativa da mesma entrega não duplica: atualiza o mesmo evento', () => {
  const { history, avanca } = fixture();
  const evento = {
    key: 'report:daily:2026-11-22', kind: 'report', tone: 'ok',
    title: 'Resumo diário', href: '/', channel: 'email',
  };
  assert.equal(history.record(evento), true);
  avanca(60_000);
  assert.equal(history.record(evento), true);
  const lista = history.list({});
  assert.equal(lista.items.length, 1);
  assert.equal(lista.items[0].lastSeenAt, '2026-11-22T12:01:00.000Z');
});

test('o mesmo evento em canais diferentes vira uma linha com os canais unidos', () => {
  const { history } = fixture();
  const base = { key: 'alert:type:overdue', kind: 'alert', tone: 'bad', title: 'Conta atrasada', href: '/' };
  history.record({ ...base, channel: 'bell' });
  history.record({ ...base, channel: 'push' });
  const [item] = history.list({}).items;
  assert.deepEqual(item.channels.sort(), ['bell', 'push']);
});

test('ler não resolve; resolver mantém o registro no histórico', () => {
  const { history, avanca } = fixture();
  history.recordActive([alerta('agenda:atrasados', '3 agendamentos atrasados')], { unchecked: false });
  let lista = history.list({});
  assert.equal(lista.items[0].resolvedAt, null);
  assert.equal(lista.unread, 1);

  history.markRead([lista.items[0].id]);
  lista = history.list({});
  assert.ok(lista.items[0].readAt);
  assert.equal(lista.items[0].resolvedAt, null, 'ler não resolve a condição');
  assert.equal(lista.unread, 0);

  avanca(1000);
  history.recordActive([], { unchecked: false });
  lista = history.list({});
  assert.ok(lista.items[0].resolvedAt, 'condição sumiu: registro resolvido');
  assert.equal(lista.items.length, 1, 'resolvido continua no histórico');
  assert.equal(lista.items[0].readAt != null, true, 'a leitura anterior é preservada');
});

test('fonte não conferida não resolve os alertas', () => {
  const { history } = fixture();
  history.recordActive([alerta('agenda:atrasados', '1 agendamento atrasado')], { unchecked: false });
  history.recordActive([], { unchecked: true });
  assert.equal(history.list({}).items[0].resolvedAt, null);
});

test('alerta que reaparece depois de resolvido vira nova ocorrência, sem apagar a antiga', () => {
  const { history, avanca } = fixture();
  history.recordActive([alerta('agenda:atrasados', '1 agendamento atrasado')], { unchecked: false });
  const primeiro = history.list({}).items[0].id;
  avanca(1000);
  history.recordActive([], { unchecked: false });
  avanca(1000);
  history.recordActive([alerta('agenda:atrasados', '2 agendamentos atrasados')], { unchecked: false });
  const items = history.list({}).items;
  assert.equal(items.length, 2);
  assert.notEqual(items[0].id, primeiro);
  assert.equal(items[0].resolvedAt, null);
  assert.ok(items[1].resolvedAt);
});

test('divergência de saldo e saldo negativo são ocorrências independentes', () => {
  const { history, avanca } = fixture();
  history.record({
    key: 'alert:type:negative', kind: 'alert', tone: 'bad',
    title: 'Saldo negativo', detail: 'Conta Corrente A', href: '/contas', channel: 'push',
  });
  history.recordActive([
    alerta('saldo:cef', 'Conta Corrente A · saldo divergente', { tone: 'bad' }),
  ], { unchecked: false });
  let items = history.list({}).items;
  assert.equal(items.length, 2, 'a divergência não sobrescreve o alerta de saldo negativo');
  assert.ok(items.some(item => item.key === 'alert:type:negative' && item.title === 'Saldo negativo'));
  assert.ok(items.some(item => item.key === 'alert:row:saldo:cef'));

  avanca(1000);
  history.recordActive([], { unchecked: false });
  items = history.list({}).items;
  assert.ok(items.find(item => item.key === 'alert:row:saldo:cef').resolvedAt,
    'a divergência sumiu: resolvida');
  assert.equal(items.find(item => item.key === 'alert:type:negative').resolvedAt, null,
    'o saldo negativo segue ativo e não pode ser resolvido pela divergência');
});

test('várias contas do mesmo tipo preservam cada ocorrência e a nova conta nasce não lida', () => {
  const { history, avanca } = fixture();
  history.recordActive([
    alerta('divida:a', 'Dívida A'),
    alerta('divida:b', 'Dívida B'),
  ], { unchecked: false });
  let items = history.list({}).items;
  assert.equal(items.length, 2, 'as duas contas ficam visíveis');
  assert.deepEqual(items.map(item => item.title).sort(), ['Dívida A', 'Dívida B']);

  history.markAllRead();
  avanca(1000);
  history.recordActive([
    alerta('divida:a', 'Dívida A'),
    alerta('divida:b', 'Dívida B'),
    alerta('divida:c', 'Dívida C'),
  ], { unchecked: false });
  items = history.list({}).items;
  assert.equal(items.length, 3);
  const nova = items.find(item => item.key === 'alert:row:divida:c');
  assert.ok(nova, 'a nova conta entra como linha própria');
  assert.equal(nova.readAt, null, 'a nova conta não herda a leitura anterior');
  assert.equal(history.list({}).unread, 1);
});

test('condição de origem conferida resolve o alerta de push; sem conferência não resolve', () => {
  const { history, avanca } = fixture();
  const push = {
    key: 'alert:type:overdraft', kind: 'alert', tone: 'bad',
    title: 'Cheque especial crítico', detail: 'Banco', href: '/contas', channel: 'push',
  };
  history.record(push);
  history.reconcile({ active: [], checked: [] });
  assert.equal(history.list({}).items[0].resolvedAt, null, 'fonte não conferida não resolve');

  avanca(1000);
  assert.equal(history.reconcile({ active: [], checked: ['overdraft'] }).resolved, 1);
  let items = history.list({}).items;
  assert.ok(items[0].resolvedAt, 'condição conferida e ausente: resolvido');

  avanca(1000);
  history.record(push);
  items = history.list({}).items;
  assert.equal(items.length, 2, 'recorrência depois de resolvida é outra ocorrência');
  assert.equal(items[0].resolvedAt, null);
  assert.equal(items[0].readAt, null, 'a recorrência entra não lida');
  assert.ok(items[1].resolvedAt, 'a ocorrência anterior continua resolvida');
});

test('condição ativa mantém o push aberto mesmo sem canal bell', () => {
  const { history } = fixture();
  history.record({
    key: 'alert:type:revolving', kind: 'alert', tone: 'bad',
    title: 'Fatura atrasada não paga', href: '/contas', channel: 'push',
  });
  history.reconcile({
    active: ['alert:type:revolving', 'alert:row:fatura:cartao'],
    checked: ['revolving', 'closed-bill'],
  });
  assert.equal(history.list({}).items[0].resolvedAt, null);
});

test('marcar todas como lidas zera o contador e devolve o total', () => {
  const { history } = fixture();
  history.record({ key: 'a', kind: 'alert', tone: 'warn', title: 'A', channel: 'bell' });
  history.record({ key: 'b', kind: 'push', tone: 'warn', title: 'B', channel: 'push' });
  assert.equal(history.list({}).unread, 2);
  const result = history.markAllRead();
  assert.equal(result.unread, 0);
  assert.equal(history.list({}).unread, 0);
});

test('paginação por cursor devolve páginas estáveis e sem repetir', () => {
  const { history, avanca } = fixture();
  for (let i = 0; i < 5; i++) {
    history.record({ key: 'evt:' + i, kind: 'push', tone: 'warn', title: 'Evento ' + i, channel: 'push' });
    avanca(1000);
  }
  const p1 = history.list({ limit: 2 });
  assert.deepEqual(p1.items.map(i => i.title), ['Evento 4', 'Evento 3']);
  assert.ok(p1.nextCursor);
  const p2 = history.list({ limit: 2, cursor: p1.nextCursor });
  assert.deepEqual(p2.items.map(i => i.title), ['Evento 2', 'Evento 1']);
  const p3 = history.list({ limit: 2, cursor: p2.nextCursor });
  assert.deepEqual(p3.items.map(i => i.title), ['Evento 0']);
  assert.equal(p3.nextCursor, null);
});

test('limite é limitado e o armazenamento é finito por contagem e por idade', () => {
  const { history, avanca } = fixture({ maxEvents: 3, retentionDays: 2 });
  for (let i = 0; i < 6; i++) {
    history.record({ key: 'evt:' + i, kind: 'push', tone: 'warn', title: 'Evento ' + i, channel: 'push' });
    avanca(1000);
  }
  const items = history.list({ limit: 99 }).items;
  assert.equal(items.length, 3);
  assert.deepEqual(items.map(i => i.title), ['Evento 5', 'Evento 4', 'Evento 3']);

  avanca(3 * 24 * 60 * 60 * 1000);
  history.record({ key: 'novo', kind: 'push', tone: 'warn', title: 'Novo', channel: 'push' });
  assert.equal(history.list({}).items.length, 1, 'fora da retenção foi podado');
});

test('JSON legado é importado uma vez e nunca volta por cima do banco', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sino-historico-legado-'));
  const filePath = path.join(dir, 'notificacoes.json');
  const db = openDatabase(path.join(dir, 'historico.sqlite'));
  const primeiro = {
    id: '0123456789abcdef0123', key: 'legado:1', kind: 'push', tone: 'warn',
    title: 'Evento legado', detail: '', href: null, channels: ['push'],
    createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z',
    lastSeenAt: '2026-11-01T10:00:00.000Z', resolvedAt: null, readAt: null,
  };
  fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 1, events: [primeiro] }), { mode: 0o600 });
  const history = createNotificationHistory({ db, filePath, onWarning: () => {} });
  assert.equal(history.list({}).total, 1);
  fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 1, events: [
    { ...primeiro, id: 'fedcba98765432100123', title: 'Não pode voltar' },
  ] }), { mode: 0o600 });
  const items = history.list({}).items;
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'Evento legado');
  assert.equal(history.importarLegado(), false, 'já importado');
});

test('aviso local é texto seguro, nasce lido e deduplica a mesma mensagem', () => {
  const { history, avanca } = fixture();
  const first = history.recordLocal([{ tone: 'error', text: 'Erro ao salvar: R$ 1.234,56 para fulano@exemplo.com' }]);
  assert.equal(first.recorded, 1);
  const [item] = history.list({}).items;
  assert.doesNotMatch(item.title, /1\.234,56|fulano@exemplo\.com/);
  assert.match(item.title, /Erro ao salvar/);
  assert.ok(item.readAt, 'confirmação/erro rotineiro não vira pendência');
  assert.equal(item.channels[0], 'ui');

  avanca(1000);
  history.recordLocal([{ tone: 'error', text: 'Erro ao salvar: R$ 1.234,56 para fulano@exemplo.com' }]);
  assert.equal(history.list({}).items.length, 1, 'a mesma mensagem não replica a cada renderização');
});

test('texto e links perigosos são neutralizados', () => {
  const { history } = fixture();
  history.record({
    key: 'x', kind: 'alert', tone: 'bad', channel: 'bell',
    title: 'token sk-abcdefghijklmnopqrstuvwxyz012345 http://evil.example/x?token=abc',
    detail: '<script>alert(1)</script>\u0000 R$ 9.999,00',
    href: 'javascript:alert(1)',
  });
  const [item] = history.list({}).items;
  assert.doesNotMatch(item.title, /sk-abcdefghijklmnopqrstuvwxyz012345/);
  assert.doesNotMatch(item.title, /evil\.example/);
  assert.doesNotMatch(item.detail, /9\.999,00/);
  assert.equal(item.href, null, 'link fora do produto é descartado');
  assert.ok(item.title.length <= 160);
});

test('links internos válidos sobrevivem à validação', () => {
  for (const href of ['/', '/contas', '/automacao#ir-tab-proposals', '/transacoes?mes=2026-11']) {
    assert.equal(safeHref(href), href);
  }
  for (const href of ['//evil.example', 'https://evil.example', 'javascript:alert(1)', '/a\\b', '/\n/x', null]) {
    assert.equal(safeHref(href), null);
  }
});

test('arquivo corrompido é tratado como vazio e a próxima gravação o substitui', () => {
  const { filePath, history } = fixture();
  fs.writeFileSync(filePath, '{quebrado');
  assert.deepEqual(history.list({}).items, []);
  assert.equal(history.record({ key: 'ok', kind: 'push', tone: 'warn', title: 'Ok', channel: 'push' }), true);
  assert.equal(history.list({}).items.length, 1);
});

test('falha de gravação não lança e não impede a ação original', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sino-historico-'));
  const db = openDatabase(path.join(dir, 'historico.sqlite'));
  db.close();
  let avisos = 0;
  const history = createNotificationHistory({
    db, filePath: path.join(dir, 'notificacoes.json'), onWarning: () => { avisos++; },
  });
  assert.equal(history.record({ key: 'a', kind: 'push', tone: 'warn', title: 'A', channel: 'push' }), false);
  assert.equal(avisos >= 1, true);
});

/** Grava N eventos distintos num processo separado, no MESMO banco. */
function gravaEmOutroProcesso(/** @type {string} */ modulePath, /** @type {string} */ filePath,
  /** @type {string} */ dbPath, /** @type {string} */ prefix, /** @type {number} */ total) {
  const script = `
    const { openDatabase } = require(process.argv[1] + '/lib/db.js');
    const { createNotificationHistory } = require(process.argv[2]);
    const db = openDatabase(process.argv[4]);
    const history = createNotificationHistory({ db, filePath: process.argv[3], onWarning: () => {} });
    for (let i = 0; i < Number(process.argv[6]); i += 1) {
      const ok = history.record({
        key: 'evt:' + process.argv[5] + ':' + i,
        kind: 'push', tone: 'warn',
        title: 'Evento ' + process.argv[5] + ' ' + i,
        channel: 'push',
      });
      if (!ok) process.exit(3);
    }
  `;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', script, path.resolve(__dirname, '..'), modulePath, filePath, dbPath, prefix, String(total)],
      { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.on('error', reject);
    child.on('exit', code => code === 0
      ? resolve(undefined)
      : reject(new Error(`processo ${prefix} saiu com ${code}: ${stderr}`)));
  });
}

test('dois processos gravando no mesmo cache não perdem evento', async () => {
  const { dir, filePath, dbPath, history } = fixture();
  const modulePath = path.resolve(__dirname, '..', 'lib', 'notification-history.js');
  // Um daemon servindo o sino e um `sync.js` filho de trigger manual: cada um
  // grava 100 eventos próprios. Sem o lock, o read-modify-write de um apagava
  // o do outro (63 de 200 no achado da revisão).
  await Promise.all([
    gravaEmOutroProcesso(modulePath, filePath, dbPath, 'daemon', 100),
    gravaEmOutroProcesso(modulePath, filePath, dbPath, 'sync', 100),
  ]);

  const lista = history.list({});
  assert.equal(lista.total, 200, 'os 200 eventos distintos persistem');
  assert.equal(lista.unread, 200);
  const sobrando = fs.readdirSync(dir).filter(name => name.endsWith('.tmp') || name.endsWith('.lock'));
  assert.deepEqual(sobrando, [], 'temporários e travas antigas não ficam para trás');
});

test('sanitizeText remove controle, segredo e valor monetário sem sumir com o contexto', () => {
  const text = sanitizeText('Falha\u0007 ao salvar R$ 12,90; chave sk-abcdefghijklmnopqrstuvwxyz; veja https://x.example/a', 200);
  // eslint-disable-next-line no-control-regex -- o próprio teste procura controles
  assert.doesNotMatch(text, /[\u0000-\u0008]/);
  assert.doesNotMatch(text, /12,90/);
  assert.doesNotMatch(text, /sk-abcdefghijklmnopqrstuvwxyz/);
  assert.match(text, /Falha ao salvar/);
  assert.ok(text.length <= 200);
});

test('título e detalhe têm teto mesmo com entrada gigante', () => {
  const { history } = fixture();
  history.record({
    key: 'longa', kind: 'report', tone: 'ok', title: 'x'.repeat(10_000),
    detail: 'y'.repeat(10_000), channel: 'email',
  });
  const [item] = history.list({}).items;
  assert.ok(item.title.length <= 160);
  assert.ok(item.detail.length <= 300);
});
