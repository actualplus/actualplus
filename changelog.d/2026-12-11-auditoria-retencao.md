- Auditoria: retenção fiscal da trilha (31/12 do ano Y+6 para fato do ano Y) e expurgo em 90 dias dos
  textos diagnósticos, sempre depois do backup diário e só por rotina interna.
- MCP: `alteracoes_lancamentos` publica `retencaoInicio` e usa `fora_da_retencao` quando a janela
  antecede o piso ainda retido, sem confundir com captura não iniciada.
- Auditoria: o piso combinado entre aliases é o corte do expurgo, o `seq` não é reemitido depois de
  apagar todo o histórico e a execução com item ainda retido sobrevive até o item expirar.
