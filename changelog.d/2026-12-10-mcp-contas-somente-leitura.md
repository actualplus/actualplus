- MCP: as consultas de Contas (saldo, patrimônio e dívidas) passam a rodar num escopo somente leitura: não
  criam nem migram o banco local, não importam JSON legado e não gravam documentos de domínio. O legado ainda é
  lido, sem persistência, e a ausência de dado continua indisponível em vez de virar zero. As fontes expostas ao
  conector deixam de incluir credenciais e operações de IA.
