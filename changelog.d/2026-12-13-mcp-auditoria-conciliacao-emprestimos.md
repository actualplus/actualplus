- MCP: `auditoria_conciliacao` passa a conciliar empréstimos (`loans`) usando o extrato
  contratual já gravado e o razão na data efetiva do saldo, sem nova coleta, sincronização ou
  escrita. O saldo devedor após a última prestação PAGA do contrato atual é comparado com o
  razão na data do PAGAMENTO; antecipação e atraso deslocam o corte, e o vencimento não é
  tratado como data do saldo.
- Só conta de natureza empréstimo, moeda BRL, com extrato emitido até `asOf`, saldo após
  prestação paga e razão com lançamento até a data do saldo é comparada. Vínculo, natureza,
  moeda, corte, saldo ou cobertura do razão ausentes deixam a checagem `partial` ou
  `unavailable`, com diferença `null`; zero continua comparável. Contratos anteriores não
  completam o saldo do contrato atual no refinanciamento.
- `loan_balance_mismatch` só é confirmado na convenção do razão (passivo negativo, diferença
  `razão − saldo externo`). O saldo Pluggy de liquidação aparece apenas como evidência. A
  divergência de empréstimo só entra em `fatosCompartilhados` com `balances` quando conta,
  moeda, corte, sinal, razão e saldo externo comprovam a mesma discrepância; com datas ou
  valores diferentes, cada magnitude fica de pé. Cursor, filtros e agregação por moeda
  permanecem iguais.
