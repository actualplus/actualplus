'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const {
  journalUnit, readJournal, parseLogsQuery, escapeLiteral, buildArgs, projectEntry,
} = require('../daemon/journal.js');

const CURSOR = 's=89c613c986394e129a461adc4bcadc90;i=aa880;b=f67f168b2782447d88d297e6d2b33a0e;'
  + 'm=4637a01e82d;t=65c8fb0d0fbf3;x=d2dfac1ab941d2fc';
const CURSOR2 = CURSOR.replace('i=aa880', 'i=aa881');

const entry = (/** @type {any} */ o = {}) => JSON.stringify({
  __CURSOR: CURSOR, __REALTIME_TIMESTAMP: '1790000000000000', MESSAGE: 'olá', PRIORITY: '6',
  _PID: '4242', SYSLOG_IDENTIFIER: 'node', _SECRETO_INTERNO: 'não sai', _HOSTNAME: 'h', ...o,
});
const execOf = (/** @type {string} */ stdout, /** @type {string[][]} */ seen = []) =>
  async (/** @type {string[]} */ args) => { seen.push(args); return stdout; };
const P = { unit: 'x.service', limit: 200, level: 'info' };
const url = (/** @type {string} */ qs) => new URL(`http://h/api/logs${qs}`);

test('projectEntry: só os campos da allowlist, nada do objeto cru', () => {
  const e = projectEntry(JSON.parse(entry()), []);
  assert.deepEqual(Object.keys(e).sort(),
    ['at', 'cursor', 'day', 'level', 'message', 'source', 'time']);
  assert.equal(e.at, new Date(1790000000000).toISOString());
  assert.match(e.day, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(e.time, /^\d{2}:\d{2}:\d{2}$/);
  assert.equal(e.source, 'actualplus');
  assert.equal(e.cursor, CURSOR);
});

test('projectEntry: MESSAGE em bytes, null, systemd por PID 1 e por identificador', () => {
  assert.equal(projectEntry({ MESSAGE: [111, 108, 195, 161] }, []).message, 'olá');
  assert.equal(projectEntry({ MESSAGE: null }, []).message, '');
  assert.equal(projectEntry({ _PID: '1' }, []).source, 'systemd');
  assert.equal(projectEntry({ SYSLOG_IDENTIFIER: 'systemd', _PID: '9' }, []).source, 'systemd');
});

test('projectEntry: faixas de PRIORITY', () => {
  const nivel = (/** @type {any} */ p) => projectEntry({ PRIORITY: p }, []).level;
  assert.deepEqual(['0', '1', '2', '3'].map(nivel), ['erro', 'erro', 'erro', 'erro']);
  assert.equal(nivel('4'), 'aviso');
  assert.deepEqual(['5', '6'].map(nivel), ['info', 'info']);
  assert.equal(nivel('7'), 'dados');
  assert.equal(projectEntry({}, []).level, 'info');
});

test('projectEntry: segredo com 8+ caracteres é redigido, menor não', () => {
  const m = projectEntry({ MESSAGE: 'token=abcdefgh e abc; abcdefgh' }, ['abcdefgh', 'abc']).message;
  assert.equal(m, 'token=••• e abc; •••');
});

test('buildArgs: padrão, before, after', () => {
  const base = ['-u', 'x.service', '-o', 'json', '-q', '--no-pager',
    '--output-fields=MESSAGE,PRIORITY,_PID,SYSLOG_IDENTIFIER'];
  assert.deepEqual(buildArgs(P), [...base, '-r', '-n', '201', '-p', 'info']);
  assert.deepEqual(buildArgs({ ...P, before: CURSOR }),
    [...base, '-r', '-n', '202', `--cursor=${CURSOR}`, '-p', 'info']);
  assert.deepEqual(buildArgs({ ...P, after: CURSOR }),
    [...base, `--after-cursor=${CURSOR}`, '-n', '201', '-p', 'info']);
});

test('buildArgs: nível', () => {
  assert.ok(buildArgs({ ...P, level: 'avisos' }).join(' ').includes('-p warning'));
  assert.ok(buildArgs({ ...P, level: 'info' }).join(' ').includes('-p info'));
  assert.ok(!buildArgs({ ...P, level: 'tudo' }).includes('-p'));
});

test('buildArgs: busca vira literal escapado, sem caso', () => {
  const args = buildArgs({ ...P, query: 'a.b*(c)[d]|e\\f$^+?{1}' });
  assert.ok(args.includes('--grep=a\\.b\\*\\(c\\)\\[d\\]\\|e\\\\f\\$\\^\\+\\?\\{1\\}'));
  assert.ok(args.includes('--case-sensitive=false'));
  assert.equal(escapeLiteral('sync ação'), 'sync ação');
});

test('readJournal: before descarta o próprio cursor e informa hasMore', async () => {
  const linhas = [CURSOR, CURSOR2, CURSOR2, CURSOR2].map(c => entry({ __CURSOR: c })).join('\n');
  const r = await readJournal({ ...P, limit: 2, before: CURSOR }, { exec: execOf(linhas + '\n') });
  assert.ok(r.available);
  assert.equal(r.entries.length, 2);
  assert.equal(r.hasMore, true);
  const curto = await readJournal({ ...P, limit: 5, before: CURSOR },
    { exec: execOf([CURSOR, CURSOR2].map(c => entry({ __CURSOR: c })).join('\n')) });
  assert.equal(curto.available && curto.entries.length, 1);
  assert.equal(curto.available && curto.hasMore, false);
});

test('readJournal: after devolve do mais novo para o mais antigo', async () => {
  const cron = [
    entry({ __CURSOR: CURSOR, MESSAGE: 'velha' }), '', entry({ __CURSOR: CURSOR2, MESSAGE: 'nova' }),
  ].join('\n');
  const r = await readJournal({ ...P, after: CURSOR }, { exec: execOf(cron) });
  assert.ok(r.available);
  assert.deepEqual(r.entries.map(e => e.message), ['nova', 'velha']);
  assert.equal(r.hasMore, false);
});

test('readJournal: after que estoura o limit avisa o buraco em vez de escondê-lo', async () => {
  const cron = [
    entry({ __CURSOR: CURSOR, MESSAGE: 'velha' }), entry({ __CURSOR: CURSOR2, MESSAGE: 'nova' }),
  ].join('\n');
  const r = await readJournal({ ...P, limit: 1, after: CURSOR }, { exec: execOf(cron) });
  assert.ok(r.available);
  assert.deepEqual(r.entries.map(e => e.message), ['nova']);
  assert.equal(r.hasMore, true);
});

test('readJournal: redige segredos passados por fora', async () => {
  const r = await readJournal(P, {
    exec: execOf(entry({ MESSAGE: 'senha hunter2hunter2' })), secrets: ['hunter2hunter2'],
  });
  assert.ok(r.available);
  assert.equal(r.entries[0].message, 'senha •••');
});

test('readJournal: sem unit, ENOENT, timeout e saída != 0', async () => {
  const semUnit = await readJournal({ ...P, unit: null });
  assert.deepEqual(semUnit, { available: false, reason: 'O daemon não roda sob o systemd.' });
  const enoent = await readJournal(P, {
    exec: async () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); },
  });
  assert.deepEqual(enoent, { available: false, reason: 'journalctl não encontrado neste servidor.' });
  await assert.rejects(readJournal(P, {
    exec: async () => { throw Object.assign(new Error('t'), { killed: true, signal: 'SIGTERM' }); },
  }), /tempo limite.*x\.service/);
  await assert.rejects(readJournal(P, {
    exec: async () => { throw Object.assign(new Error('f'), { code: 1, stderr: 'sem permissão\n' }); },
  }), /código 1.*sem permissão/);
});

test('journalUnit: extrai o .service do cgroup; sem ele, null', () => {
  assert.equal(journalUnit(() => '0::/system.slice/actualplus.service\n'), 'actualplus.service');
  assert.equal(journalUnit(() => '0::/system.slice/actualplus.service/sub\n'), 'actualplus.service');
  assert.equal(journalUnit(() => '0::/user.slice/session-3.scope\n'), null);
  assert.equal(journalUnit(() => { throw new Error('sem /proc'); }), null);
});

test('parseLogsQuery: defaults e valores válidos', () => {
  assert.deepEqual(parseLogsQuery(url('')), { ok: true, value: { limit: 200, level: 'info' } });
  const r = parseLogsQuery(url(`?limit=500&level=avisos&before=${encodeURIComponent(CURSOR)}&q=%20erro%20`));
  assert.deepEqual(r, { ok: true, value: { limit: 500, level: 'avisos', before: CURSOR, q: 'erro' } });
  const a = parseLogsQuery(url(`?limit=1&level=tudo&after=${encodeURIComponent(CURSOR)}&q=`));
  assert.deepEqual(a, { ok: true, value: { limit: 1, level: 'tudo', after: CURSOR } });
});

test('parseLogsQuery: recusa o que foge do contrato', () => {
  const ruins = ['?limit=0', '?limit=501', '?limit=abc', '?limit=1.5', '?limit=-1',
    '?level=debug', '?before=xyz', '?after=--grep%3Dx', `?before=${encodeURIComponent(CURSOR + ' -f')}`,
    `?before=${encodeURIComponent(CURSOR)}&after=${encodeURIComponent(CURSOR2)}`,
    `?q=${'a'.repeat(101)}`];
  for (const qs of ruins) assert.equal(parseLogsQuery(url(qs)).ok, false, qs);
  assert.equal(parseLogsQuery(url(`?q=${'a'.repeat(100)}`)).ok, true);
});

test('readJournal: busca sem resultado é lista vazia; padrão recusado continua erro', async () => {
  const falha = (/** @type {string} */ stderr) => async () => {
    throw Object.assign(new Error('Command failed'), { code: 1, stderr });
  };
  const vazio = await readJournal({ ...P, query: 'nada' }, { exec: falha('') });
  assert.deepEqual(vazio, { available: true, entries: [], hasMore: false });
  await assert.rejects(readJournal({ ...P, query: 'x' }, { exec: falha('Bad pattern') }), /Bad pattern/);
  await assert.rejects(readJournal(P, { exec: falha('') }), /código 1/);
});
