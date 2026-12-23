# Ferramenta: auditoria_conciliacao

| Ferramenta | O que devolve |
|---|---|
| `auditoria_conciliacao` | Conciliação somente leitura entre fontes independentes: saldo comparável, transações 1:1, transferências, faturas de cartão, empréstimos e holerites, com ocorrências, confiança e resumo por moeda |

- `de`/`ate` (`YYYY-MM-DD`) delimitam a janela de transações (padrão: últimos 90 dias).
  `asOf` é o corte do saldo, dos créditos, das faturas e do extrato contratual (padrão: hoje);
  `contaId` restringe a uma conta. `checks` escolhe `balances`, `transactions`, `transfers`, `cards`,
  `loans` e `payroll` (padrão: todos).
  `includeMatched` traz também os pares que bateram; `issueTypes` recorta os tipos de ocorrência.
- **Saldos** vêm da última fotografia comparável da guarda. Só entram conta, moeda, natureza e corte
  compatíveis. Sem fotografia no corte pedido, `difference` é `null` e o status é `unavailable` com
  motivo; conta sem integração é `not_applicable`. Fonte defasada não confirma divergência
  (`source_stale`). O razão nunca é rotulado como fonte bancária: `source` é `pluggy` só quando há
  contraparte externa.
- **Transações** casam primeiro por referência externa estável no escopo da conta. A heurística
  (valor exato em centavos, mesma moeda, até 3 dias e descrição normalizada) só produz candidato.
  Empate vira `ambiguous_match`, nunca duplicidade confirmada. `missing_in_ledger` e
  `missing_in_source` só são `confirmed` com cobertura completa da coleta na janela e identidade
  suficiente; lançamentos manuais e agendamentos ficam fora da ausência na fonte.
- **Transferências** exigem pernas opostas e vínculo recíproco na mesma moeda. Moedas diferentes
  viram `transfer_currency_review`, sem comparar valor nominal. Conta off-budget e fechada entram
  conforme a cobertura, sem confirmar o que a coleta não cobre.
- **Holerite** confronta o líquido de cada folha com um crédito individual do razão, reutilizando a
  atribuição da conferência. A disponibilidade define a janela de crédito; só créditos até `asOf`
  entram na atribuição, e a conta/moeda vêm do banco impresso no holerite. Empate de candidatos e
  crédito cobiçado por duas folhas viram `ambiguous_match`, sem escolher vencedor; conta ou data sem
  vínculo e moeda incomparável não confirmam valor. `payroll_credit_mismatch` só é `confirmed` com
  conta, moeda e categoria de salário suficientes. `payroll_credit_missing` é `candidate` com janela
  aberta ou sem cobertura da coleta; fonte indisponível deixa a checagem `unavailable`, sem afirmar
  ausência. Créditos posteriores ao corte não influenciam a atribuição e um mesmo crédito não é
  contado duas vezes.
- **Cartão** confronta só o total fechado PUBLICADO no cache da Pluggy com o saldo reconstruído no
  fechamento do ciclo, por conta e id único de fatura (revisado da parcela ou explícito no payload,
  achatado ou aninhado; o id prevalece sobre o mês previsto e a data). O mês previsto é indicação que
  envelhece: quando a fatura daquele mês já fechou antes do lançamento, a previsão não reabre a fatura
  antiga; quando data e previsão ainda apontam para ciclos plausíveis distintos, as duas faturas ficam
  incompletas, inclusive na consulta de um ciclo só. Compras, estornos e créditos entram pelo sinal;
  pagamento de fatura é separado do estorno e só é deduplicado por referência estável comum ou vínculo
  explícito entre os registros — dois pagamentos iguais com identidades comprovadamente distintas
  contam os dois, e identidade incerta que permita totais distintos deixa a fatura incompleta, com
  diferença e projeção indisponíveis, qualquer que seja o veredito dos extremos. O pagamento no
  dia do fechamento anterior abre o ciclo seguinte e o do fechamento atual abre o próximo, sem dupla
  contagem entre ciclos; pagamento posterior ao fechamento não altera o total histórico, que permanece
  estável ao avançar `asOf`. A abertura de fatura ou a fatura publicada anterior carrega o saldo
  anterior uma única vez; o split é lido pelas partes. `paidAmount` e `remaining` saem `null` nesta
  entrega: a liquidação histórica não é auditada e o cache pode ter parado antes do corte. Sem abertura
  nem fatura publicada anterior, o saldo de partida também não é observável e a reconstrução fica
  incompleta (`reconstrucao_incompleta`), nunca zero por presunção. Total fechado, componentes e
  projeção saem separados. `card_bill_mismatch` só é `confirmed` com conta, moeda BRL, corte no
  fechamento, cache bem-sucedido datado no fechamento ou depois e cobertura completa do ciclo;
  cobertura parcial, cache antigo ou falho, corte antes do fechamento e moeda incomparável deixam a
  checagem `partial` com motivo, sem comparar valor. Fatura estimada ou aberta não serve de base.
- **Empréstimos** confrontam o saldo devedor após a última prestação PAGA do contrato atual com o
  razão na **data do pagamento**, não no vencimento nem no saldo Pluggy de liquidação (informativo).
  Antecipação e atraso deslocam o corte efetivo; o extrato só é usado a partir da sua emissão. Só
  conta de natureza empréstimo, moeda BRL, com saldo após prestação paga, extrato emitido até `asOf`
  e razão com lançamento até a data do saldo é comparável. Vínculo ausente, contrato anterior usado
  como atual, natureza ou moeda incompatível, corte antes da evidência, saldo ausente e razão sem
  cobertura deixam a checagem `partial` ou `unavailable`, com diferença `null`; zero é comparável.
  `loan_balance_mismatch` só é `confirmed` com todos esses vínculos demonstráveis, na convenção do
  razão (passivo negativo, diferença `razão − saldo externo`). O contrato atual manda no
  refinanciamento: prestações de contratos anteriores não completam um saldo atual ausente.
  `pluggyOutstanding` viaja só como evidência. A divergência de empréstimo só aparece em
  `fatosCompartilhados` junto de `balances` quando conta, moeda, corte, sinal, razão e saldo
  externo comprovam a mesma discrepância; com datas ou valores diferentes, cada magnitude fica
  de pé.
- `resumo` conta e mede a magnitude por tipo e moeda. A divergência de saldo não é somada aos
  lançamentos que a explicam; `fatosCompartilhados` explicita quando o mesmo fato gera vários alertas.
- A consulta não dispara sincronização, não abre rede e não escreve no orçamento nem na auditoria.
  A paginação usa cursor assinado por `date` e `issueId`, preso ao orçamento e aos filtros.
