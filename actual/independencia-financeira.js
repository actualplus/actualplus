'use strict';
// @ts-check
// Cálculo puro de independência financeira: sem leitura de orçamento nem de configuração.
// Dinheiro em centavos de BRL, em poder de compra atual; taxas reais anuais em fração.
// As próximas partes (cenários e histórico) usam este mesmo módulo.

/** Muda quando uma fórmula ou um estado muda de significado. */
const METODOLOGIA = 'independencia-financeira/1';

const FORMULAS = Object.freeze({
  meta: 'meta = custo de vida anual ÷ taxaRetirada',
  progresso: 'progresso = patrimônio elegível ÷ meta',
  retiradaMensal: 'retirada mensal = patrimônio elegível × taxaRetirada ÷ 12',
  prazo: 'n = ln((P + A/r) ÷ (P0 + A/r)) ÷ ln(1 + r); r = 0: (P − P0) ÷ A; aporte no fim do ano',
});

const SEM_TAXA = 'premissa taxaRetirada não informada';
const SEM_RETORNO = 'premissa retornoReal não informada';
const SEM_DESPESA = 'custo de vida anual indisponível';
const SEM_PATRIMONIO = 'patrimônio elegível indisponível';
const SEM_APORTE = 'aporte elegível anual indisponível';
const META_NULA = 'custo de vida anual não positivo: sem meta';

/** @typedef {{despesaAnual: number|null, patrimonioElegivel: number|null, aporteAnual: number|null,
 *   taxaRetirada: number|null, retornoReal: number|null}} Entrada */
/** @typedef {'calculado'|'meta_atingida'|'inalcancavel'|'aporte_zero'|'retorno_zero'|
 *   'retorno_negativo'|'patrimonio_negativo'|'indisponivel'} Estado */

/** @param {number|null} valor @param {string|null} [motivo] */
const resultado = (valor, motivo = null) => ({ valor, motivo });
const semPrazo = (/** @type {Estado} */ estado, /** @type {string} */ motivo) =>
  ({ anos: null, estado, motivo });

/** @param {Entrada} e */
function calcularMeta({ despesaAnual, taxaRetirada }) {
  if (taxaRetirada === null) return resultado(null, SEM_TAXA);
  if (despesaAnual === null) return resultado(null, SEM_DESPESA);
  if (despesaAnual <= 0) return resultado(null, META_NULA);
  return resultado(Math.round(despesaAnual / taxaRetirada));
}

/** Anos até o saldo chegar à meta, ou null quando a trajetória nunca chega.
 * Pré-condição: 0 ≤ inicial < meta. */
function anosAte(meta, inicial, aporte, retorno) {
  if (retorno === 0) return aporte > 0 ? (meta - inicial) / aporte : null;
  const k = aporte / retorno;
  // r > 0: o saldo só cresce se rendimento + aporte for positivo.
  // r < 0: o saldo tende a A ÷ |r|, que precisa passar da meta.
  const alcanca = retorno > 0 ? inicial + k > 0 : -k > meta;
  if (!alcanca) return null;
  const anos = Math.log((meta + k) / (inicial + k)) / Math.log1p(retorno);
  return Number.isFinite(anos) && anos >= 0 ? anos : null;
}

/** @returns {Estado} */
function estadoDoPrazo(aporte, retorno) {
  if (aporte === 0) return 'aporte_zero';
  if (retorno === 0) return 'retorno_zero';
  return retorno < 0 ? 'retorno_negativo' : 'calculado';
}

/** @param {Entrada} e @param {ReturnType<typeof calcularMeta>} meta */
function calcularPrazo(e, meta) {
  const { patrimonioElegivel: inicial, aporteAnual: aporte, retornoReal: retorno } = e;
  if (meta.valor === null) return semPrazo('indisponivel', String(meta.motivo));
  if (inicial === null) return semPrazo('indisponivel', SEM_PATRIMONIO);
  if (inicial >= meta.valor) return { anos: 0, estado: /** @type {Estado} */ ('meta_atingida'), motivo: null };
  if (inicial < 0) {
    return semPrazo('patrimonio_negativo', 'patrimônio elegível negativo: a fórmula não se aplica a dívida');
  }
  if (retorno === null) return semPrazo('indisponivel', SEM_RETORNO);
  if (aporte === null) return semPrazo('indisponivel', SEM_APORTE);
  const anos = anosAte(meta.valor, inicial, aporte, retorno);
  if (anos === null) {
    return semPrazo('inalcancavel', 'com o aporte e o retorno informados, o saldo não chega à meta');
  }
  return { anos: Math.round(anos * 100) / 100, estado: estadoDoPrazo(aporte, retorno), motivo: null };
}

/** @param {Entrada} e @param {ReturnType<typeof calcularMeta>} meta */
function calcularProgresso({ patrimonioElegivel }, meta) {
  if (meta.valor === null) return resultado(null, meta.motivo);
  if (patrimonioElegivel === null) return resultado(null, SEM_PATRIMONIO);
  return resultado(Math.round((patrimonioElegivel / meta.valor) * 1e6) / 1e6);
}

/** @param {Entrada} e */
function calcularRetirada({ patrimonioElegivel, taxaRetirada }) {
  if (taxaRetirada === null) return resultado(null, SEM_TAXA);
  if (patrimonioElegivel === null) return resultado(null, SEM_PATRIMONIO);
  if (patrimonioElegivel < 0) return resultado(null, 'patrimônio elegível negativo: não há o que retirar');
  return resultado(Math.round((patrimonioElegivel * taxaRetirada) / 12));
}

/** Meta, progresso, retirada mensal potencial e prazo com as premissas informadas.
 * @param {Entrada} entrada */
function simular(entrada) {
  const meta = calcularMeta(entrada);
  return { meta, progresso: calcularProgresso(entrada, meta), retiradaMensal: calcularRetirada(entrada),
    prazo: calcularPrazo(entrada, meta) };
}

module.exports = { METODOLOGIA, FORMULAS, simular };
