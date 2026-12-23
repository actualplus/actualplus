- MCP: `historico_saldo` devolve o saldo de cada conta ao fim de uma data ou série por período
  (dia, semana ou mês), na moeda nativa e sem converter USD; `fluxo_caixa_diario` projeta o saldo
  dia a dia das contas on-budget em BRL até o próximo salário, com menor saldo, primeiro dia
  negativo e as ocorrências da mesma fonte de `agendamentos` (atrasadas no dia de hoje).
