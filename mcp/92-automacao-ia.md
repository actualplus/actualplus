# Ferramenta: automacao_ia

| Ferramenta | O que devolve |
|---|---|
| `automacao_ia` | Diagnóstico **observado** da categorização por IA: chamadas reais, hits de cache, etapas por lançamento, uso/custo informados, taxa de correção e cobertura |

- `de` e `ate` (YYYY-MM-DD) delimitam a janela. `modelIds`, `promptVersions` e
  `transactionId` filtram. `groupBy` escolhe `model` (padrão), `promptVersion`,
  `category` ou `day`.
- A fonte é o que já foi gravado: chamadas em `automacao_ia_chamadas`, etapas
  `categorizacao_ia` do trace (`automacao_execucoes`/`automacao_etapas`) e a
  trilha do razão para revisão humana. Nada é reexecutado, recategorizado ou
  estimado: `meta.source` é sempre `observed` e `meta.replay` é sempre `false`.
  A leitura não grava, não chama o provedor e não acessa a rede.
- `rows` é o detalhe paginado por etapa observada: `key`, `groupKey`, `groupBy`,
  dimensão do agrupamento (`modelId`, `promptVersion`, `categoryId`, `day`),
  `transactionId`, `executionId`, `startedAt`, `origem` (`provider`, `cache` ou
  `null` quando o histórico é anterior à captura ou quando o provedor não
  respondeu e não havia cache), `callId`, `linkState`, `applied`, `skipped`,
  `failed`, `reviewed`, `corrected`, `reviewReason` e a cobertura daquela etapa.
  `linkState` distingue o vínculo: `in_window` (chamada gravada na janela),
  `outside_window` (chamada existe no histórico, mas fora da janela consultada;
  não entra no uso, custo, latência nem totais) e `missing` (identificador sem
  linha, nunca gravado ou expurgado). O identificador emitido
  pelo produtor é o mesmo gravado na chamada, na etapa e no cache: a consulta
  por lançamento e por grupo mantém o uso e o custo do lote. A etapa sem
  resposta continua observada com o motivo e o `callId` da chamada da
  tentativa, como `failed`/`skipped` + `inconclusive`, nunca como classificação
  aplicada. A falha do provedor fecha só os lançamentos enviados na chamada que
  falhou; o hit de cache não participa dela e preserva o próprio estado e
  motivo (por exemplo `skipped` com `auto_categorizacao_desligada`). Backoff
  total e configuração inválida falham antes de qualquer POST: a etapa fica
  com motivo (`LLM_EM_BACKOFF` ou o código sanitizado), sem `callId`, e não
  criam linha de chamada.
- `summary.groups` agrega a mesma janela por dimensão (sem paginação) e
  `summary` publica os totais:
  - `callCount` são chamadas reais ligadas às etapas (uma linha por
    chamada/lote). Uma chamada lógica por lote existe quando ao menos um POST
    de classificação foi iniciado; retry, modelo alternativo e provedor de
    reserva continuam a mesma chamada, e o desfecho/uso/custo publicados são os
    da resposta selecionada. HTTP, timeout e erro de rede após o envio contam;
    bloqueio antes do envio não. `linkedCallCount` conta todo `callId`
    referenciado, inclusive o hit de cache: é vínculo, não chamada nova.
    `cacheHitCount` são etapas respondidas pelo
    cache e `observedCount` são etapas observadas. O hit de cache aponta a
    chamada original e não soma chamada, uso nem custo;
  - grupos por `model` e `promptVersion` somam as chamadas observadas no
    período pelos metadados da própria chamada — inclusive a chamada da tela
    sem etapa de aplicação ou referida apenas por cache. Cada `chamadaId`
    entra uma vez, mesmo com dois hits; a chamada antiga fora da janela não é
    reconstruída nem soma consumo. A cobertura do grupo considera as etapas e
    as chamadas atribuídas: chamada incompleta (`estado` diferente de `ok`),
    inclusive sem etapa, deixa o grupo `partial` com
    `chamadas_incompletas_na_janela`; metadados incompletos, vínculo ausente e
    execução ou chamada de etapa incompleta mantêm a precedência anterior;
  - `transactionCount` conta lançamentos distintos; `appliedCount`,
    `skippedCount` e `failedCount` contam etapas;
  - `tokensIn`/`tokensOut` somam chamadas distintas. Token **zero informado**
    continua zero; ausência fica `null` em `tokenCoverage` e nunca vira zero. A
    cobertura só é `complete` quando entrada e saída são informadas em cada
    chamada aplicável; se qualquer campo falta em alguma chamada, a cobertura
    fica `partial` com motivo `tokens_parciais` e `tokenCoverage.input`/
    `tokenCoverage.output` publicam a cobertura separada de cada lado
    (`complete`, `partial` ou `unavailable`, com `reportedCalls` e `calls`).
  - `latency` traz `p50`, `p90`, `p95`, `sample` e `method: nearest_rank`
    (percentil por posto mais próximo). Sem latência observada, `null`;
  - `costByCurrency` separa por moeda e fonte, só com valor e moeda informados
    pelo provedor. Não há tabela de preço nesta entrega, então nada é estimado;
  - `reviewed`/`corrected` por etapa exigem evento `user` confirmado, de
    categoria, com antes/depois conhecidos, **depois** do fim da execução e
    **antes** da próxima categorização do mesmo lançamento — inclusive quando
    essa recategorização acontece depois de `ate`. Só o instante dela é usado
    como limite: a execução posterior não entra em `rows`, `summary`,
    `summary.groups`, cursor, chamadas, uso nem custo. Edição de nota e
    aprovação silenciosa não comprovam revisão de categoria. Fora do intervalo
    integralmente observável (janela anterior à captura ou ao piso de retenção)
    os campos ficam `null` com `reviewReason: revisao_fora_da_cobertura`; uma
    mudança comprovada nessa janela ainda conta. `false` só significa ausência
    de evento no intervalo coberto;
  - `correctionRate = manualCorrectionCount/reviewedCount` quando toda aplicação
    tem cobertura. Em janela mista, `reviewedObservedCount` e
    `manualCorrectionObservedCount` publicam o comprovado, `unknownReviewCount`
    publica o desconhecido, `reviewedCount`/`manualCorrectionCount` ficam `null`
    (total exato sem cobertura) e a taxa usa só os casos comprovados. Sem
    trilha do razão, todos os contadores ficam `null` e a taxa fica `null` com
    `rateReason: revisao_nao_observada`; denominador zero devolve `null` com
    `sem_revisao`. Nunca 0 nem 100% por suposição.
- Uso e custo pertencem à chamada: um lote que classificou vários lançamentos
  conta **uma vez** no resumo e nos grupos. Em agrupamento por `category` ou
  `day`, uma chamada compartilhada por mais de um grupo publica uso, custo e
  latência `null` com motivo `lote_compartilhado` — a soma das linhas não é o
  total do resumo (`summary.groupsNote`).
- `coverage` publica `state` (`complete`, `partial`, `empty` ou `unavailable`),
  `reason`, `captureStart`, etapas com e sem origem, chamadas com uso/custo,
  `referencedCallCount` (todo `callId` referenciado, inclusive cache),
  `callsOutsideWindow` e `missingCallCount`, estado da trilha de correções,
  `reviewCoverage` (com `observed` e `unknown`
  de revisão) e execuções parciais/falhas. Janela anterior ao
  início da captura (`janela_anterior_ao_inicio_da_captura`), etapa sem
  metadados (`metadados_ia_incompletos`, inclusive quando o provedor não
  respondeu), chamada referenciada sem linha (`chamada_ausente`, cobrindo
  provedor e cache) e execução/chamada incompleta ficam `partial`; sem evidência
  alguma fica `empty` com `sem_evidencia_ia`. Chamada que existe no histórico
  mas está fora da janela não é ausência: o vínculo é legítimo, fica
  `outside_window` e não acrescenta uso, custo nem latência à janela.
- Só identificadores sanitizados entram no trace: modelo, versão do prompt
  (hash do arquivo), proveniência, latência, tokens e custo informados. Prompt,
  texto do lançamento, segredo, identidade pessoal e resposta bruta nunca são
  gravados. A retenção é a mesma trilha fiscal do trace, nas duas tabelas.
- Histórico anterior à captura, metadados ausentes e evidência insuficiente
  aparecem como `unavailable`/`partial`, nunca como zero. Pagina com
  `nextCursor` (1 a 50 observações) preso ao orçamento, à janela, aos filtros e
  ao agrupamento.
