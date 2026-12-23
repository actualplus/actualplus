- MCP: nenhuma consulta do conector tem efeito local ou externo: não cria arquivos auxiliares do SQLite, não grava o
  registro de ocorrências de agendamentos, não abre o orçamento no servidor do Actual nem consulta a Pluggy. Sem o
  orçamento aberto pelo serviço, o que depende dele sai indisponível, e uma falha de leitura deixa de aparecer como
  lista vazia. A mensagem de erro de uma consulta deixa de ir para o log.
