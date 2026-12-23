'use strict';
// Cadastro de tags: validação e escrita pela API do Actual, com API injetada.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const manage = require('../actual/tags-manage.js');
const { createTagNotes } = require('../actual/tags-notes.js');

function fakeNotes(result = { alterados: 0, falhas: 0, ignorados: 0 }) {
  const calls = [];
  return {
    calls,
    renomear: async (de, para) => { calls.push(['renomear', de, para]); return result; },
    remover: async tag => { calls.push(['remover', tag]); return result; },
    contar: () => 0,
  };
}

function fakeApi(initial = []) {
  const tags = initial.map(tag => ({ ...tag }));
  const calls = [];
  return {
    calls,
    tags,
    getTags: async () => tags.map(tag => ({ ...tag })),
    createTag: async ({ tag, color = null, description = null }) => {
      calls.push(['createTag', tag, color, description]);
      const id = 'tag-' + tag.toLowerCase();
      tags.push({ id, tag, color, description, hidden: false });
      return id;
    },
    updateTag: async (id, fields) => {
      calls.push(['updateTag', id, fields]);
      const found = tags.find(tag => tag.id === id);
      if (!found) throw new Error('Tag not found');
      Object.assign(found, fields);
    },
    deleteTag: async id => {
      calls.push(['deleteTag', id]);
      const index = tags.findIndex(tag => tag.id === id);
      if (index < 0) throw new Error('Tag not found');
      tags.splice(index, 1);
    },
  };
}

const EXISTING = [
  { id: 'tag-viagem', tag: 'Viagem', color: '#0af', description: 'Férias', hidden: false },
  { id: 'tag-trabalho', tag: 'trabalho', color: null, description: null, hidden: true },
];

test('cria tag normalizando nome, cor e descrição', async () => {
  const api = fakeApi(EXISTING);
  const created = await manage.criarTag(api, { tag: '  Nova ', color: '#ABCDEF', description: '  Teste  ' });
  assert.deepEqual(created, { id: 'tag-nova', tag: 'Nova', color: '#abcdef', description: 'Teste', hidden: false });
  assert.deepEqual(api.calls[0], ['createTag', 'Nova', '#abcdef', 'Teste']);

  const semExtras = await manage.criarTag(api, { tag: 'limpa' });
  assert.deepEqual([semExtras.color, semExtras.description], [null, null]);
});

test('recusa nome com espaço, #, vazio ou longo demais', async () => {
  const api = fakeApi();
  for (const tag of ['', '  ', 'com espaço', '#hashtag', 'a'.repeat(65), 'a'.repeat(101)]) {
    await assert.rejects(manage.criarTag(api, { tag }), (/** @type {any} */ error) => error.code === 'invalid_tag', JSON.stringify(tag));
  }
  assert.equal(api.calls.length, 0);
});

test('recusa duplicata exata e a mesma tag em outra caixa', async () => {
  const api = fakeApi(EXISTING);
  await assert.rejects(manage.criarTag(api, { tag: 'Viagem' }), (/** @type {any} */ error) => error.code === 'duplicate_tag');
  await assert.rejects(manage.criarTag(api, { tag: 'viagem' }), (/** @type {any} */ error) => error.code === 'duplicate_tag');
  assert.equal(api.calls.length, 0);
});

test('recusa cor e descrição inválidas', async () => {
  const api = fakeApi();
  for (const color of ['vermelho', '#12', '#12345', 7]) {
    await assert.rejects(manage.criarTag(api, { tag: 'x', color }), (/** @type {any} */ error) => error.code === 'invalid_color', String(color));
  }
  await assert.rejects(manage.criarTag(api, { tag: 'x', description: 7 }), (/** @type {any} */ error) => error.code === 'invalid_description');
  await assert.rejects(manage.criarTag(api, { tag: 'x', description: 'a'.repeat(281) }), (/** @type {any} */ error) => error.code === 'invalid_description');
  assert.equal(api.calls.length, 0);
});

test('edita cor, descrição e ocultação de uma tag existente', async () => {
  const api = fakeApi(EXISTING);
  const updated = await manage.editarTag(api, { id: 'tag-viagem', color: '#123456', description: null, hidden: true });
  assert.deepEqual(updated, { id: 'tag-viagem', tag: 'Viagem', color: '#123456', description: null, hidden: true });
  assert.deepEqual(api.calls[0], ['updateTag', 'tag-viagem', { color: '#123456', description: null, hidden: true }]);

  const shown = await manage.editarTag(api, { id: 'tag-trabalho', hidden: false });
  assert.equal(shown.hidden, false);
  assert.deepEqual(api.calls[1], ['updateTag', 'tag-trabalho', { hidden: false }]);
});

test('editar recusa tag inexistente, corpo vazio e campo inválido', async () => {
  const api = fakeApi(EXISTING);
  await assert.rejects(manage.editarTag(api, { id: 'nao-existe', hidden: true }), (/** @type {any} */ error) => error.code === 'not_found');
  await assert.rejects(manage.editarTag(api, { id: 'tag-viagem' }), (/** @type {any} */ error) => error.code === 'invalid_request');
  await assert.rejects(manage.editarTag(api, { id: 'tag-viagem', hidden: 'sim' }), (/** @type {any} */ error) => error.code === 'invalid_request');
  await assert.rejects(manage.editarTag(api, { id: 'tag-viagem', color: 'x' }), (/** @type {any} */ error) => error.code === 'invalid_color');
  assert.equal(api.calls.length, 0);
});

test('excluir remove só o cadastro e devolve a tag apagada', async () => {
  const api = fakeApi(EXISTING);
  const removed = await manage.excluirTag(api, { id: 'tag-viagem' });
  assert.deepEqual(removed, { id: 'tag-viagem', tag: 'Viagem' });
  assert.deepEqual(api.calls, [['deleteTag', 'tag-viagem']]);
  assert.deepEqual(api.tags.map(tag => tag.tag), ['trabalho']);
  await assert.rejects(manage.excluirTag(api, { id: 'tag-viagem' }), (/** @type {any} */ error) => error.code === 'not_found');
});

test('renomear valida o nome, recusa duplicata e reescreve as notas antes do cadastro', async () => {
  const api = fakeApi(EXISTING);
  const notes = fakeNotes({ alterados: 4, falhas: 0, ignorados: 0 });
  const renamed = await manage.renomearTag(api, { id: 'tag-viagem', nome: 'Turismo' }, notes);
  assert.deepEqual(renamed, {
    id: 'tag-viagem', tag: 'Turismo', color: '#0af', description: 'Férias', hidden: false,
    alterados: 4, falhas: 0, ignorados: 0,
  });
  assert.deepEqual(notes.calls, [['renomear', 'Viagem', 'Turismo']]);
  assert.deepEqual(api.calls, [['updateTag', 'tag-viagem', { tag: 'Turismo' }]]);
  assert.equal(api.tags[0].tag, 'Turismo');

  for (const nome of ['', 'com espaço', '#x', 'a'.repeat(65), 'a'.repeat(101)]) {
    await assert.rejects(manage.renomearTag(api, { id: 'tag-viagem', nome }, notes),
      (/** @type {any} */ error) => error.code === 'invalid_tag', JSON.stringify(nome));
  }
  await assert.rejects(manage.renomearTag(api, { id: 'tag-viagem', nome: 'trabalho' }, notes),
    (/** @type {any} */ error) => error.code === 'duplicate_tag', 'duplicata sem diferenciar caixa');
  await assert.rejects(manage.renomearTag(api, { id: 'nao-existe', nome: 'x' }, notes),
    (/** @type {any} */ error) => error.code === 'not_found');
  assert.deepEqual(notes.calls, [['renomear', 'Viagem', 'Turismo']], 'recusas não tocam nas notas');
});

test('renomear só a caixa não reescreve a nota e falha geral não muda o cadastro', async () => {
  const api = fakeApi(EXISTING);
  const notes = fakeNotes({ alterados: 9, falhas: 0, ignorados: 0 });
  const same = await manage.renomearTag(api, { id: 'tag-viagem', nome: 'vIAGEM' }, notes);
  assert.equal(same.tag, 'vIAGEM');
  assert.equal(same.alterados, 0);
  assert.deepEqual(notes.calls, [], 'tagKey igual: nenhuma nota precisa mudar');

  const failing = { ...notes, renomear: async () => { throw new Error('sem banco'); } };
  await assert.rejects(manage.renomearTag(api, { id: 'tag-viagem', nome: 'Outra' }, failing), /sem banco/);
  assert.deepEqual(api.tags.map(tag => tag.tag), ['vIAGEM', 'trabalho'], 'cadastro fica como estava');
});

test('excluir com tambemDasTransacoes remove as notas antes do cadastro e devolve a contagem', async () => {
  const api = fakeApi(EXISTING);
  const notes = fakeNotes({ alterados: 3, falhas: 0, ignorados: 0 });
  const removed = await manage.excluirTag(api, { id: 'tag-viagem', tambemDasTransacoes: true }, notes);
  assert.deepEqual(removed, { id: 'tag-viagem', tag: 'Viagem', alterados: 3, falhas: 0, ignorados: 0 });
  assert.deepEqual(notes.calls, [['remover', 'Viagem']]);
  assert.deepEqual(api.calls, [['deleteTag', 'tag-viagem']]);
  assert.deepEqual(api.tags.map(tag => tag.tag), ['trabalho']);

  const invalid = fakeApi(EXISTING);
  await assert.rejects(manage.excluirTag(invalid, { id: 'tag-viagem', tambemDasTransacoes: 'sim' }, notes),
    (/** @type {any} */ error) => error.code === 'invalid_request');
  assert.equal(invalid.calls.length, 0);
});

test('falha parcial ao excluir informa quantos mudaram e mantém o cadastro', async () => {
  const api = fakeApi(EXISTING);
  const notes = fakeNotes({ alterados: 2, falhas: 1, ignorados: 0 });
  await assert.rejects(manage.excluirTag(api, { id: 'tag-viagem', tambemDasTransacoes: true }, notes),
    (/** @type {any} */ error) => error.code === 'partial_write' && error.alterados === 2 && error.falhas === 1);
  assert.deepEqual(api.calls, [], 'a tag continua no cadastro');
  assert.equal(api.tags.length, 2);
});

test('falha parcial não troca o cadastro e a repetição conclui o renomear', async () => {
  const api = fakeApi(EXISTING);
  let failOnce = true;
  const notas = {
    renomear: async () => (failOnce
      ? { alterados: 1, falhas: 1, ignorados: 0 }
      : { alterados: 1, falhas: 0, ignorados: 0 }),
    remover: async () => ({ alterados: 0, falhas: 0, ignorados: 0 }),
    contar: () => 0,
  };
  const first = await manage.renomearTag(api, { id: 'tag-viagem', nome: 'Turismo' }, notas);
  assert.equal(first.tag, 'Viagem', 'o cadastro mantém o nome antigo');
  assert.deepEqual([first.alterados, first.falhas], [1, 1]);
  assert.deepEqual(api.calls, [], 'nada é escrito no cadastro com falha parcial');

  failOnce = false;
  const again = await manage.renomearTag(api, { id: 'tag-viagem', nome: 'Turismo' }, notas);
  assert.equal(again.tag, 'Turismo');
  assert.deepEqual(api.calls, [['updateTag', 'tag-viagem', { tag: 'Turismo' }]]);
  assert.equal(api.tags[0].tag, 'Turismo');
});

test('split em conta fechada ou fora do orçamento não é tocado na nota', async () => {
  const escrita = [];
  const rows = [
    { id: 'pai', notes: 'dividida #viagem', editLock: 'closed', is_parent: 1, is_child: 0, parent_id: null },
    { id: 'filho', notes: 'parte #viagem', editLock: 'offbudget', is_parent: 0, is_child: 1, parent_id: 'pai' },
    { id: 'solta', notes: 'café #viagem', editLock: null, is_parent: 0, is_child: 0, parent_id: null },
  ];
  const notes = createTagNotes({
    sincronizar: async () => false,
    lerLinhas: () => rows.map(row => ({ ...row })),
    lerNota: async id => rows.find(row => row.id === id)?.notes || '',
    escrever: async (id, before, apply) => {
      escrita.push(id);
      const after = apply(before);
      const row = rows.find(item => item.id === id);
      if (row) row.notes = after;
      return { ids: [id], applied: after === before ? 0 : 1 };
    },
  });
  const result = await notes.renomear('viagem', 'Turismo');
  assert.deepEqual(result, { alterados: 1, falhas: 0, ignorados: 2, restantes: 2, syncPending: false });
  assert.deepEqual(escrita, ['solta'], 'pai e filho do split ficam fora, mesmo com a conta bloqueada');
});

test('a camada de notas aplica a série inteira e conta só o que mudou', async () => {
  const escrita = [];
  const rows = [
    { id: 'p1', notes: 'café #viagem', editLock: null },
    { id: 'p2', notes: 'hotel #viagem', editLock: null },
    { id: 'p3', notes: 'praia #viagem', editLock: null },
    { id: 'x1', notes: 'cinema #viagem-2026', editLock: null },
    { id: 's1', notes: 'dividida #viagem', editLock: 'split' },
    { id: 'q1', notes: 'mercado #viagem', editLock: null },
    { id: 'q2', notes: 'padaria #viagem', editLock: null },
  ];
  const notes = createTagNotes({
    sincronizar: async () => false,
    lerLinhas: () => rows.map(row => ({ ...row })),
    lerNota: async id => rows.find(row => row.id === id)?.notes || '',
    escrever: async (id, before, apply) => {
      escrita.push(id);
      if (id === 'p1') {
        for (const member of ['p1', 'p2', 'p3']) {
          const row = rows.find(item => item.id === member);
          if (row) row.notes = apply(row.notes);
        }
        return { ids: ['p1', 'p2', 'p3'], applied: 3 };
      }
      if (id === 'q2') throw new Error('gravação falhou');
      const after = apply(before);
      const row = rows.find(item => item.id === id);
      if (row) row.notes = after;
      return { ids: [id], applied: after === before ? 0 : 1 };
    },
  });
  assert.equal(notes.contar('viagem'), 6, 'contagem inclui as linhas bloqueadas');
  const result = await notes.renomear('viagem', 'Turismo');
  assert.deepEqual(result, { alterados: 4, falhas: 1, ignorados: 1, restantes: 2, syncPending: false });
  assert.deepEqual(escrita, ['p1', 'q1', 'q2'], 'série conta uma vez; split fica de fora');
});

test('a camada de notas relê a nota atual antes de cada escrita, sem apagar o que mudou', async () => {
  const rows = [
    { id: 't1', notes: 'café #viagem', editLock: null },
    { id: 't2', notes: 'antiga #viagem', editLock: null },
  ];
  const atuais = new Map([['t1', 'café #viagem'], ['t2', 'antiga #viagem']]);
  const lidas = [];
  const escritas = [];
  const notes = createTagNotes({
    sincronizar: async () => false,
    lerLinhas: () => rows.map(row => ({ ...row, notes: atuais.get(row.id) ?? row.notes })),
    // O sync depois da 1ª escrita traz a nota que outro aparelho gravou na 2ª:
    // texto novo e outra hashtag. A escrita seguinte não pode partir do retrato.
    lerNota: async id => {
      lidas.push(id);
      if (id === 't1') atuais.set('t2', 'texto novo #outra #viagem');
      return atuais.get(id) ?? '';
    },
    escrever: async (id, before, apply) => {
      const after = apply(before);
      escritas.push([id, before, after]);
      atuais.set(id, after);
      return { ids: [id], applied: after === before ? 0 : 1 };
    },
  });
  const result = await notes.renomear('viagem', 'Turismo');
  assert.deepEqual(lidas, ['t1', 't2'], 'cada lançamento é relido antes da própria escrita');
  assert.deepEqual(escritas, [
    ['t1', 'café #viagem', 'café #Turismo'],
    ['t2', 'texto novo #outra #viagem', 'texto novo #outra #Turismo'],
  ], 'o texto e a hashtag mais recentes do 2º lançamento são preservados');
  assert.deepEqual(result, { alterados: 2, falhas: 0, ignorados: 0, restantes: 0, syncPending: false });
});

test('a camada de notas não escreve quando a nota atual já não tem a tag', async () => {
  const rows = [
    { id: 't1', notes: 'café #viagem', editLock: null },
    { id: 't2', notes: 'hotel #viagem', editLock: null },
  ];
  const escritas = [];
  const atuais = new Map([['t1', 'café #outra'], ['t2', 'hotel #viagem']]);
  const notes = createTagNotes({
    sincronizar: async () => false,
    lerLinhas: () => rows.map(row => ({ ...row, notes: atuais.get(row.id) ?? row.notes })),
    lerNota: async id => atuais.get(id) ?? '',
    escrever: async (id, before, apply) => {
      const after = apply(before);
      escritas.push([id, after]);
      atuais.set(id, after);
      return { ids: [id], applied: after === before ? 0 : 1 };
    },
  });
  const result = await notes.remover('viagem');
  assert.deepEqual(escritas, [['t2', 'hotel']], 'só a nota que ainda tem a tag é gravada');
  assert.deepEqual(result, { alterados: 1, falhas: 0, ignorados: 0, restantes: 0, syncPending: false },
    'a nota que já perdeu a tag não conta como alterada');
});

test('sincroniza antes de selecionar e alcança a tag trazida por outro aparelho', async () => {
  let rows = [];
  const escritas = [];
  const notes = createTagNotes({
    sincronizar: async () => {
      if (!rows.length) rows = [{ id: 't1', notes: 'café #viagem', editLock: null }];
      return false;
    },
    lerLinhas: () => rows.map(row => ({ ...row })),
    lerNota: async id => rows.find(row => row.id === id)?.notes || '',
    escrever: async (id, before, apply) => {
      const after = apply(before);
      escritas.push([id, after]);
      rows = rows.map(row => (row.id === id ? { ...row, notes: after } : row));
      return { ids: [id], applied: after === before ? 0 : 1 };
    },
  });
  const result = await notes.renomear('viagem', 'Turismo');
  assert.deepEqual(escritas, [['t1', 'café #Turismo']],
    'com a contagem local zero, o sync antes da seleção acha a tag pendente');
  assert.deepEqual(result, { alterados: 1, falhas: 0, ignorados: 0, restantes: 0, syncPending: false });
});

test('sync pendente antes da seleção não escreve e a repetição conclui o cadastro', async () => {
  const api = fakeApi(EXISTING);
  let pendente = true;
  let rows = [{ id: 't1', notes: 'café #Viagem', editLock: null }];
  const notes = createTagNotes({
    sincronizar: async () => pendente,
    lerLinhas: () => rows.map(row => ({ ...row })),
    lerNota: async id => rows.find(row => row.id === id)?.notes || '',
    escrever: async (id, before, apply) => {
      const after = apply(before);
      rows = rows.map(row => (row.id === id ? { ...row, notes: after } : row));
      return { ids: [id], applied: after === before ? 0 : 1 };
    },
  });
  const first = await manage.renomearTag(api, { id: 'tag-viagem', nome: 'Turismo' }, notes);
  assert.equal(first.tag, 'Viagem', 'com sync pendente o cadastro mantém o nome antigo');
  assert.equal(first.syncPending, true);
  assert.deepEqual(api.calls, [], 'nada é escrito no cadastro');

  pendente = false;
  const again = await manage.renomearTag(api, { id: 'tag-viagem', nome: 'Turismo' }, notes);
  assert.equal(again.tag, 'Turismo');
  assert.deepEqual(again.alterados, 1);
  assert.deepEqual(api.calls, [['updateTag', 'tag-viagem', { tag: 'Turismo' }]],
    'a retomada aplica só o que faltava, sem duplicar');
});

test('sync pendente depois da escrita preserva o cadastro e a retomada não duplica', async () => {
  const api = fakeApi(EXISTING);
  let pendente = true;
  let rows = [{ id: 't1', notes: 'café #Viagem', editLock: null }];
  const notes = createTagNotes({
    sincronizar: async () => false,
    lerLinhas: () => rows.map(row => ({ ...row })),
    lerNota: async id => rows.find(row => row.id === id)?.notes || '',
    escrever: async (id, before, apply) => {
      const after = apply(before);
      rows = rows.map(row => (row.id === id ? { ...row, notes: after } : row));
      const result = { ids: [id], applied: after === before ? 0 : 1, syncPending: pendente };
      pendente = false;
      return result;
    },
  });
  const first = await manage.renomearTag(api, { id: 'tag-viagem', nome: 'Turismo' }, notes);
  assert.equal(first.tag, 'Viagem');
  assert.deepEqual([first.alterados, first.syncPending], [1, true]);
  assert.deepEqual(api.calls, [], 'sync pendente mantém o cadastro');

  const again = await manage.renomearTag(api, { id: 'tag-viagem', nome: 'Turismo' }, notes);
  assert.equal(again.tag, 'Turismo');
  assert.equal(again.alterados, 0, 'a nota já reescrita não conta de novo');
  assert.deepEqual(api.calls, [['updateTag', 'tag-viagem', { tag: 'Turismo' }]]);
});

test('ocorrência que o sync traz na verificação final mantém o cadastro', async () => {
  const api = fakeApi(EXISTING);
  let rows = [{ id: 't1', notes: 'café #Viagem', editLock: null }];
  let syncs = 0;
  const notes = createTagNotes({
    sincronizar: async () => {
      syncs++;
      if (syncs === 2) rows = [{ id: 's1', notes: 'dividida #Viagem', editLock: 'split', is_parent: 1 }];
      return false;
    },
    lerLinhas: () => rows.map(row => ({ ...row })),
    lerNota: async id => rows.find(row => row.id === id)?.notes || '',
    escrever: async (id, before, apply) => {
      const after = apply(before);
      rows = rows.filter(row => row.id !== id || after !== before);
      return { ids: [id], applied: after === before ? 0 : 1 };
    },
  });
  const result = await manage.renomearTag(api, { id: 'tag-viagem', nome: 'Turismo' }, notes);
  assert.equal(result.tag, 'Viagem', 'a ocorrência residual impede o cadastro de mudar');
  assert.deepEqual([result.alterados, result.ignorados, result.restantes], [1, 1, 1]);
  assert.deepEqual(api.calls, [], 'o split que sobrou não é tocado nem some da conta');
});

test('revalida o cadastro depois das notas e recusa o rename alheio', async () => {
  const api = fakeApi(EXISTING);
  const notes = {
    renomear: async () => {
      // Outro aparelho renomeou a tag enquanto as notas eram reescritas.
      await api.updateTag('tag-viagem', { tag: 'Outra' });
      return { alterados: 1, falhas: 0, ignorados: 0, restantes: 0, syncPending: false };
    },
    remover: async () => ({ alterados: 0, falhas: 0, ignorados: 0, restantes: 0, syncPending: false }),
    contar: () => 0,
  };
  await assert.rejects(manage.renomearTag(api, { id: 'tag-viagem', nome: 'Turismo' }, notes),
    (/** @type {any} */ error) => error.code === 'tag_changed');
  assert.deepEqual(api.tags[0].tag, 'Outra', 'o cadastro fica com o nome que outro aparelho gravou');
  assert.equal(api.calls.filter(call => call[0] === 'updateTag').length, 1, 'só a escrita do outro aparelho');
});

test('releitura da elegibilidade antes de gravar barra a linha que virou split', async () => {
  const api = fakeApi(EXISTING);
  const escritas = [];
  let leituras = 0;
  const notes = createTagNotes({
    sincronizar: async () => false,
    lerLinhas: () => [{ id: 't1', notes: 'café #Viagem', editLock: null }],
    lerLinha: () => {
      leituras++;
      return { id: 't1', notes: 'café #Viagem', editLock: 'split', is_child: 1, parent_id: 'pai' };
    },
    lerNota: async () => 'café #Viagem',
    escrever: async () => { escritas.push('t1'); return { ids: ['t1'], applied: 1 }; },
  });
  const result = await manage.excluirTag(api, { id: 'tag-viagem', tambemDasTransacoes: true }, notes)
    .catch(error => error);
  assert.equal(leituras, 1, 'a linha é relida antes da escrita');
  assert.deepEqual(escritas, [], 'split detectado na releitura não é reescrito');
  assert.equal(result.code, 'partial_write');
  assert.deepEqual([result.alterados, result.falhas, result.restantes], [0, 0, 1]);
  assert.deepEqual(api.calls, [], 'o cadastro é mantido');
});

test('lista o cadastro com hidden booleano e nenhuma escrita', async () => {
  const api = fakeApi(EXISTING);
  const rows = await manage.listarTags(api);
  assert.deepEqual(rows, [
    { id: 'tag-viagem', tag: 'Viagem', color: '#0af', description: 'Férias', hidden: false },
    { id: 'tag-trabalho', tag: 'trabalho', color: null, description: null, hidden: true },
  ]);
  assert.equal(api.calls.length, 0);
});
