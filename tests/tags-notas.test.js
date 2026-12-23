'use strict';
// Edição das hashtags dentro da nota (campo `notes` do Actual): adicionar,
// remover e reescrever sem tocar no restante do texto nem no escape `##`.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  extractTagsFromText, tagKey, uniqueTags,
  normalizeTagName, stripTags, addTag, removeTag, withTags,
} = require('../actual/tags.js');
const { renomearNaNota } = require('../actual/tags-notes.js');

test('extractTagsFromText: hashtags nativas, sem escape e sem repetir', () => {
  assert.deepEqual(extractTagsFromText(null), []);
  assert.deepEqual(extractTagsFromText(''), []);
  assert.deepEqual(extractTagsFromText('café #viagem e #trabalho'), ['viagem', 'trabalho']);
  assert.deepEqual(extractTagsFromText('##escape #real'), ['real']);
  assert.deepEqual(extractTagsFromText('#a #a #b'), ['a', 'b']);
  assert.deepEqual(extractTagsFromText('#férias-2026'), ['férias-2026']);
});

test('tagKey: sem os # iniciais e sem caixa', () => {
  assert.equal(tagKey('#Férias'), 'férias');
  assert.equal(tagKey('##x'), 'x');
  assert.equal(tagKey(null), '');
});

test('uniqueTags: deduplica pela chave preservando a caixa da primeira ocorrência', () => {
  assert.deepEqual(uniqueTags('#Viagem #viagem #Outra'), ['Viagem', 'Outra']);
});

test('normalizeTagName: aceita # opcional, recusa espaço, # interno e vazio', () => {
  assert.deepEqual(normalizeTagName('#ferias'), 'ferias');
  assert.deepEqual(normalizeTagName('  Ferias  '), 'Ferias');
  assert.deepEqual(normalizeTagName('férias-2026'), 'férias-2026');
  assert.deepEqual(normalizeTagName('##x'), 'x');
  assert.equal(normalizeTagName(''), null);
  assert.equal(normalizeTagName('   '), null);
  assert.equal(normalizeTagName('#'), null);
  assert.equal(normalizeTagName('a b'), null);
  assert.equal(normalizeTagName('a#b'), null);
  assert.equal(normalizeTagName('a\tb'), null);
  assert.equal(normalizeTagName('x'.repeat(65)), null);
  assert.equal(normalizeTagName(null), null);
});

test('stripTags: tira só as hashtags e normaliza o espaço ao redor delas', () => {
  const cases = [
    [null, ''],
    ['', ''],
    ['café da manhã', 'café da manhã'],
    ['café #ferias', 'café'],
    ['#ferias café', 'café'],
    ['a #x b', 'a b'],
    ['a  #x   b', 'a b'],
    ['#a #b', ''],
    ['a #x #y b', 'a b'],
    ['##escape', '##escape'],
    ['##escape #real', '##escape'],
    ['café #viagem e #trabalho', 'café e'],
    // A vírgula faz parte da tag nativa (`[^#\s]+`), como no parser do Actual.
    ['#a, texto', 'texto'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(stripTags(input), expected, `stripTags(${JSON.stringify(input)})`);
  }
});

test('addTag: idempotente, sem duplicar caixa e sem tocar no restante da nota', () => {
  const cases = [
    ['café', 'viagem', 'café #viagem'],
    ['café', '#viagem', 'café #viagem'],
    ['café', '  Viagem  ', 'café #Viagem'],
    ['café #Viagem', 'viagem', 'café #Viagem'],
    ['café #viagem-2026', 'viagem', 'café #viagem-2026 #viagem'],
    ['café ##escape', 'x', 'café ##escape #x'],
    ['', 'x', '#x'],
    ['texto   ', 'x', 'texto #x'],
    ['texto\n', 'x', 'texto #x'],
    ['férias #a', 'b', 'férias #a #b'],
  ];
  for (const [input, tag, expected] of cases) {
    assert.equal(addTag(input, tag), expected, `addTag(${JSON.stringify(input)}, ${JSON.stringify(tag)})`);
  }
  assert.throws(() => addTag('café', 'a b'), /tag/i);
  assert.throws(() => addTag('café', '#'), /tag/i);
});

test('removeTag: remove só a tag exata, sem prefixo e sem tocar no resto', () => {
  const cases = [
    ['café #ferias', 'ferias', 'café'],
    ['café #ferias-2026 #ferias', 'ferias', 'café #ferias-2026'],
    ['café #Férias', 'férias', 'café'],
    ['#x café', 'x', 'café'],
    ['a #x b #x c', 'x', 'a b c'],
    ['café ##escape #x', 'x', 'café ##escape'],
    ['texto', 'x', 'texto'],
    ['café #ferias', 'outra', 'café #ferias'],
    ['', 'x', ''],
  ];
  for (const [input, tag, expected] of cases) {
    assert.equal(removeTag(input, tag), expected, `removeTag(${JSON.stringify(input)}, ${JSON.stringify(tag)})`);
  }
});

test('removeTag: não confunde a tag com o escape ##', () => {
  assert.equal(removeTag('##x #y', 'x'), '##x #y');
});

test('removeTag: alcança a tag gravada acima do limite de entrada', () => {
  const longTag = 'x'.repeat(65);
  assert.equal(removeTag(`café #${longTag} #viagem`, longTag), 'café #viagem',
    'a remoção não fica presa ao teto de 64 caracteres da tag nova');
  assert.throws(() => addTag('café', longTag), /tag inválida/,
    'adicionar uma tag longa continua recusado');
});

test('renomearNaNota: troca só o token exato, sem tocar em prefixo, escape ou texto', () => {
  const cases = [
    ['café #viagem', 'viagem', 'Turismo', 'café #Turismo'],
    ['café #viagem-2026', 'viagem', 'Turismo', 'café #viagem-2026', 'sem o token exato não muda nada'],
    ['café #VIAGEM', 'viagem', 'Turismo', 'café #Turismo', 'a caixa da tag antiga não importa'],
    ['#viagem nota #viagem', 'viagem', 'Turismo', 'nota #Turismo', 'a repetida vira uma só'],
    ['##viagem #viagem', 'viagem', 'Turismo', '##viagem #Turismo', '## é escape'],
    ['texto sem tag', 'viagem', 'Turismo', 'texto sem tag'],
    ['#viagem #viagem-2026 resto', 'viagem', 'Turismo', '#viagem-2026 resto #Turismo'],
  ];
  for (const [input, from, to, expected, why] of cases) {
    assert.equal(renomearNaNota(input, from, to), expected, why || `renomearNaNota(${JSON.stringify(input)})`);
  }
});

test('withTags: reescreve as tags no fim e preserva o texto sem hashtags', () => {
  assert.equal(withTags('café #viagem', ['trabalho']), 'café #trabalho');
  assert.equal(withTags('café #viagem', []), 'café');
  assert.equal(withTags('café', ['#a', '#A', 'b']), 'café #a #b');
  assert.equal(withTags('', ['x']), '#x');
  assert.equal(withTags('', []), '');
  assert.equal(withTags('texto  ', ['a', 'b']), 'texto #a #b');
});

test('withTags: tag já na nota sobrevive acima do limite de entrada', () => {
  const longTag = 'x'.repeat(65);
  assert.equal(withTags(`café #${longTag}`, [longTag]), `café #${longTag}`,
    'editar a descrição não apaga a tag longa que já estava na nota');
  assert.equal(withTags('padaria', [longTag]), `padaria #${longTag}`,
    'a tag vigente é preservada mesmo sem aparecer no texto digitado');
  assert.equal(withTags('café', ['a b']), 'café', 'a forma da tag continua sendo validada');
  assert.equal(normalizeTagName(longTag), null, 'o limite de 64 continua valendo para tag nova digitada');
});
