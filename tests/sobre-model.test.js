'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../web/sobre-model.js');

const NOW = new Date('2026-08-12T16:00:00-03:00');
const ago = ms => new Date(NOW.getTime() - ms).toISOString();
const H = 3600000;
const D = 86400000;

const OK_DIAG = {
  abServerUrl: 'https://actual.example.com',
  actualProbe: { ok: true, ms: 912, at: ago(10 * 60000) },
  lastPluggyImport: ago(2 * H),
  lastOpenFinanceExtract: '2026-08',
  llmFailureCount: 0,
  ...Object.fromEntries(M.EMAILS.map(e => [e.field, ago(H)])),
};

test('level: verde abaixo de okMs, âmbar até ambMs, vermelho dali; sem carimbo não julga', () => {
  assert.equal(M.level(ago(12 * H - 1), 12 * H, 36 * H, NOW), 'ok');
  assert.equal(M.level(ago(12 * H), 12 * H, 36 * H, NOW), 'warn');
  assert.equal(M.level(ago(36 * H - 1), 12 * H, 36 * H, NOW), 'warn');
  assert.equal(M.level(ago(36 * H), 12 * H, 36 * H, NOW), 'bad');
  assert.equal(M.level(null, 12 * H, 36 * H, NOW), 'wait');
});

test('fmtRel: minutos, hoje, ontem e dias com a data exata', () => {
  assert.deepEqual(M.fmtRel(null, NOW), { text: '—', dim: '' });
  assert.equal(M.fmtRel(ago(20 * 1000), NOW).text, 'agora mesmo');
  assert.deepEqual(M.fmtRel(ago(5 * 60000), NOW), { text: 'há 5 min', dim: '', title: '15:55' });
  assert.equal(M.fmtRel('2026-08-12T07:04:00-03:00', NOW).text, 'hoje 07:04');
  assert.equal(M.fmtRel('2026-08-11T22:02:00-03:00', NOW).text, 'ontem 22:02');
  const velho = M.fmtRel('2026-07-31T10:00:00-03:00', NOW);
  assert.equal(velho.text, 'há 12 dias');
  assert.equal(velho.dim, '');
  assert.match(velho.title, /^31\/07/);
});

test('fmtUptime', () => {
  assert.equal(M.fmtUptime(null), '—');
  assert.equal(M.fmtUptime(59), '0min');
  assert.equal(M.fmtUptime(3600), '1h 0min');
  assert.equal(M.fmtUptime(90000), '1d 1h');
});

test('fmtOpenFinance: mês do extrato vira semáforo; entrada ruim não inventa data', () => {
  assert.equal(M.fmtOpenFinance('2026-08', NOW).level, 'ok');
  assert.equal(M.fmtOpenFinance('2026-07', NOW).level, 'warn');
  assert.deepEqual(M.fmtOpenFinance('2026-05', NOW), { text: '3 meses atrás', dim: '', title: 'maio de 2026', level: 'bad' });
  assert.equal(M.fmtOpenFinance(null, NOW), null);
  assert.equal(M.fmtOpenFinance('lixo', NOW), null);
});

test('llmStatus: falha com retry agendado é backoff; sem retry é degradado', () => {
  assert.deepEqual(M.llmStatus({}), { text: 'ok', dim: '', level: 'ok' });
  assert.deepEqual(M.llmStatus({ llmFailureCount: 1 }), { text: 'degradado', dim: '(1 falha)', level: 'warn' });
  assert.equal(M.llmStatus({ llmFailureCount: 3, llmNextRetry: 'x' }).level, 'bad');
});

test('systemState: tudo em dia não pede atenção', () => {
  const st = M.systemState(OK_DIAG, NOW);
  assert.equal(st.level, 'ok');
  assert.deepEqual(st.attention, []);
  assert.deepEqual(st.services.map(s => s.label), ['Actual', 'Pluggy', 'E-mails', 'IA', 'Open Finance']);
  assert.equal(st.services.find(s => s.id === 'emails').text, '7 de 7 em dia');
});

test('systemState: nomeia o e-mail atrasado e pega o pior semáforo', () => {
  const st = M.systemState({ ...OK_DIAG, lastWeeklyEmail: ago(12 * D), lastPluggyImport: ago(40 * H) }, NOW);
  assert.equal(st.level, 'bad', 'Pluggy vermelho vence o âmbar do e-mail');
  assert.deepEqual(st.attention.map(s => s.id), ['pluggy', 'emails']);
  const emails = st.services.find(s => s.id === 'emails');
  assert.equal(emails.state, 'warn');
  assert.match(emails.text, /^Resumo semanal há 12 dias$/);
});

test('systemState: Actual sem URL é vermelho; sem carimbos não acusa', () => {
  const st = M.systemState({}, NOW);
  assert.equal(st.services.find(s => s.id === 'actual').state, 'bad');
  for (const id of ['pluggy', 'emails', 'openfinance']) {
    assert.equal(st.services.find(s => s.id === id).state, 'wait', id);
  }
  assert.deepEqual(st.attention.map(s => s.id), ['actual']);
});

test('systemState: falha do Pluggy posterior ao último sucesso pede atenção', () => {
  const falhou = M.systemState({
    ...OK_DIAG, pluggyLastError: 'timeout', pluggyLastErrorAt: ago(H),
  }, NOW);
  const chip = falhou.services.find(s => s.id === 'pluggy');
  assert.equal(chip.state, 'bad', 'sincronização falhou depois do último sucesso');
  assert.match(chip.text, /importação falhou/);
  assert.deepEqual(falhou.attention.map(s => s.id), ['pluggy']);
  assert.equal(falhou.level, 'bad');

  // Um erro mais antigo que o último sucesso já foi resolvido pela sincronização
  // seguinte: a faixa não pode continuar acusando.
  const resolvido = M.systemState({
    ...OK_DIAG, pluggyLastError: 'timeout', pluggyLastErrorAt: ago(3 * H),
  }, NOW);
  assert.deepEqual(resolvido.attention, []);
  assert.equal(resolvido.services.find(s => s.id === 'pluggy').state, 'ok');
});

test('systemState: verificação ainda sem resultado é pendente, não "em dia"', () => {
  const semProbe = M.systemState({ ...OK_DIAG, actualProbe: null }, NOW);
  assert.equal(semProbe.services.find(s => s.id === 'actual').state, 'wait');
  assert.deepEqual(semProbe.attention, [], 'aguardar não é acusação');
  assert.equal(semProbe.level, 'wait');
  assert.equal(semProbe.pending, true, 'a faixa não pode dizer que está tudo em dia');

  const completo = M.systemState(OK_DIAG, NOW);
  assert.equal(completo.pending, false);
  assert.equal(completo.level, 'ok');
});

test('systemState: cada chip aponta para uma linha que a página tem', () => {
  const fs = require('node:fs');
  const html = fs.readFileSync(require('node:path').join(__dirname, '..', 'web', 'partials', 'sobre.html'), 'utf8');
  for (const s of M.systemState(OK_DIAG, NOW).services) {
    assert.match(html, new RegExp(`id="${s.target}"`), `${s.id} → #${s.target} não existe`);
  }
});

test('windowPlan: a próxima janela é a do próximo despertar', () => {
  const plan = M.windowPlan([22, 7, 13, 19], '2026-08-12T19:00:00-03:00', NOW);
  assert.deepEqual(plan.map(w => [w.hour, w.state]), [[7, 'done'], [13, 'done'], [19, 'next'], [22, 'fut']]);
  assert.equal(plan[2].inText, 'em 3h 0min');
  assert.deepEqual(plan.map(w => w.short), ['Agenda do dia', 'Alertas', 'Alertas', 'Resumo diário']);
  assert.equal(plan[0].inText, '');
});

test('windowPlan: despertar fora das janelas (tick leve) cai na hora de agora', () => {
  const plan = M.windowPlan([7, 13, 19, 22], '2026-08-12T17:00:00-03:00', NOW);
  assert.deepEqual(plan.map(w => w.state), ['done', 'done', 'fut', 'fut']);
  assert.ok(plan.every(w => w.inText === ''));
  assert.deepEqual(M.windowPlan([], null, NOW), []);
  assert.deepEqual(M.windowPlan(undefined, null, NOW), []);
});

test('windowPlan: depois da última janela, o despertar de amanhã não reabre hoje', () => {
  // 23h10 em São Paulo: o próximo despertar é 7h de AMANHÃ. Comparar só a hora
  // transformava a primeira janela de hoje em "próxima" e as demais em futuras.
  const tarde = new Date('2026-08-12T23:10:00-03:00');
  const plan = M.windowPlan([7, 13, 19, 22], '2026-08-13T07:00:00-03:00', tarde);
  assert.deepEqual(plan.map(w => [w.hour, w.state]),
    [[7, 'done'], [13, 'done'], [19, 'done'], [22, 'done']]);
  assert.ok(plan.every(w => w.inText === ''),
    'a próxima janela de amanhã não entra no texto de "quando" das janelas de hoje');
});

test('linhas dos Detalhes técnicos', () => {
  assert.equal(M.budgetLine({ budgetName: 'Casa', budgetMode: 'envelope' }), 'Casa · Envelope');
  assert.equal(M.budgetLine({}), '—');
  assert.equal(M.appVersionLine({ version: '1.0.0', build: '1.0.0-abcdef1234' }), 'v1.0.0 · build abcdef1234');
  assert.equal(M.appVersionLine({ version: '2026.12.23', build: '2026.12.23-abcdef1234' }), 'v2026.12.23 · build abcdef1234');
  assert.equal(M.appVersionLine({ version: '1.0.0' }), 'v1.0.0');
  assert.deepEqual(M.sdkLine({}), { text: '—', level: 'wait' });
  assert.deepEqual(M.sdkLine({ abApiVersion: '26.9.0', abServerVersion: '26.9.1', sdkCompat: false }),
    { text: '26.9.0 × 26.9.1 · incompatíveis', level: 'bad' });
  assert.equal(M.sdkLine({ abApiVersion: '26.9.0', abServerVersion: '26.9.0', sdkCompat: true }).level, 'ok');
});

// ─── Qual servidor respondeu, e com que tempo ────────────────────────────────

test('fmtLatency: ms abaixo de 1 s, segundos com vírgula acima; sem medida é travessão', () => {
  assert.equal(M.fmtLatency(null), '—');
  assert.equal(M.fmtLatency(undefined), '—');
  assert.equal(M.fmtLatency(4.4), '4 ms');
  assert.equal(M.fmtLatency(280.6), '281 ms');
  assert.equal(M.fmtLatency(999.4), '999 ms');
  assert.equal(M.fmtLatency(999.6), '1,0 s');
  assert.equal(M.fmtLatency(1234), '1,2 s');
});

test('medianMs: mediana das medidas; lista vazia é null', () => {
  assert.equal(M.medianMs([]), null);
  assert.equal(M.medianMs([300]), 300);
  assert.equal(M.medianMs([900, 250, 260]), 260, 'uma medida lenta não puxa o número');
  assert.equal(M.medianMs([100, 200, 300, 400]), 250);
});

test('hostLine: nome da máquina que respondeu; ausente é travessão', () => {
  assert.equal(M.hostLine({ host: 'cloud' }), 'cloud');
  assert.equal(M.hostLine({}), '—');
});

test('actualStatus: sem URL, antes do 1º ciclo, respondeu, não respondeu', () => {
  assert.deepEqual(M.actualStatus({}), { text: 'não configurado', dim: '', level: 'bad' });
  // Antes do primeiro ciclo não há medida: nada de supor "conectado".
  assert.deepEqual(M.actualStatus({ abServerUrl: 'https://actual.example.com/' }),
    { text: 'aguardando o primeiro ciclo', dim: '', level: 'wait' });
  const at = ago(10 * 60000);
  assert.deepEqual(M.actualStatus({ abServerUrl: 'https://actual.example.com', actualProbe: { ok: true, ms: 912, at } }),
    { text: '912 ms', dim: 'às 15:50', level: 'ok' });
  assert.deepEqual(M.actualStatus({ abServerUrl: 'https://actual.example.com', actualProbe: { ok: false, ms: 4000, at } }),
    { text: 'sem resposta', dim: 'às 15:50', level: 'bad' });
});

test('actualHostLine: endereço do servidor do Actual sem protocolo nem barra final', () => {
  assert.equal(M.actualHostLine({ abServerUrl: 'https://actual.example.com/' }), 'actual.example.com');
  assert.equal(M.actualHostLine({}), 'não configurado');
});

test('systemState: o chip do Actual segue a mesma regra da linha', () => {
  const at = ago(10 * 60000);
  const ok = M.systemState({ ...OK_DIAG, actualProbe: { ok: true, ms: 912, at } }, NOW);
  assert.deepEqual(ok.services.find(s => s.id === 'actual'), {
    id: 'actual', label: 'Actual', target: 'sb-server', state: 'ok', text: 'conectado · 912 ms',
  });
  const fora = M.systemState({ ...OK_DIAG, actualProbe: { ok: false, ms: 4000, at } }, NOW);
  const chip = fora.services.find(s => s.id === 'actual');
  assert.equal(chip.state, 'bad');
  assert.equal(chip.text, 'sem resposta no último ciclo');
  assert.deepEqual(fora.attention.map(s => s.id), ['actual']);
});

// ─── Versão nova publicada ───────────────────────────────────────────────────

const RELEASE = 'https://github.com/actualplus/actualplus/releases/tag/v2026.12.24';
const UPDATE = {
  enabled: true, current: '2026.12.23', latest: '2026.12.24', url: RELEASE,
  checkedAt: '2026-08-12T07:04:00-03:00', available: true,
};

test('updateView: versão nova traz o número e o link das notas', () => {
  assert.deepEqual(M.updateView(UPDATE, NOW),
    { text: 'Versão nova: v2026.12.24', detail: '', notesUrl: RELEASE, howTo: true });
});

test('updateView: atualizado diz quando foi a última consulta', () => {
  const view = M.updateView({ ...UPDATE, latest: '2026.12.23', available: false }, NOW);
  assert.deepEqual(view,
    { text: 'Atualizado', detail: 'consultado hoje 07:04', notesUrl: null, howTo: false });
});

test('updateView: consulta desligada não afirma que está atualizado', () => {
  const off = { ...UPDATE, enabled: false, latest: null, url: null, checkedAt: null, available: null };
  assert.deepEqual(M.updateView(off, NOW),
    { text: 'Consulta de versão nova desligada', detail: '', notesUrl: null, howTo: false });
});

test('updateView: sem resposta ainda é ausência, não "atualizado"', () => {
  const pending = { ...UPDATE, latest: null, url: null, checkedAt: null, available: null };
  assert.deepEqual(M.updateView(pending, NOW),
    { text: 'Consulta de versão ainda sem resposta', detail: '', notesUrl: null, howTo: false });
});

test('updateView: versão instalada fora do formato mostra a publicada sem comparar', () => {
  const view = M.updateView({ ...UPDATE, current: '1.0.0', available: null }, NOW);
  assert.deepEqual(view, {
    text: 'Versão publicada: v2026.12.24',
    detail: 'sem comparação com a instalada', notesUrl: RELEASE, howTo: false,
  });
});

test('updateView: servidor sem o dado não gera estado nenhum', () => {
  assert.equal(M.updateView(undefined, NOW), null);
});
