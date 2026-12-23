'use strict';
// @ts-check

const C = require('../comum.js');
const name = 'favorecidos_duplicados';

const definicoes = [{
  name,
  title: 'Favorecidos duplicados',
  description: 'Sugere grupos de favorecidos pelo nome e por truncamento bancário. Cada grupo traz os lançamentos e regras por favorecido, o ID sugerido para manter e os motivos. Use nextCursor para ler a próxima página.',
  inputSchema: { type: 'object', additionalProperties: false, properties: { cursor: C.CURSOR } },
  outputSchema: C.objectOut({ groups: C.rowsOut, total: { type: 'integer' },
    nextCursor: { type: 'string' } }, ['currency', 'groups', 'total']),
}];

async function listDuplicates(sources, args) {
  const { groups } = await sources.payeeDuplicates();
  const { rows, nextCursor } = C.page(groups, C.decodeCursor(args.cursor), 10);
  return { groups: rows, total: groups.length, ...(nextCursor ? { nextCursor } : {}) };
}

module.exports = { definicoes, executores: { [name]: listDuplicates }, argsDeTeste: { [name]: {} } };
