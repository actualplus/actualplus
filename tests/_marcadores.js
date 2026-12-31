'use strict';
// Marcadores que denunciam saída sem escape ou vazamento. Todos fictícios.
const MARCA = `"'><x-zz zz-inj="1">`;
const SEGREDO = 'sk-zz-segredo-ficticio-9f8e7d6c5b4a';
const DOCUMENTO = '123.456.789-00';

/** Data, mês e id seguem intactos: deformá-los só quebraria a montagem. */
const INTACTO = /^(\d{4}-\d{2}(-\d{2})?([T ].*)?|#[0-9a-f]{3,8}|https?:.*)$/i;
const CHAVE_INTACTA = /(^|[a-z])(id|Id|ids|month|date|status|type|kind|mode|color|icon|tone|key|code|locale|currency|build|version|Version|classification)$/;

/** Acrescenta o marcador a todo texto livre; campo novo entra sozinho. */
function deformar(value, key = '', marca = MARCA) {
  if (typeof value === 'string') {
    return !value || INTACTO.test(value) || CHAVE_INTACTA.test(key) ? value : `${value}${marca}`;
  }
  if (Array.isArray(value)) return value.map(item => deformar(item, key, marca));
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deformar(v, k, marca)]));
}

module.exports = { MARCA, SEGREDO, DOCUMENTO, deformar };
