'use strict';
const { writeParameters } = require('./_setup');

/**
 * Janelas de sync — `daemon.syncWindows` e `daemon.lightSyncWindows`.
 *
 * A migração para o parameters.json partiu isto em duas camadas, e as duas
 * precisam de teste porque erram de formas diferentes:
 *
 *   • No JSON a lista já vem EXPANDIDA (`[8,9,…,18]`). Não há parser no caminho
 *     quente; o que sobra é normalização — ordenar, deduplicar, descartar hora
 *     fora do relógio — e distinguir "lista vazia" (desligado) de "chave
 *     ausente" (default).
 *   • O formato compacto (`"8-18"`, `"off"`) continua existindo em dois lugares:
 *     no `.env` que a ponte de migração lê, e como entrada da página de
 *     configuração. Quem o entende é `scripts/migrate-env-to-parameters.js`.
 *
 * O intervalo foi acrescentado junto com o bank sync leve: a faixa são 11 horas
 * seguidas, e escrever a lista inteira à mão convida a erro de digitação que
 * passaria despercebido — hora faltando não quebra nada, só deixa de sincronizar.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');

const schema = require('../config/config-schema.js');
const config = require('../config/config.js');
const { planNextWake } = require('../daemon/scheduler.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { parseSyncWindows } = require('../scripts/migrate-env-to-parameters.js');

/**
 * Reescreve o parameters.json com o namespace `daemon` pedido e devolve as duas
 * listas já projetadas. `undefined` omite a chave — que é o caso "ausente".
 * @param {{syncWindows?: number[], lightSyncWindows?: number[]}} daemon
 */
function carregar(daemon) {
  /** @type {Record<string, any>} */
  const ns = {};
  if (daemon.syncWindows !== undefined) ns.syncWindows = daemon.syncWindows;
  if (daemon.lightSyncWindows !== undefined) ns.lightSyncWindows = daemon.lightSyncWindows;
  writeParameters({ daemon: ns });
  return { janelas: config.daemon.syncWindows, leves: config.daemon.lightSyncWindows };
}

// ─── Projeção do JSON ────────────────────────────────────────────────────────

test('chave ausente cai no default da var, e os defaults diferem entre as duas', () => {
  const { janelas, leves } = carregar({});
  assert.deepEqual(janelas, [7, 13, 19, 22]);
  assert.deepEqual(leves, [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
});

test('lista fora de ordem ou com repetição sai ordenada e única', () => {
  assert.deepEqual(carregar({ lightSyncWindows: [14, 8, 9, 8, 10] }).leves, [8, 9, 10, 14]);
});

test('lista vazia desliga — e é distinta de chave ausente', () => {
  assert.deepEqual(carregar({ lightSyncWindows: [] }).leves, []);
  assert.deepEqual(carregar({}).leves, [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
});

test('hora fora de 0–23 ou não inteira é descartada, sem derrubar o resto', () => {
  assert.deepEqual(carregar({ lightSyncWindows: [24, 20, -1, 7.5] }).leves, [20]);
  // Tipo errado no lugar da lista inteira cai no default, não em lista vazia:
  // vazio significaria "desligado", e um arquivo torto não pode desligar um
  // recurso em silêncio.
  assert.deepEqual(carregar({ syncWindows: /** @type {any} */ ('7,13') }).janelas, [7, 13, 19, 22]);
});

test('sincronização completa vazia ou só com horas inválidas usa o padrão', () => {
  for (const syncWindows of [[], [24, -1, 7.5]]) {
    const { janelas, leves } = carregar({ syncWindows, lightSyncWindows: [] });
    assert.deepEqual(janelas, [7, 13, 19, 22], JSON.stringify(syncWindows));
    const agora = new Date('2026-09-30T10:00:00');
    const plano = planNextWake(agora, { windows: janelas, lightWindows: leves });
    assert.ok(Number.isFinite(plano.at.getTime()), 'o próximo wake precisa ser uma data');
  }
});

test('arquivo com a lista completa vazia não bloqueia a configuração', () => {
  carregar({ syncWindows: [] });
  assert.deepEqual(config.configErrors.filter(e => e.path === 'daemon.syncWindows'), []);
});

test('salvar lista vazia na completa é recusado nos dois idiomas; na leve passa', () => {
  for (const [locale, texto] of /** @type {const} */ ([
    ['pt-BR', /pelo menos um horário/], ['en', /at least one time/]])) {
    const context = createLocaleContext(locale);
    const erros = schema.validateParameters(
      { daemon: { syncWindows: [], lightSyncWindows: [] } }, context)
      .filter(e => e.path.startsWith('daemon.'));
    assert.deepEqual(erros.map(e => e.path), ['daemon.syncWindows']);
    assert.match(erros[0].message, texto);
  }
});

// ─── Formato compacto (ponte de migração e entrada do formulário) ────────────

test('intervalo com hífen expande, e CSV continua valendo', () => {
  assert.deepEqual(parseSyncWindows('9-11', []), [9, 10, 11]);
  assert.deepEqual(parseSyncWindows('8,12,16', []), [8, 12, 16]);
  // Mistura, com sobreposição: a união é deduplicada e ordenada.
  assert.deepEqual(parseSyncWindows('8-10,9,14', []), [8, 9, 10, 14]);
  assert.deepEqual(parseSyncWindows('8-18', []), [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
});

test('"off" desliga — e string vazia NÃO serve para isso', () => {
  assert.deepEqual(parseSyncWindows('off', [1]), []);
  assert.deepEqual(parseSyncWindows('OFF', [1]), []);
  // Vazio cai no default. Se alguém confiar em vazio para desligar, o recurso
  // continua ligado — e é por isso que o valor de desligar é uma palavra.
  assert.deepEqual(parseSyncWindows('', [8, 9]), [8, 9]);
});

test('faixa invertida ou fora de 0–23 é ignorada, sem derrubar o resto', () => {
  assert.deepEqual(parseSyncWindows('18-8,20', []), [20]);
  assert.deepEqual(parseSyncWindows('8-99,10', []), [10]);
  assert.deepEqual(parseSyncWindows('abc,11', []), [11]);
});

test('lista inteira inválida cai no default, não em lista vazia', () => {
  assert.deepEqual(parseSyncWindows('xyz', [7, 13, 19, 22]), [7, 13, 19, 22]);
});

test('o validador do formulário aceita o mesmo formato compacto que o parser', () => {
  // O formulário aceita a forma compacta; quem a expande é `parseSyncWindows`.
  // Um validador mais estrito que o parser faria a página recusar um valor que
  // o daemon aceita, e o usuário não teria como saber quem está certo.
  const vars  = schema.allVars();
  const leve  = vars.find(v => v.path === 'daemon.lightSyncWindows');
  const cheia = vars.find(v => v.path === 'daemon.syncWindows');
  assert.ok(leve && cheia, 'as duas precisam estar no schema');

  for (const bom of ['8-18', '8,12,16', '8-10,14', '0-23']) {
    assert.equal(leve.validate(bom), null, `"${bom}" deveria passar`);
    assert.equal(cheia.validate(bom), null, `"${bom}" deveria passar (janela cheia)`);
    assert.deepEqual(
      schema.validateValue({ ...leve, type: 'hours' }, parseSyncWindows(bom, [])), null,
      `a lista expandida de "${bom}" deveria passar na validação do arquivo`);
  }
  // Só a leve se desliga: a lista vazia passa nela e é recusada na completa.
  assert.equal(schema.validateValue(leve, []), null);
  assert.notEqual(schema.validateValue(cheia, []), null);
  assert.notEqual(leve.validate('8-99'), null);
  assert.notEqual(leve.validate('18-8'), null);
  assert.notEqual(leve.validate('abc'), null);
});
