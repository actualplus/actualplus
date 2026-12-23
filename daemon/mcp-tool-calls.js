'use strict';
// @ts-check
// Execução das ferramentas do conector MCP. O executor de cada ferramenta vem do
// catálogo único (`daemon/ferramentas/modulos/`, via `ferramentas/registro.js`); as
// fontes de dados (`sources`) são as mesmas do Pergunte e das telas, e os testes as
// trocam por dados em memória.

const { TOOLS } = require('./mcp-tools.js');
const { EXECUTORES } = require('./ferramentas/registro.js');
const C = require('./ferramentas/comum.js');
const { FLOW_DAYS_MAX } = require('./mcp-saldo.js');
const { runReadOnlyDomain } = require('../lib/db.js');

/**
 * Executa uma ferramenta com argumentos validados e devolve o resultado público
 * (reais, moeda, textos limpos). Erro de entrada sai como `toolError`.
 * @param {any} sources @param {string} name @param {any} args
 */
async function runTool(sources, name, args) {
  const tool = TOOLS.find(item => item.name === name);
  if (!tool) throw Object.assign(new Error('unknown_tool'), { unknownTool: true });
  const input = args ?? {};
  C.validateArgs(tool.inputSchema, input);
  const run = EXECUTORES[name];
  if (!run) throw Object.assign(new Error('unknown_tool'), { unknownTool: true });
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(C.toolError('timeout: a leitura demorou demais; tente um período menor')), C.CALL_TIMEOUT_MS);
  });
  try {
    // Nenhuma consulta MCP pode criar/migrar o banco local, importar legado ou
    // escrever domínio: o executor e todas as fontes rodam no escopo de leitura.
    const result = await runReadOnlyDomain(() => Promise.race([run(sources, input), timeout]));
    return C.cleanOutput({ currency: C.CURRENCY, ...result });
  } finally { clearTimeout(timer); }
}

/**
 * Próximo salário nas ocorrências de agendamento do horizonte do fluxo diário
 * (hoje + FLOW_DAYS_MAX): o salário do mês corrente já pago não está na agenda e o
 * do mês seguinte entra. O campo do Dashboard para no fim do mês corrente e devolve
 * null nesse caso; esta é a mesma fonte que `fluxo_caixa_diario` já projeta.
 * @param {string} todayIso YYYY-MM-DD
 * @returns {{name: string, date: string, overdue?: boolean}|null}
 */
function nextSalaryInHorizon(todayIso) {
  const cashEvents = require('../actual/cash-events.js');
  const budget = require('../actual/budget.js');
  const to = require('../lib/dates.js').addDays(todayIso, FLOW_DAYS_MAX);
  return budget.nextSalarySchedule(cashEvents.fetchScheduleOccurrences(to), budget.fetchSalaryCategoryIds());
}

/** Fontes de produção: as do Pergunte e os montadores das telas, sem credenciais,
 * laço de ferramentas e redação por IA — o conector MCP só lê. */
function defaultSources() {
  const {
    file: _file, configured: _configured, provider: _provider, supportsTools: _supportsTools,
    tone: _tone, classify: _classify, narrate: _narrate, toolLoop: _toolLoop, ...readOnly
  } = require('./pergunte-service.js').defaultDependencies();
  return readOnly;
}

module.exports = { runTool, defaultSources, nextSalaryInHorizon };
