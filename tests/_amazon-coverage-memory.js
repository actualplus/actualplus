'use strict';

/** Registro de cobertura em memória, com a mesma interface do SQLite. */
function memoryCoverage() {
  const rows = new Map();
  return { rows, read: () => [...rows.values()],
    apply: ({ upsert, remove }) => { for (const row of upsert) rows.set(row.id, row); for (const id of remove) rows.delete(id); } };
}

module.exports = { memoryCoverage };
