'use strict';
// @ts-check
// Redação de credenciais em texto que vai para log, aviso ou banco.
//
// As regras ficam num lugar só para que o histórico de notificações e a trilha
// de auditoria usem o mesmo crivo: cabeçalho de autorização, pares chave/valor
// (inclusive as chaves JSON entre aspas), querystring, Bearer, UUID, JWT e
// tokens opacos longos. O texto original nunca é devolvido para quem chamou.

const SEGREDO = '[segredo]';

// Chaves cujo valor é credencial. `clientSecret`, `apiKey` e `accessToken`
// entram pelas formas com e sem separador; `consent*` cobre id/url/status de
// consentimento. `token` e `secret` soltos completam cabeçalhos e formulários.
const CHAVES = 'client[_-]?secret|api[_-]?key|access[_-]?token|refresh[_-]?token'
  + '|token|secret|password|senha|consent[\\w-]*|authorization';

/** @param {string} texto @param {RegExp} padrao @param {string} troca */
function trocar(texto, padrao, troca) {
  return texto.replace(padrao, troca);
}

/**
 * Remove credenciais de um texto. Não trunca: quem chama decide o limite.
 * @param {unknown} valor
 * @returns {string}
 */
function redigirSegredos(valor) {
  let texto = valor === undefined || valor === null ? '' : String(valor);

  // Cabeçalho de autorização fora de JSON: `Authorization: Bearer …` e
  // `Authorization: Basic …`. O valor vai até o fim da linha ou do campo.
  texto = trocar(texto, /(authorization\s*[:=]\s*)(?:bearer\s+)?[^\r\n,;}]+/gi, `$1${SEGREDO}`);

  // JSON com chave e valor entre aspas duplas ou simples, inclusive aninhado.
  texto = trocar(texto,
    new RegExp(`("(?:${CHAVES})"\\s*:\\s*")(?:\\\\.|[^"\\\\])*(")`, 'gi'),
    `$1${SEGREDO}$2`);
  texto = trocar(texto,
    new RegExp(`('(?:${CHAVES})'\\s*:\\s*')(?:\\\\.|[^'\\\\])*(')`, 'gi'),
    `$1${SEGREDO}$2`);

  // Mesmo par, porém com o valor truncado antes da aspa de fechamento (corpo de
  // erro serializado e cortado). O valor vai até o fim do texto.
  texto = trocar(texto,
    new RegExp(`("(?:${CHAVES})"\\s*:\\s*")(?:\\\\.|[^"\\\\])*$`, 'gi'),
    `$1${SEGREDO}`);
  texto = trocar(texto,
    new RegExp(`('(?:${CHAVES})'\\s*:\\s*')(?:\\\\.|[^'\\\\])*$`, 'gi'),
    `$1${SEGREDO}`);

  // JSON com chave entre aspas e valor escalar (número, booleano ou sem aspas).
  texto = trocar(texto,
    new RegExp(`("(?:${CHAVES})"\\s*:\\s*)(?![\\"'])[^\\s,;}]+`, 'gi'),
    `$1${SEGREDO}`);

  // Par chave/valor sem aspas: `client_secret=…`, `apiKey: …`, `token=…`.
  // `&` fica de fora para a querystring não engolir os parâmetros seguintes.
  texto = trocar(texto,
    new RegExp(`\\b(${CHAVES})\\b(\\s*[:=]\\s*)("[^"]*"|'[^']*'|[^\\s,;}&]+)`, 'gi'),
    `$1$2${SEGREDO}`);

  // Bearer solto (sem o nome do cabeçalho).
  texto = trocar(texto, /\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${SEGREDO}`);

  // Formatos de token conhecidos: UUID, JWT, prefixos de chave e sequências
  // longas que não têm outro rótulo.
  texto = trocar(texto, /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, SEGREDO);
  texto = trocar(texto, /\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*\b/g, SEGREDO);
  texto = trocar(texto, /\b(?:sk|pk|tok|ghp|gho|ghs|github_pat)[-_][A-Za-z0-9_-]{8,}\b/gi, SEGREDO);
  texto = trocar(texto, /\b[A-Fa-f0-9]{32,}\b/g, SEGREDO);
  texto = trocar(texto, /\b[A-Za-z0-9_-]{40,}\b/g, SEGREDO);

  return texto;
}

module.exports = { redigirSegredos };
