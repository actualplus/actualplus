- MCP e Pergunte: nova ferramenta somente leitura `automacao_metricas`, métricas de execução real das
  automações por regra, etapa (`stage`) ou revisão (`revision`), lidas do trace observado e da trilha do
  razão: avaliações por evento, matches, aplicações, no-ops, overrides, revisão humana e volume por
  transação distinta e moeda. As taxas `matchRate`, `applicationRate` e `correctionRate` vêm como fração e
  ficam `null` com motivo quando o denominador é zero — nunca 0 nem 100%. Etapa `unavailable`/`inconclusive`
  não é avaliação: fica fora de `evaluationCount`/`matchCount` e das taxas, e o grupo só com esse marcador
  fica `unavailable`. Regra sem uso fica `not_observed` enquanto a cobertura do trace não cobre a janela e
  `never_used` só com cobertura completa e sem marcador de regra nativa; regra apagada continua pela
  revisão histórica e regra nativa sem hook fica `unavailable`. Correções humanas seguem o piso da trilha
  do razão: execução antes da captura/retenção fica fora do denominador e `meta.coverage.corrections` fica
  `partial` com motivo. O resumo não
  soma volumes entre regras, `potentialConflicts` só publica conflito confirmado na mesma execução e
  `potentialRedundancies` fica vazio com `state: not_implemented`. `ruleIds` filtra as etapas antes da
  agregação (inclusive por etapa e revisão) e os conflitos: só aparece conflito que envolve ao menos
  uma regra pedida, mantendo as demais atribuições participantes. O retrato inicial da importação e
  etapas `not_applicable` não contam como atribuição em conflito. Sem replay, sem escrita e sem rede.
