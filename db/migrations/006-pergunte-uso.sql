-- Consumo mensal do Pergunte: uma linha por mês, sem reescrever o mês inteiro
-- em JSON a cada pergunta (daemon/pergunte-service.js).
CREATE TABLE pergunte_uso (
  mes       TEXT PRIMARY KEY,
  perguntas INTEGER NOT NULL,
  tokens_in INTEGER NOT NULL,
  tokens_out INTEGER NOT NULL
) STRICT;
