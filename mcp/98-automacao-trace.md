# Ferramenta: automacao_trace

| Ferramenta | O que devolve |
|---|---|
| `automacao_trace` | O trace real das automações aplicadas a um lançamento: execução, etapas observadas, estado antes/depois minimizado, avaliação, motivos e a revisão da regra no momento da execução |

- `transactionId` é obrigatório. Sem `executionId`, devolve a **última execução
  observada** do lançamento.
- `meta.status`:
  - `unavailable` quando não há histórico (`meta.motivo` diz por quê);
  - `partial` quando alguma etapa esperada não foi observada ou a execução ainda
    está em andamento;
  - `failed` quando a execução registrou falha;
  - `ok` quando todas as etapas esperadas foram observadas.
- `execution` traz `executionId`, `trigger`, `startedAt`, `finishedAt`,
  `pipelineVersion`, `status`, `inputState`, `finalState`, `observedSteps` e
  `missingSteps` (o que o pipeline esperava e não foi observado).
- Cada `step` traz `sequence`, `stage`, `status`
  (`executed`, `skipped`, `failed` ou `unavailable`), `ruleId`, `ruleRevision`,
  `evaluation` (`matched`, `not_matched`, `inconclusive` ou `not_applicable`),
  `before`, `after`, `reasonCodes`, `latencyMs`, `evidenceRef` e `provenance`.
  `before`/`after` só têm os campos alterados (campo ausente, `null` e zero são
  diferentes). `ruleRevision` é a revisão lida na execução: mudar a regra depois
  não reescreve o trace antigo.
- Regra nativa do Actual cujo motor não expõe a avaliação vem
  `unavailable`/`inconclusive`; a regra nunca é atribuída pelo resultado final.
  Quando duas regras alteram o mesmo campo e as duas avaliações são observadas,
  ambas aparecem e `winner`/`execution.winnerRuleId` marcam a última transição
  observada.
- `includeHistory` traz as execuções anteriores do lançamento, paginadas por
  cursor; `limit` vale só para o histórico (1 a 50, padrão 5). O `nextCursor`
  continua preso ao orçamento, ao lançamento e aos filtros.
- `relacionados` aponta as consultas `alteracoes_lancamentos` e
  `lancamento_origem` do mesmo lançamento, quando há trace.
- A leitura é somente leitura e **não reexecuta o pipeline** (sem replay): devolve
  o que foi observado, não uma nova avaliação. `meta.replay` é sempre `false`.
