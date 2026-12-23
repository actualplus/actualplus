### Alterado

- MCP e Pergunte: `automacao_simular` passa a avaliar `imported_payee` com `oneOf` e `amount` com
  `inflow`/`outflow`, como o motor do Actual. A cobertura mostra quantas regras são de agendamento e o
  suporte das demais. Conjuntos com essas condições usam o avaliador `sim-v4`; um cursor emitido antes
  para eles precisa ser refeito.
