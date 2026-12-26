# Ferramenta: recorrentes_evidencia

| Ferramenta | O que devolve |
|---|---|
| `recorrentes_evidencia` | Uma linha por série mensal detectada, ativa ou parada: identidade, janela, frequência, valores, reajuste, lançamentos e relação com os agendamentos |

- O detector vê só despesa mensal em BRL, em conta do orçamento, sem transferência e sem compra parcelada
  identificada pelo banco: ao menos 3
  cobranças com 25 a 35 dias entre elas, numa janela de 400 dias. Série parada há mais de 120
  dias deixa de aparecer.
- `seriesId` se mantém enquanto uma série só do favorecido naquela faixa de valor cresce, mesmo
  que o começo saia da janela. Não sirva como chave permanente em caso nenhum: muda se
  lançamentos antigos forem apagados ou alterados e ao renomear o favorecido, e pode mudar com
  cobranças avulsas no mesmo favorecido. Com duas ou mais séries de valores próximos, o ID não se
  repete numa resposta, mas também pode mudar com o tempo.
- `scheduleRelation.type` considera só agendamentos ativos: `vinculado` (vínculo observado nos
  lançamentos, com quantos têm), `candidato` (mesmo favorecido e conta, valor na faixa de ±12% do
  último), `ambiguo` (mais de um, todos listados) ou `nenhum`. Candidato é hipótese a revisar, não
  vínculo nem duplicidade.
- Agendamento sem conta configurada nunca é candidato.
- `scheduleRelation.otherCandidates`: com vínculo a um ativo, os outros ativos compatíveis (mesmos
  critérios e formato de um candidato). É hipótese a revisar, não duplicidade confirmada; não muda
  `type` nem `scheduleId`. Sem vínculo com ativo, é lista vazia.
- `scheduleRelation.history` lista os vínculos com agendamento concluído (ou de estado
  desconhecido), com ID e contagem; `missingScheduleCharges` conta os lançamentos vinculados a
  agendamento que não existe mais. Nenhum dos dois define cobertura, ambiguidade ou valor.
- Em `priceChange`, `from` e `to` são negativos e `ratio` é positivo quando a despesa sobe.
- `reviewPoints`: `sem-agendamento`, `valor-configurado-difere` (só valor fixo, sem split),
  `mais-de-um-agendamento` e `serie-parada-com-agendamento-ativo`. Série parada não significa
  cancelamento. `sem-agendamento` não sai quando há vínculo com agendamento existente de estado
  desconhecido (`status: null`); vínculo com concluído ou inexistente não o impede.
- Conta, categoria ou favorecido que variam dentro da série saem `null`, listados em `varies`.
- `charges` traz os 12 lançamentos mais recentes; `chargeCount` é o total.
- `unmatchedActiveSchedules` conta os agendamentos ativos que nenhuma série alcança. Receitas,
  transferências, USD, parcelas e periodicidade não mensal ficam fora: não é sinal de obsoletos.
- Dinheiro em decimal com sinal. Só leitura; pagina de 20 em 20.
