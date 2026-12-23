- MCP: `auditoria_conciliacao` passa a conciliar faturas fechadas publicadas de cartão com o ciclo
  reconstruído no razão. Usa a fatura do cache da Pluggy como fonte externa e o metadado revisado da
  parcela (quando existe) para atribuir compras, estornos, pagamentos, abertura e saldo anterior por
  conta e id único de fatura; só o total fechado publicado é confrontado com o saldo reconstruído no
  fechamento. Só `card_bill_mismatch` é confirmado com conta, moeda BRL, corte no fechamento, cache
  bem-sucedido datado no fechamento ou depois e cobertura completa do ciclo; cobertura parcial, cache
  antigo ou falho, corte antes do fechamento e moeda incomparável saem como `partial`, sem comparar
  valor. `includeMatched`, `issueTypes`, paginação e a agregação por moeda continuam iguais.
- Fatura sem abertura e sem fatura publicada anterior deixa a reconstrução incompleta: cobertura
  completa do ciclo não prova saldo de partida zero, e o pagamento da fatura anterior não pode virar
  divergência. O id de fatura explícito no payload (`creditCardMetadata.billId`, achatado ou
  aninhado) entra na seleção mesmo fora da janela e prevalece sobre o mês previsto e a data.
- A previsão de mês envelhece: se a fatura daquele mês já fechou antes do lançamento, a previsão não
  reabre a fatura antiga; se data e previsão ainda apontam para ciclos plausíveis distintos, as duas
  faturas ficam incompletas, inclusive na consulta de um ciclo só. O pagamento no dia do fechamento
  anterior abre o ciclo seguinte, sem dupla contagem entre ciclos, e pagamento posterior ao
  fechamento (mesmo com id da fatura) não altera o total histórico, que fica estável ao avançar
  `asOf`. Pagamentos só são deduplicados por referência estável comum ou vínculo explícito entre os
  registros: iguais com identidades comprovadamente distintas contam os dois e identidade incerta que
  permita totais distintos mantém a fatura incompleta, com diferença e projeção indisponíveis, mesmo
  quando os extremos divergem. `paidAmount` e `remaining` saem `null` nesta entrega; a
  liquidação histórica fica fora do escopo.
