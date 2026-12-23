- MCP e Pergunte: nova ferramenta somente leitura `automacao_simular` (AUT-03), ensaio (dry-run) de uma
  alteração nas regras de automação sobre uma janela histórica de lançamentos. Roda o conjunto atual
  (baseline) e o candidato em cópias independentes do mesmo estado de entrada e compara o estado FINAL,
  não só o match da regra nova. `add` exige `definition`; `replace`/`disable` exigem `ruleId` existente.
  As condições usam o avaliador puro já existente e as ações `set` suportadas (categoria, favorecido,
  notas e conta) são aplicadas na ordem real do motor do Actual 26.12.0 (`pre` → regular → `post`,
  pontuação das condições e id). Operador, campo ou ação fora do subconjunto é recusado na entrada; regra
  existente não suportada fica `inconclusive` e o lançamento `partial`, nunca aplicado pela metade.
  Expressão regular (`matches`) nunca é executada: na regra candidata é recusada na entrada e, em regra
  existente, deixa a condição `inconclusive` com o lançamento `partial`.
  `inputMode: original_snapshot` usa o estado de entrada do trace (`inputState` ou `antes_json` da
  primeira etapa); sem snapshot cai para o estado atual e declara a contagem e o viés em `meta`, ficando
  `partial` quando não há nenhum. A saída traz fingerprints das regras, contagens, `impactByField`,
  `categoryTransitions`, volume por moeda, exemplos com `overrides`/`reasonCodes` e
  `regressionCandidates`/`potentialConflicts` rotulados como simulados; só o override que atinge a regra
  candidata entra em `potentialConflicts`. Limites de 10.000 lançamentos e ~10 s por chamada, com o
  orçamento conferido a cada lançamento e corte determinístico por lote em `truncated`, mais cursor
  assinado que retoma sem perder nem contar duas vezes. Nada é gravado e nenhuma IA é chamada.
