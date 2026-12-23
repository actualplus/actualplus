# Ferramenta: resumo_mes

| Ferramenta | O que devolve |
|---|---|
| `resumo_mes` | Orçado × realizado do mês por categoria e totais; no mês em andamento o realizado vai até hoje, como no Plano (lançamento pós-datado não entra) |

Os totais (`budgeted`, `income`, `spent`, `balance`) não somam o grupo de transferência
(`categorias.transferencia`), em mês fechado ou em andamento, como em `agregar`. As linhas
por categoria do grupo continuam na lista; por isso a soma das linhas pode diferir do total.
