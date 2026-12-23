'use strict';
// @ts-check

/** Erro de rota em voo quando o teste já está fechando a página ou o contexto. @param {unknown} erro */
function erroInterrompido(erro) {
  const e = /** @type {any} */ (erro);
  const mensagem = String(e?.message || erro || '');
  const codigo = e?.code || e?.cause?.code;
  return ['ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ERR_ABORTED', 'EPIPE'].includes(codigo)
    || /ECONNREFUSED|ECONNRESET|ECONNABORTED|ERR_ABORTED|EPIPE|socket hang up|Unexpected end of JSON input|Target (?:page, context or browser )?(?:has been )?closed|Response has been disposed|Route is already handled|Request context disposed/i.test(mensagem);
}

module.exports = { erroInterrompido };
