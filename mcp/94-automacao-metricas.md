# Ferramenta: automacao_metricas

| Ferramenta | O que devolve |
|---|---|
| `automacao_metricas` | Métricas de execução **real** das automações no período, por regra, etapa ou revisão, a partir do trace observado |

- `de` e `ate` (YYYY-MM-DD) delimitam a janela; `ruleIds` restringe as regras,
  `groupBy` escolhe `rule` (padrão), `stage` ou `revision`, e `includeInactive`
  (padrão `true`) inclui a regra cadastrada que não foi usada na janela. O
  filtro de `ruleIds` age sobre as etapas antes de agregar: no agrupamento por
  `stage`, contagens e resumo refletem só as regras pedidas. Também vale para
  `potentialConflicts`: só aparece conflito que envolve ao menos uma regra
  pedida, e as demais atribuições participantes ficam para explicá-lo.
- A fonte é só o trace já gravado (`automacao_execucoes`/`automacao_etapas`) e a
  trilha do razão. Nada é reexecutado ou estimado: `meta.source` é sempre
  `observed` e `meta.replay` é sempre `false`.
- Cada linha traz `key`, `ruleId`, `stage`, `ruleRevision`,
  `evaluationCount`, `matchCount`, `appliedCount`, `noOpCount`,
  `overrideCount`, `reviewedCount`, `manualCorrectionCount`,
  `lastEvaluatedAt`, `lastMatchedAt`, `lastAppliedAt`,
  `distinctTransactionCount`, `volumeByCurrency` e `coverageState`.
- Contagens são por **evento** (etapa observada). `appliedCount` exige mudança
  real de campo (`depois` diferente de `antes`); `noOpCount` é o match sem
  mudança; `overrideCount` só conta etapa **posterior da mesma execução** que
  altera o **mesmo campo** atribuído pela regra. Etapa `unavailable` ou
  `inconclusive` **não é avaliação**: não entra em `evaluationCount`,
  `matchCount` nem nas taxas, e o grupo só com esse marcador fica `unavailable`
  com as taxas `null` — ele não vira um não-match inventado.
- `reviewedCount` e `manualCorrectionCount` vêm só de evento humano observado
  no razão (ator `user`, confirmado) **depois** da execução. Correção é o evento
  que mudou um campo atribuído pela regra; sem evento observável, a execução
  não conta como revisada. Se a trilha do razão não estiver disponível, os dois
  campos vêm `null` com motivo em `rateReasons`. Quando o período começa antes
  da captura/retenção, a execução encerrada antes do piso fica fora dos dois
  campos e do denominador de `correctionRate`, porque as correções dela podem
  ter caído fora da trilha; `meta.coverage.corrections` fica `partial` com o
  motivo em `correctionsReason`.
- As taxas são frações (0,4 = 40%): `matchRate = matchCount/evaluationCount`,
  `applicationRate = appliedCount/matchCount` e
  `correctionRate = manualCorrectionCount/reviewedCount`. Denominador zero
  devolve `null` com o motivo em `rateReasons` — nunca 0 nem 100%.
- `volumeByCurrency` conta **transações distintas** por moeda. Um lançamento
  pode aparecer em várias regras; o `summary` conta cada lançamento uma vez e
  não soma os volumes das regras entre si (`summary.note` repete a regra).
- `coverageState`:
  - `complete`/`partial` quando a regra foi observada (parcial se a janela
    começa antes do primeiro trace ou há execução `partial`/`failed`);
  - `not_observed` para regra cadastrada sem avaliação com cobertura
    incompleta;
  - `never_used` só com cobertura completa e sem marcador de regra nativa na
    janela;
  - `unavailable` para regra nativa do Actual sem hook (`regra_nativa_sem_hook`),
    para regra adotada que o motor nativo executou sem expor qual foi, ou quando
    o trace não pôde ser lido.
- Regra apagada continua listada pela revisão histórica do trace. Regras
  cadastradas sem uso aparecem pelo catálogo atual.
- `potentialConflicts` só traz conflito **confirmado**: duas ações com valores
  diferentes observadas sobre o mesmo campo na mesma execução. O retrato
  inicial da importação (etapa sem estado `antes`) e etapas `not_applicable`
  não contam como atribuição; `potentialRedundancies` vem vazio com
  `state: not_implemented` (não há análise estática nesta entrega) e nunca
  sugere excluir regra por baixo uso.
- `meta.coverage` publica o início do trace, a janela, as execuções
  `partial`/`failed` e o estado da trilha de correções (`corrections`: `ok`,
  `partial` ou `unavailable`, com o motivo em `correctionsReason` quando não é
  `ok`). A leitura não grava, não migra e não acessa a rede. Pagina com
  `nextCursor` (1 a 50 grupos).
