'use strict';

const assert = require('node:assert/strict');
const inventory = require('./fixtures/fechamento-superficies.json');

function add(fields, surface, path) {
  const separator = path.lastIndexOf('.');
  const parent = path.slice(0, separator + 1);
  const key = path.slice(separator + 1);
  const map = fields[surface] ??= {};
  (map[parent] ??= new Set()).add(key);
}

function collect(fields, surface, value, path = '') {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `${surface} ${path}: número não finito`);
    add(fields, surface, path);
  } else if (Array.isArray(value)) {
    for (const item of value) collect(fields, surface, item, path + '[]');
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      const field = /^(?:\d{4}-\d{2}(?:-\d{2})?|\d{6,8})$/.test(key) ? '{data}' : key;
      collect(fields, surface, child, path ? `${path}.${field}` : field);
    }
  }
}

function collectSchema(fields, tool, schema, path = '') {
  if (!schema) return;
  if ([schema.type].flat().some(type => type === 'integer' || type === 'number')) add(fields, tool, path);
  for (const [name, child] of Object.entries(schema.properties ?? {})) {
    collectSchema(fields, tool, child, path ? `${path}.${name}` : name);
  }
  collectSchema(fields, tool, schema.items, path + '[]');
  for (const child of [...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.allOf ?? [])]) {
    collectSchema(fields, tool, child, path);
  }
  if (typeof schema.additionalProperties === 'object') {
    collectSchema(fields, tool, schema.additionalProperties, path + '.{chave}');
  }
}

function surfaces(data) {
  return { ...data.routes, ...Object.fromEntries(Object.entries(data.mcp).map(([tool, value]) => [`MCP ${tool}`, value])) };
}

function checkInventory(data) {
  const fields = {};
  for (const [surface, value] of Object.entries(surfaces(data))) collect(fields, surface, value);
  for (const tool of require('../daemon/mcp-tools.js').TOOLS) {
    collectSchema(fields, `Schema MCP ${tool.name}`, tool.outputSchema);
  }
  const unknown = [];
  for (const [surface, paths] of Object.entries(fields)) {
    for (const [prefix, keys] of Object.entries(paths)) {
      const known = new Set(inventory[surface]?.[prefix]?.split(' ') ?? []);
      for (const key of keys) {
        if (!known.has(key)) unknown.push(`${surface} ${prefix}${key}`);
      }
    }
  }
  assert.deepEqual(unknown, [], 'Defina unidade, perímetro e fechamento dos campos numéricos novos');
}

module.exports = { checkInventory, collect, collectSchema, surfaces };
