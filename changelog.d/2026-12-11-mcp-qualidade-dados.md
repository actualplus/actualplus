- MCP e Pergunte: nova ferramenta somente leitura `qualidade_dados`, painel de integridade, completude e
  atualização com métricas explicáveis, cobertura medida e índice ponderado versionado (`qdi-1`); score
  nulo quando a cobertura fica abaixo de 80% ou uma métrica crítica aplicável está indisponível, e SLA de
  atualização de 2 dias para conta com Open Finance e 35 dias para conta manual. A importação fica parcial
  quando o período começa antes da captura; transferências usam a janela pedida; e o custo da dívida conta
  juros por split ou correção automática e respeita `accountIds`/`de`/`ate`, ficando parcial quando a fonte
  não cobre o período. A conciliação trata saldo sem fotografia comparável como evidência ausente — sai da
  população e deixa a métrica parcial — e os pares vinculados de transferência entre contas no orçamento e
  fora dele usam o mesmo perímetro das pendências.
