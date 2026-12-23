- MCP e Pergunte: `listar_contas` aceita `incluirEncerradas` (linhas com `closed`; totais só das
  abertas) e `accountIds` de `buscar_transacoes`, `agregar`, `comparar_periodos` e
  `historico_saldo` passa a aceitar contas encerradas.
- MCP e Pergunte: `resumo_mes` deixa de somar o grupo de transferência nos totais (`budgeted`,
  `income`, `spent`, `balance`), em mês fechado ou em andamento; as linhas por categoria continuam.
- MCP: movimento do grupo de transferência de conta encerrada pedida em `accountIds` recebe o
  motivo `transferencias` (entra com `incluir: ["transferencias"]`); `historico_saldo` mantém o
  saldo do livro das encerradas mesmo sem a leitura dos saldos vivos.
