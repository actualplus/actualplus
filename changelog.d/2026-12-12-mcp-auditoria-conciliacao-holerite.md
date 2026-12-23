- MCP: `auditoria_conciliacao` passa a conciliar o líquido dos holerites com os créditos do razão.
  Reutiliza a atribuição individual da conferência da folha, usa a disponibilidade como janela e
  limita os créditos ao corte `asOf`. Empate de candidatos, crédito disputado por duas folhas,
  conta/data sem vínculo e moeda incomparável saem como ambíguos ou candidatos; divergência só é
  confirmada com identidade e comparabilidade suficientes. Janela aberta, fonte indisponível e
  extrato sem cobertura não afirmam ausência. `conciliacao_remuneracao` permanece igual.
