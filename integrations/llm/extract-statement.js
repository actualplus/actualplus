// @ts-check
'use strict';
// Extração do extrato de dívida em PDF pelo LLM configurado. O modelo só TRANSCREVE: o
// JSON devolvido não é confiável até passar por `validateContract`/`validateAccountRecord`
// (`actual/divida-extrato.js`), e é isso que decide o que se grava. O PDF vai só na
// requisição: não é gravado em disco nem logado.

const fs = require('node:fs');
const path = require('node:path');

const PROMPT_FILE = path.join(__dirname, '..', '..', 'prompts', 'extrato-divida.prompt');
/** Teto de saída maior que o das sugestões: um extrato tem dezenas de prestações. */
const EXTRACT_MAX_TOKENS = 12000;

/** @param {...string} types */
const nullable = (...types) => ({ type: [...types, 'null'] });
const CENTS = nullable('integer');

const STATEMENT_SCHEMA = {
  type: 'object',
  properties: {
    contrato: {
      type: 'object',
      properties: {
        instituicao: { type: 'string' },
        numero: { type: 'string' },
        amortizacao: { anyOf: [{ type: 'string', enum: ['SAC', 'PRICE', 'percentual-fixo'] }, { type: 'null' }] },
        indexador: nullable('string'),
        juros: {
          anyOf: [{
            type: 'object',
            properties: { taxa: { type: 'number' }, periodo: { type: 'string', enum: ['mensal', 'anual'] } },
            required: ['taxa', 'periodo'],
            additionalProperties: false,
          }, { type: 'null' }],
        },
        prestacao: CENTS,
        prazoRemanescente: nullable('integer'),
        desconto: { type: 'string', enum: ['folha', 'conta'] },
        extratoEm: { type: 'string' },
      },
      required: ['instituicao', 'numero', 'amortizacao', 'indexador', 'juros', 'prestacao',
        'prazoRemanescente', 'desconto', 'extratoEm'],
      additionalProperties: false,
    },
    prestacoes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          vencimento: { type: 'string' },
          pagamento: nullable('string'),
          saldoAnterior: CENTS, juros: CENTS, correcao: CENTS, iof: CENTS, seguro: CENTS, taxas: CENTS,
          mora: CENTS, amortizacao: CENTS, amortizacaoJuros: CENTS, fgts: CENTS,
          prestacao: { type: 'integer' },
          saldoApos: CENTS,
        },
        required: ['vencimento', 'pagamento', 'saldoAnterior', 'juros', 'correcao', 'iof', 'seguro', 'taxas',
          'mora', 'amortizacao', 'amortizacaoJuros', 'fgts', 'prestacao', 'saldoApos'],
        additionalProperties: false,
      },
    },
  },
  required: ['contrato', 'prestacoes'],
  additionalProperties: false,
};

/** O esquema também vai no texto do prompt: sem saída estruturada (ou com as capacidades do
 * modelo indisponíveis) é a única lista de campos que o modelo recebe.
 * @param {string} prompt */
const withSchema = (prompt, schema) => `${prompt}

Esquema do JSON (JSON Schema). Todos os campos listados em "required" são obrigatórios; \
onde o tipo inclui "null", use null quando o extrato não traz o valor. Valores em dinheiro \
são centavos inteiros (sem casas decimais, sem texto):
${JSON.stringify(schema)}`;

/** Período de férias (datas ISO) ou null. */
const PERIOD = {
  anyOf: [{ type: 'null' }, {
    type: 'object',
    properties: { inicio: { type: 'string' }, fim: { type: 'string' } },
    required: ['inicio', 'fim'],
    additionalProperties: false,
  }],
};

/** Holerite: nenhum campo de dado pessoal (nome, matrícula, CPF, conta, cargo) existe aqui. */
const PAYSLIP_SCHEMA = {
  type: 'object',
  properties: {
    competencia: { type: 'string' },
    tipo: { type: 'string', enum: ['mensal', 'ferias', 'decimoTerceiro', 'adiantamento', 'plr', 'rescisao', 'outro'] },
    parcela: nullable('integer'),
    rubricas: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          codigo: { type: 'string' },
          descricao: { type: 'string' },
          referencia: nullable('string'),
          tipo: { type: 'string', enum: ['vencimento', 'desconto'] },
          valor: { type: 'integer' },
          natureza: { type: 'string', enum: ['provento', 'isento', 'imposto', 'contribuicao', 'previdencia', 'saude', 'consignado', 'compensacao', 'outro'] },
          saldoDevedor: CENTS,
        },
        required: ['codigo', 'descricao', 'referencia', 'tipo', 'valor', 'natureza', 'saldoDevedor'],
        additionalProperties: false,
      },
    },
    totalVencimentos: { type: 'integer' },
    totalDescontos: { type: 'integer' },
    liquido: { type: 'integer' },
    saldosRodape: {
      type: 'array',
      items: {
        type: 'object',
        properties: { descricao: { type: 'string' }, valor: CENTS },
        required: ['descricao', 'valor'],
        additionalProperties: false,
      },
    },
    baseIrrf: CENTS,
    baseIrrfFerias: CENTS,
    aliquotaIrrf: nullable('number'),
    dependentesIrrf: nullable('integer'),
    saldoFgts: CENTS,
    fgtsRecolher: CENTS,
    basePrevidencia: CENTS,
    baseFgts: CENTS,
    baseInss: CENTS,
    disponibilidade: nullable('string'),
    periodoAquisitivo: PERIOD,
    periodoFruicao: PERIOD,
    dataRetorno: nullable('string'),
    capitalSegurado: CENTS,
    saldoEmprestimoPrevidencia: CENTS,
    bancoCredito: nullable('string'),
  },
  required: ['competencia', 'tipo', 'parcela', 'rubricas', 'saldosRodape', 'totalVencimentos', 'totalDescontos', 'liquido', 'baseIrrf',
    'baseIrrfFerias', 'aliquotaIrrf',
    'dependentesIrrf', 'saldoFgts', 'fgtsRecolher', 'basePrevidencia', 'baseFgts', 'baseInss', 'disponibilidade',
    'periodoAquisitivo', 'periodoFruicao', 'dataRetorno',
    'capitalSegurado', 'saldoEmprestimoPrevidencia', 'bancoCredito'],
  additionalProperties: false,
};

/** Extrato do FGTS: só a emissão, o valor para fins rescisórios (informativo) e as linhas.
 * Nenhum campo de identificação pessoal (PIS, CPF, carteira, conta, empregador). */
const FGTS_STATEMENT_SCHEMA = {
  type: 'object',
  properties: {
    extratoEm: { type: 'string' },
    rescisorio: CENTS,
    linhas: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          data: { type: 'string' },
          descricao: { type: 'string' },
          valor: CENTS,
          total: { type: 'integer' },
        },
        required: ['data', 'descricao', 'valor', 'total'],
        additionalProperties: false,
      },
    },
  },
  required: ['extratoEm', 'rescisorio', 'linhas'],
  additionalProperties: false,
};

/** Os documentos que o mesmo mecanismo lê: cada um com seu prompt, esquema e instrução. */
const DOCUMENTS = {
  statement: { promptFile: PROMPT_FILE, schema: STATEMENT_SCHEMA, instruction: 'Transcreva o extrato anexo no esquema pedido.' },
  payslip: {
    promptFile: path.join(__dirname, '..', '..', 'prompts', 'holerite.prompt'), schema: PAYSLIP_SCHEMA,
    instruction: 'Transcreva o holerite anexo no esquema pedido.',
  },
  fgts: {
    promptFile: path.join(__dirname, '..', '..', 'prompts', 'extrato-fgts.prompt'), schema: FGTS_STATEMENT_SCHEMA,
    instruction: 'Transcreva o extrato do FGTS anexo no esquema pedido.',
  },
};

const DETAIL_MAX = 300;

/** Causa do erro HTTP do provider (`error.type: error.message`), truncada; nunca o pedido.
 * @param {any} body @returns {string} */
function providerDetail(body) {
  const err = body?.error;
  const text = typeof err === 'string' ? err
    : [err?.type, err?.message].filter(x => typeof x === 'string' && x).join(': ');
  return text.slice(0, DETAIL_MAX);
}

/** O JSON da resposta em texto: puro, ou cercado por bloco de código ou prosa.
 * @param {string} text */
function parseJsonText(text) {
  try { return JSON.parse(text); }
  catch (e) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) throw e;
    return JSON.parse(text.slice(start, end + 1));
  }
}

/** Erro de extração com código estável: `pdfUnsupported`, `llmFailed` ou `badResponse`.
 * `status` e `detail` (causa do provider, truncada) servem ao log do daemon. */
class ExtractionError extends Error {
  /** @param {'pdfUnsupported'|'llmFailed'|'badResponse'} code @param {string} message @param {string} provider
   * @param {{status?: number, detail?: string}} [info] */
  constructor(code, message, provider, info = {}) {
    super(message);
    this.code = code;
    this.provider = provider;
    this.status = info.status;
    this.detail = info.detail;
  }
}

/**
 * @param {{request: (req: any) => Promise<{status: number, body: any}>, adapter: any,
 *   provider: () => string, document?: keyof typeof DOCUMENTS}} deps
 * @returns {(pdf: Buffer) => Promise<any>} o JSON lido, ainda não validado
 */
function createExtractor({ request, adapter, provider, document = 'statement' }) {
  const { promptFile, schema, instruction } = DOCUMENTS[document];
  return async function extractDocument(pdf) {
    const name = provider();
    if (!adapter.supportsPdf) {
      throw new ExtractionError('pdfUnsupported', `extração de PDF indisponível com o provider ${name}`, name);
    }
    const system = withSchema(fs.readFileSync(promptFile, 'utf8').trimEnd(), schema);
    const user = adapter.pdfUserContent(pdf, instruction);
    // Sem `schema`: o esquema tem mais campos anuláveis que o limite da saída estruturada
    // (16 uniões) e a API recusa o pedido com 400. Vai só no prompt; o validador decide.
    const res = await request({ task: 'extract', system, user, maxTokens: EXTRACT_MAX_TOKENS });
    if (res.status !== 200) {
      throw new ExtractionError('llmFailed', `o LLM respondeu HTTP ${res.status}`, name,
        { status: res.status, detail: providerDetail(res.body) });
    }
    const parsed = adapter.parseResponse(res.body, res);
    if (parsed.stopReason === 'max_tokens' || parsed.stopReason === 'refusal' || !parsed.text) {
      throw new ExtractionError('badResponse', 'o LLM não terminou a leitura do extrato', name,
        { detail: `stop_reason: ${parsed.stopReason || 'sem texto'}` });
    }
    try { return parseJsonText(parsed.text); }
    catch { throw new ExtractionError('badResponse', 'o LLM não devolveu JSON', name, { detail: 'resposta sem JSON válido' }); }
  };
}

module.exports = { createExtractor, ExtractionError, STATEMENT_SCHEMA, PAYSLIP_SCHEMA, FGTS_STATEMENT_SCHEMA };
