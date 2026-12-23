-- Sessões HTTP do painel: hash do token, janela deslizante e expiração em
-- coluna indexada (daemon/session.js).
CREATE TABLE sessoes (
  chave       TEXT PRIMARY KEY,
  criada_em   INTEGER NOT NULL,
  renovada_em INTEGER NOT NULL,
  expira_em   INTEGER NOT NULL,
  epoca       TEXT NOT NULL
) STRICT;

CREATE INDEX idx_sessoes_expira ON sessoes(expira_em);
