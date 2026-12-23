'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// A página Sobre e a documentação afirmavam que a janela das 22h rodava "sem
// Pluggy", por um cooldown de 4h. Era falso desde a introdução de
// `isCriticalWindow`, que casa a PRIMEIRA e a ÚLTIMA janela — e o log de
// um fixture sintético mostrou a última janela sincronizando conexões.

test('o antigo acompanhamento de refresh saiu junto com a coleta forçada', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'orchestration', 'pluggy-refresh.js')), false);
});

test('a página Sobre deriva a descrição do ÍNDICE da janela, não da hora', () => {
  // O ramo antigo era `h >= 20`, escrito à mão: ele erra sozinho se
  // DAEMON_SYNC_WINDOWS mudar, e foi assim que a afirmação falsa sobreviveu.
  const src = read('web/sobre-model.js');
  assert.match(src, /idx === total - 1/,
    'a última janela precisa ser reconhecida por índice, como no código do daemon');
  assert.ok(!/h >= 20/.test(src),
    'descrição por faixa de hora volta a divergir da regra assim que as janelas mudarem');
});

test('nenhum documento afirma que as 22h pulam o Pluggy', () => {
  const infratores = [];
  for (const arquivo of ['README.md', 'docs/referencia.md', 'web/sobre.js', 'web/sobre-model.js', 'daemon/scheduler.js']) {
    const src = read(arquivo);
    // Aceita as menções que EXPLICAM o histórico (contêm "errado"/"afirmou"),
    // recusa as que afirmam o comportamento.
    for (const linha of src.split('\n')) {
      if (!/Pluggy pulado|sem Pluggy/.test(linha)) continue;
      if (/errado|afirmou|anterior|falso/i.test(linha)) continue;
      infratores.push(`${arquivo}: ${linha.trim()}`);
    }
  }
  assert.deepEqual(infratores, [],
    'a janela das 22h é crítica e roda Pluggy — texto dizendo o contrário é falso');
});

test('a tabela pública de janelas documenta a importação às 22h', () => {
  for (const arquivo of ['docs/referencia.md']) {
    const linha = read(arquivo).split('\n').find(l => /\|\s*22h\s*\|/.test(l));
    assert.ok(linha, `${arquivo} sem linha de 22h na tabela de janelas`);
    assert.match(linha, /Importa o extrato|Pluggy/,
      `${arquivo}: a linha das 22h precisa dizer que a importação roda`);
  }
});

test('a página Sobre anuncia o sync leve e deriva os horários do dado', () => {
  // Sem esta nota a página afirma "4 sincronizações por dia" enquanto o daemon
  // faz até 15 — a mesma classe de divergência que fez a página dizer, por
  // muito tempo, que as 22h pulavam o Pluggy.
  const src = read('web/sobre.js');
  assert.match(src, /lightSyncNote\(d\.lightSyncWindows\)/,
    'os horários têm de vir do /api/diagnostics, não de uma lista escrita à mão');
  const { lightSyncNote } = require('../web/sobre-model.js');
  assert.match(lightSyncNote([8, 9, 10]).short, /8h–10h/, 'faixa contígua');
  assert.match(lightSyncNote([9, 14]).long, /9h, 14h/, 'horários esparsos viram lista');
  assert.doesNotMatch(lightSyncNote([9, 14]).long, /de hora em hora/, 'horários esparsos não prometem cadência horária');
  assert.doesNotMatch(lightSyncNote([9]).short, /de hora em hora/, 'uma única janela não é repetição horária');
  assert.equal(lightSyncNote([]), null);
  const model = read('web/sobre-model.js');

  const http = read('daemon/http.js');
  assert.match(http, /lightSyncWindows:\s*config\.daemon\.lightSyncWindows/,
    'o diagnostics precisa publicar as janelas leves para a página não inventá-las');

  // O CÓDIGO da nota não pode trazer hora literal: mudar
  // DAEMON_LIGHT_SYNC_WINDOWS deixaria o texto mentindo, que é exatamente o bug
  // do antigo `h >= 20`. Comentários ficam de fora — eles citam "8h–18h" como
  // exemplo, e proibir isso proibiria explicar o formato.
  const nota = model.slice(model.indexOf('function lightSyncNote'),
    model.indexOf('/** @param {Level[]} levels'))
    .split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  assert.ok(!/\b\d{1,2}h\b/.test(nota),
    'a nota do sync leve não pode carregar hora literal no código');
});
