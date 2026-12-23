- MCP e Pergunte: nova ferramenta somente leitura `automacao_ia`, diagnóstico observado da
  categorização por IA por modelo, versão do prompt, categoria ou dia, com detalhe paginado por
  lançamento, resumo e cobertura explícita. Separa chamadas reais (uma linha por chamada/lote),
  hits de cache e etapas `categorizacao_ia`; o uso e o custo pertencem à chamada e não são
  duplicados por lançamento de um lote. Tokens explicitamente zero continuam zero e ausência fica
  `null`; o custo só aparece quando o provedor informa valor e moeda, separado por moeda e fonte,
  sem estimativa. Latência publica p50/p90/p95 por posto mais próximo com amostra. A taxa de
  correção usa só revisão humana confirmada depois da execução e fica `null` com motivo sem trilha
  ou sem denominador. Janela anterior à captura, etapas sem metadados e execuções incompletas ficam
  `partial`; sem evidência fica `empty`. O produtor passou a gravar a chamada real com identificador
  de chamada/lote, modelo e versão do prompt conhecidos, latência, tokens e custo informados, e o
  cache guarda o identificador da chamada original para o hit continuar atribuível sem novo uso.
  Só identificadores sanitizados são retidos (sem prompt, texto do lançamento, segredo, identidade
  pessoal ou resposta bruta), sob a mesma retenção fiscal do trace. A consulta não grava, não chama
  o provedor, não recategoriza e não reexecuta automação.
- O identificador de chamada emitido pelo produtor é a identidade persistida: chamada, etapa e
  cache usam o mesmo `chamadaId`, então a consulta por lançamento e os grupos preservam o uso e o
  custo do lote. Etapa que ficou sem resposta do provedor continua no diagnóstico com estado,
  motivo, proveniência e vínculo com a chamada da tentativa (falha total fica `failed`; omissão
  fica `skipped`/`inconclusive` com `sem_resposta_do_provedor`), nunca como classificação
  aplicada. Reenvio da mesma chamada e hit de cache não duplicam chamadas, uso nem custo.
- Falha do provedor agora fecha só os lançamentos enviados na chamada que falhou: o hit de cache
  com sugestão válida preserva o próprio estado e motivo (por exemplo `skipped` com
  `auto_categorizacao_desligada`), mesmo em lote misto com HTTP 503 nos envios novos e com
  auto-categorização desligada. A cobertura de tokens só é `complete` quando entrada e saída são
  informadas em cada chamada aplicável; somas com campo ausente ficam `partial` com
  `tokens_parciais`, e `tokenCoverage.input`/`output` publicam a cobertura separada de cada lado.
  Zero informado continua zero; soma sem observação continua `null`.
- Chamada lógica passa a existir só depois do primeiro POST de classificação: backoff total e
  configuração inválida preservam a etapa e o motivo, sem `callId` e sem inflar `callCount`.
  Retry, modelo alternativo e provedor de reserva continuam a mesma chamada, e o uso/custo
  publicados são os da resposta selecionada; o hit de cache segue atribuído à chamada original.
- Revisão humana fora da cobertura agora fica `null` (`revisao_fora_da_cobertura`), não `false`.
  O evento precisa ser de categoria, com antes/depois conhecidos, depois da execução e antes da
  próxima categorização do lançamento; edição de nota não conta. Em janela mista o resumo publica
  revisados/corrigidos observados e desconhecidos, deixa os totais exatos nulos e calcula a taxa
  só sobre os casos comprovados.
- Cobertura agora detecta todo `callId` histórico referenciado, inclusive o hit de cache. Chamada
  referenciada sem linha nenhuma — nunca gravada ou expurgada — deixa `coverage`/detalhe/grupo
  `partial` com `chamada_ausente`; chamada que existe no histórico mas está fora da janela é vínculo
  legítimo (`outside_window`) e não soma uso, custo nem latência. `referencedCallCount`,
  `callsOutsideWindow` e `missingCallCount` distinguem vínculo de chamada nova, e
  `linkedCallCount` publica o vínculo sem inflar `callCount`.
- Grupos por modelo e versão do prompt passam a somar as chamadas observadas no período pelos
  metadados da própria chamada, inclusive a chamada da tela sem etapa de aplicação ou referida
  apenas por cache. Cada `chamadaId` entra uma vez, mesmo com dois hits posteriores; a chamada
  antiga fora da janela não é reconstruída nem reaproveita consumo.
- A revisão humana de uma aplicação termina na próxima categorização do lançamento mesmo quando
  ela fica depois de `ate`: a consulta lê só o instante dessa recategorização, por lançamento e
  limitado ao orçamento, sem trazer a execução, a chamada, o uso ou o custo para `rows`, resumo,
  grupos, cursor ou cobertura. Uma correção de julho passa a pertencer à aplicação de julho, e a
  mesma execução de junho devolve o mesmo `reviewed`/`corrected` nas janelas curta e ampliada,
  independentemente de modelo, categoria, grupo, lançamento ou página consultada.
- A cobertura dos grupos de modelo e versão do prompt passa a considerar também
  o estado das chamadas atribuídas: uma chamada incompleta sem etapa de
  aplicação (por exemplo, HTTP 401 na tela de revisão) deixa o grupo `partial`
  com `chamadas_incompletas_na_janela`, enquanto chamada válida sem etapa
  permanece `complete` e os motivos existentes das etapas mantêm precedência.
