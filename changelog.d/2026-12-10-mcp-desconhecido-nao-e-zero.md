- MCP: dado desconhecido não vira zero. Sem orçamento aberto a resposta é o erro `budget_not_open` (outras leituras
  impossíveis, `unavailable`); `dividas` e `patrimonio` respondem `null` para o que depende de saldo ausente, e
  `buscar_transacoes`, `agregar` e `comparar_periodos` declaram lançamentos sem valor (`partial`, `missingAmount`).
