# Ferramenta: resumo_mes

| Ferramenta | O que devolve |
|---|---|
| `resumo_mes` | Orçado × realizado do mês por categoria e totais; no mês em andamento o realizado vai até hoje, como no Plano (lançamento pós-datado não entra) |

Os totais (`budgeted`, `income`, `spent`, `balance`) não somam transferências (o grupo de
`categorias.transferencia` e as categorias de aporte, em qualquer grupo), em mês fechado ou em
andamento, como em `agregar`. As linhas delas continuam na lista; por isso a soma das linhas pode
diferir do total. O saldo inicial de conta não entra em recebido nem em gasto, na linha e no total,
e o saldo acompanha, com o mês aberto ou fechado.
