# Ferramenta: diagnostico_agendamentos

| Ferramenta | O que devolve |
|---|---|
| `diagnostico_agendamentos` | Diagnóstico de quitação e histórico de ocorrências por agendamento: `view=resumo` (definição atual e diagnóstico) ou `view=ocorrencias` (um vencimento por linha, com os lançamentos vinculados, a cobertura e os não atribuídos) |

- É o observado nos lançamentos vinculados. `desconhecida` não é falta de pagamento, e nenhum
  agendamento deve ser dado como cancelado só por falta de movimento.
- A taxa (`settlement.rate`) só vale junto do denominador (`eligible`), dos excluídos e da
  cobertura. `null` vem com o motivo; não é zero.
- `currentDefinition` é a configuração atual e não prova o passado.
- Lançamento com data posterior a hoje aparece como `futurePayment`: fica fora da taxa
  (`pagamento-futuro`), do atraso, do valor pago e da última evidência.
- Dinheiro em decimal com sinal, sempre com a moeda ao lado; BRL e USD não se somam.
- `from`/`to` até 24 meses (padrão: os 12 meses até hoje); concluídos só com `includeCompleted`.
- O calendário é o do SDK quando o orçamento já está aberto no servidor; senão, o cálculo local.
  A consulta não conecta, não sincroniza e não grava.
- `dateSource` (em cada linha de `resumo` e no topo de `ocorrencias`) diz de onde vieram as datas:
  `sdk`, `local`, `data-unica` (sem recorrência, não depende do SDK) ou `null` (sem calendário).
- Com `calendario-indisponivel` na cobertura, a resposta traz `calendarWarning`: as contagens não
  descrevem o agendamento, e a mesma consulta pode responder com o orçamento aberto.
- `resumo` pagina de 25 em 25. Se a fonte do calendário mudar entre páginas, o cursor é recusado
  (`invalid_cursor`); refaça a consulta sem cursor.
