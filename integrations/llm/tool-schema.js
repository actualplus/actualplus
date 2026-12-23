// @ts-check
'use strict';
// Validação de entrada de ferramenta contra o subconjunto de JSON Schema que as ferramentas usam:
// type, enum, required, properties, additionalProperties, items, minimum/maximum, maxLength.

/** @param {any} value */
function _typeOf(value) {
  if (value === null) return 'null';
  return Array.isArray(value) ? 'array' : typeof value;
}

/** @param {string} type @param {any} value */
function _matchesType(type, value) {
  if (type === 'integer') return Number.isInteger(value);
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  return _typeOf(value) === type;
}

/** @param {any} schema @param {any} value @param {string} at @returns {string|null} */
function _checkScalar(schema, value, at) {
  if (schema.enum && !schema.enum.includes(value)) return `${at}: deve ser um de ${schema.enum.join(', ')}`;
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) return `${at}: deve ser >= ${schema.minimum}`;
    if (schema.maximum !== undefined && value > schema.maximum) return `${at}: deve ser <= ${schema.maximum}`;
  }
  if (typeof value === 'string' && schema.maxLength !== undefined && value.length > schema.maxLength) {
    return `${at}: no máximo ${schema.maxLength} caracteres`;
  }
  return null;
}

/** @param {any} schema @param {Record<string, any>} value @param {string} at @returns {string|null} */
function _checkObject(schema, value, at) {
  const prefix = at === '$' ? '' : `${at}.`;
  for (const key of schema.required || []) {
    if (!Object.hasOwn(value, key)) return `${prefix}${key}: campo obrigatório ausente`;
  }
  const props = schema.properties || {};
  for (const [key, item] of Object.entries(value)) {
    if (Object.hasOwn(props, key)) {
      const err = _check(props[key], item, `${prefix}${key}`);
      if (err) return err;
    } else if (schema.additionalProperties === false) return `${prefix}${key}: propriedade não prevista`;
  }
  return null;
}

/** @param {any} schema @param {any} value @param {string} at @returns {string|null} */
function _check(schema, value, at) {
  if (!schema || typeof schema !== 'object') return null;
  if (schema.type && !_matchesType(schema.type, value)) {
    return `${at}: deve ser ${schema.type}, recebi ${_typeOf(value)}`;
  }
  const scalar = _checkScalar(schema, value, at);
  if (scalar) return scalar;
  if (schema.type === 'object') return _checkObject(schema, value, at);
  if (schema.type === 'array' && schema.items) {
    for (let i = 0; i < value.length; i++) {
      const err = _check(schema.items, value[i], `${at}[${i}]`);
      if (err) return err;
    }
  }
  return null;
}

/**
 * Primeiro erro da entrada contra o schema, ou null se válida. Sem schema, só exige objeto.
 * @param {any} schema @param {any} input @returns {string|null}
 */
function validateInput(schema, input) {
  return _check(schema ?? { type: 'object' }, input, '$');
}

module.exports = { validateInput };
