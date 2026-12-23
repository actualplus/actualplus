# Ferramenta: automacao_simular

| Ferramenta | O que devolve |
|---|---|
| `automacao_simular` | Ensaio (dry-run) de uma alteração nas regras de automação sobre uma janela de lançamentos: o estado final com o conjunto atual (baseline) e com o conjunto alterado (candidato) |

- `de`/`ate` delimitam a janela; `accountIds` e `transactionIds` estreitam o
  perímetro. O ensaio roda o conjunto atual e o candidato em **cópias
  independentes do mesmo estado de entrada** e compara o estado **final** de cada
  lançamento, não só o match da regra nova.
- `candidate.operation`:
  - `add` exige `definition` (e aceita `ruleId` para nomear a regra nova);
  - `replace` exige `ruleId` existente e `definition`;
  - `disable` exige `ruleId` existente e não aceita `definition`.
- A `definition` usa o formato do Actual (`stage`, `conditionsOp`, `conditions`,
  `actions`). Só o subconjunto que o motor suporta é aceito na entrada: condições
  em `amount`, `account`, `category`, `payee`, `notes` e `imported_payee`, com os
  operadores que o avaliador reproduz; ações `set` em `category`, `payee`, `notes`
  e `account`. Operador, campo ou ação fora dele é recusado com
  `invalid_arguments`. Regra **já existente** com parte não suportada fica
  `inconclusive` e o lançamento `partial`: nunca é aplicada pela metade.
- `imported_payee` aceita `is`, `contains` e `oneOf`. No `oneOf`, como no motor,
  a comparação ignora maiúsculas e preserva espaços, texto nulo vale como vazio e
  os itens vazios ou nulos da lista são descartados: lançamento sem texto nunca
  casa, e lista sem item útil não casa nada. Até 100 itens.
- `amount` aceita em `options` somente `inflow` e `outflow`, com valor booleano,
  nos mesmos operadores. `inflow` rejeita valor negativo; `outflow` rejeita
  positivo e compara o módulo; o zero passa nos dois. Outra opção, ou as duas
  ligadas ao mesmo tempo, segue como `unsupported_condition_options`.
- Expressão regular (`matches`) **não é executada**, porque o motor do JavaScript
  não oferece limite de tempo confiável e um padrão como `(a|aa)+$` bloquearia o
  daemon. Regra candidata com `matches` é recusada na entrada com
  `regex_condition_not_supported`; condição `matches` de regra **já existente**
  fica `inconclusive` com `regex_condition_not_evaluated` e o lançamento fica
  `partial`. A limitação também aparece em `meta.limits.regexConditions`.
- A ordem é a do motor do Actual 26.12.0: `pre` → regra comum (`stage: null`) →
  `post`; dentro da etapa, pontuação das condições (`is`/`isNot` 10,
  `oneOf`/`notOneOf` 9, `isapprox`/`isbetween` 5, `gt`/`gte`/`lt`/`lte` 1,
  `contains`/`matches`/`onBudget`/`offBudget` 0; tudo exato dobra) e o id como
  desempate. Ação que troca o favorecido muda a entrada das regras seguintes, e
  uma regra posterior que altera o mesmo campo decide o resultado final; o
  override aparece em `overrides` e em `potentialConflicts` **somente** quando a
  regra sobrescrita é a candidata (`add`/`replace`). Override entre duas regras
  já existentes não é atribuído à proposta.
- `inputMode`: `original_snapshot` (padrão) usa o estado de entrada do trace
  (`inputState` da execução; na falta, o `antes_json` da primeira etapa). Sem
  snapshot, cai para o estado **atual** do lançamento e declara a limitação em
  `meta` (`inputModeCounts`, `statusReasons` e o risco de viés da categorização
  já feita). Pedido explícito de `original_snapshot` sem nenhum snapshot fica
  `meta.status: partial`. `current_state` usa sempre o estado atual.
- `meta.status` é `complete` ou `partial`; `partial` com
  `historical_input_unavailable`, `historical_input_partial`,
  `inconclusive_rules`, `truncated` ou `time_budget`. Nenhum resultado parcial ou
  truncado é rotulado como total (`meta.complete: false`).
- `meta.ruleSets.inconclusiveBaseline`/`inconclusiveCandidate` listam as regras
  que o adaptador não reproduz por inteiro. Regras nativas do Actual fora do
  motor e a etapa de IA não são executadas nem inferidas: a cobertura fica
  parcial e não há resultado fictício.
- `meta.coverage.rules.baseline` e `candidate` usam como denominador
  `eligibleCount`, o total de regras daquele conjunto. Cada regra na lista
  de inconclusivas conta uma vez, mesmo com vários motivos. `supportedRate`
  é `supportedCount / eligibleCount` (fração de 0 a 1, ou `null` sem regras).
- Cada conjunto em `meta.coverage.rules` traz ainda `scheduleCount`, o número de
  regras de agendamento (ação `link-schedule`), e `nonSchedule`, com os mesmos
  quatro campos calculados só sobre as demais (`supportedRate` é `null` quando
  não sobra nenhuma). O agendamento continua não suportado: quando casa, a regra
  fica inconclusiva e o lançamento `partial`.
- `meta.coverage.transactions` conta comparações completas e parciais na
  página processada (`scope: processed_page`). `completeRate` divide
  `completeCount` por `processedCount` (ou é `null` sem lançamentos
  processados). `eligibleCount` é o total filtrado na janela. Os contadores
  seguem o recorte de cada chamada com cursor, inclusive na última página,
  e incluem linhas fora de `examples`. `truncated` indica que há continuação.
- `byInputMode` distribui essas comparações pela fonte efetiva do estado
  (`originalSnapshot` ou `currentState`). Uma comparação pode ser completa
  mesmo com fallback para o estado atual. `meta.trace.state/reason` indicam
  se a fonte histórica estava disponível, e `meta.status` resume a execução.
- Na fixture local do Actual 26.12.0, `account/onBudget` depende da conta e
  ignora o valor da condição, incluindo quando é omitido, nulo ou preenchido.
  No ensaio, conta ou vínculo com o orçamento desconhecido segue inconclusivo.
  Em `notes` e `imported_payee`, `is` com `''` casa texto vazio ou nulo
  no lançamento. Campo ausente no snapshot continua desconhecido. Valor nulo
  na condição textual e `contains` com texto vazio são inválidos no Actual.
  Opções fora do subconjunto continuam com motivo de suporte próprio.
- Conjuntos com as formas recém-suportadas usam o avaliador `sim-v3`.
  Fingerprints e cursores dos conjuntos sem mudança semântica mantêm a
  compatibilidade com `sim-v2`.
- Conjuntos com `imported_payee` `oneOf` ou `amount` com `inflow`/`outflow` usam
  `sim-v4`; os demais mantêm a versão, o fingerprint e o cursor que já tinham.
  Quando baseline e candidato diferem, `engineVersion` é a mais nova.
- Saída: `baselineFingerprint`/`candidateFingerprint` (hash estável das regras),
  `engineVersion`, `eligibleCount`, `processedCount`, `truncated`, `matchCount`,
  `changedCount`, `resolvedUncategorizedCount`, `newlyUncategorizedCount`,
  `impactByField`, `categoryTransitions` (de → para, contagem e volume por
  moeda), `volumeByCurrency`, `regressionCandidates` e `potentialConflicts`.
  Regressões e conflitos são **simulados**: apontam uma mudança de campo para
  revisão, não afirmam que a categoria proposta está certa.
- `examples` traz, por lançamento, `baselineState`, `candidateState`,
  `changedFields`, `matchedRules`, `overrides` e `reasonCodes`.
  `reasonCodes` inclui `not_a_correctness_verdict` em toda linha.
- Limites: 10.000 lançamentos e ~10 s por chamada (constantes do módulo), com o
  orçamento conferido a cada lançamento dentro do lote. Ao exceder,
  `truncated: true`, corte determinístico por data e id e `nextCursor` assinado
  continua sem job persistente; o lote interrompido não entra no agregado e é
  retomado inteiro na página seguinte, sem perder nem contar duas vezes.
  `maxTransactions` controla o lote por chamada e `sampleLimit` o número de
  exemplos.
- `position` é aceito no contrato, mas não altera a ordem do motor: o Actual
  ordena por etapa, pontuação e id (`meta.candidate.positionIgnored` avisa).
- Somente leitura de verdade: nenhuma escrita no banco, no orçamento, em arquivo
  ou na rede; nenhuma automação é disparada e nenhuma IA é chamada.
