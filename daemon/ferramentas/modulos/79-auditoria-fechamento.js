'use strict';
// @ts-check
// Ferramenta MCP `auditoria_fechamento`. A conta fica em `daemon/mcp-auditoria-fechamento.js`;
// aqui só a definição publicada e o executor.

const C = require('../comum.js');
const { createExecutor, INPUT, NAME } = require('../../mcp-auditoria-fechamento.js');

const texto = { type: 'string' };
const textoOuNulo = { type: ['string', 'null'] };
const TOTAIS = { type: 'object', properties: { receita: C.money, despesa: C.money } };
const DIFERENCA = { type: 'object',
  properties: { receita: C.money, despesa: C.money, saldo: C.money } };
const LADO = { type: ['object', 'null'], properties: { data: texto, contaId: texto,
  categoriaId: textoOuNulo, grupoId: textoOuNulo, tipo: textoOuNulo, valor: C.money } };

const definicoes = [
  { name: NAME, title: 'Auditoria do mês fechado',
    description: 'Compara a fotografia do realizado de um mês fechado (mes, YYYY-MM) com o razão atual, pelo mesmo perímetro de resumo_mes: contas em USD, contas fora do orçamento e transferências ficam fora. A fotografia é tirada uma vez, a partir do dia 10 do mês seguinte (origem regular no dia 10, tardia depois); meses anteriores não são reconstruídos. status: unchanged, changed, partial (a trilha de alterações não cobre desde a captura, ou há diferença sem evento) ou unavailable com motivo (sem_fotografia, mes_nao_fechado, fonte_indisponivel, orcamento_ambiguo), nunca zeros. diferenca é atual menos fotografia, com receita, despesa (positiva: 100 para 120 é +20) e saldo (receita menos despesa); porCategoria traz as categorias tocadas. atribuida é só o que os eventos confirmados do Actual+ depois da captura explicam por inteiro, sem mudança na configuração das categorias para o lançamento (mapeamento, fusão, grupo, receita ou transferência, que nunca é atribuída); naoAtribuida é o resto, sem rateio (edição feita em outro cliente do Actual não gera evento). incluirAlteracoes=true devolve rows com tipos (incluido, excluido, valor_alterado, data_movida, categoria_alterada, transferencia, escopo_configuracao), antes, depois e eventos. Pagina com nextCursor.',
    inputSchema: INPUT,
    outputSchema: C.objectOut({
      mes: texto, status: texto, motivo: textoOuNulo,
      fotografia: { type: 'object', properties: { capturadaEm: texto, dataCorte: texto,
        origem: texto, versaoFormato: { type: 'integer' }, impressaoDigital: texto,
        totais: TOTAIS } },
      atual: { type: 'object', properties: { impressaoDigital: texto, totais: TOTAIS } },
      diferenca: DIFERENCA, atribuida: DIFERENCA, naoAtribuida: DIFERENCA,
      porCategoria: { type: 'array', items: { type: 'object', properties: {
        categoriaId: textoOuNulo, categoria: textoOuNulo, grupoId: textoOuNulo,
        receita: C.money, despesa: C.money } } },
      coberturaAtribuicao: { type: 'object', properties: {
        trilha: { type: 'object', properties: { estado: texto, motivo: texto,
          inicioCaptura: textoOuNulo } },
        lancamentos: { type: 'object', properties: { alterados: { type: 'integer' },
          explicados: { type: 'integer' } } } } },
      excludes: { type: 'array', items: texto },
      rows: { type: 'array', items: { type: 'object', properties: { lancamentoId: texto,
        tipos: { type: 'array', items: texto }, atribuida: { type: 'boolean' },
        antes: LADO, depois: LADO, eventos: C.rowsOut } } },
      nextCursor: texto,
      aviso: { type: 'object' },
    }) },
];

module.exports = {
  definicoes,
  executores: { [NAME]: createExecutor() },
  argsDeTeste: { [NAME]: { mes: '2026-05' } },
};
