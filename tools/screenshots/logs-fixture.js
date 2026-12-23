'use strict';

// Registros do sistema sintéticos (GET /api/logs), do mais novo para o mais antigo.
// Mensagens inventadas; a de "R$ 1.234,56" existe para o smoke provar a máscara.
const ROWS = [
  ['2026-06-12', '13:00:04', 'info', 'actualplus', 'Janela da tarde: bank sync concluído (7 contas)'],
  ['2026-06-12', '13:00:02', 'aviso', 'actualplus', 'Pluggy: conexão "Banco Exemplo" demorou 42s para responder'],
  ['2026-06-12', '07:02:11', 'info', 'actualplus', 'Agenda do dia enviada — saldo somado R$ 1.234,56'],
  ['2026-06-12', '07:00:01', 'info', 'systemd', 'Started actualplus.service.'],
  ['2026-06-11', '22:00:40', 'erro', 'actualplus', 'Falha ao ler o orçamento:\n  SQLITE_BUSY: database is locked'],
  ['2026-06-11', '22:00:01', 'info', 'actualplus', 'Resumo diário enviado'],
];

/** @returns {{ok: true, available: true, entries: object[], hasMore: boolean}} */
function buildLogsFixture() {
  const entries = ROWS.map(([day, time, level, source, message], i) => ({
    cursor: 'cursor-' + i,
    at: day + 'T' + time + '-03:00',
    day, time, level, source, message,
  }));
  return { ok: true, available: true, entries, hasMore: false };
}

module.exports = { buildLogsFixture };
