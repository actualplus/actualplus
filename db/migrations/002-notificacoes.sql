-- Histórico do sino: um evento por linha, com leitura e resolução em colunas
-- (lib/notification-history.js). `importacoes_legado` marca o JSON importado
-- uma única vez, para o documento antigo não voltar por cima de uma poda.
CREATE TABLE importacoes_legado (
  nome         TEXT PRIMARY KEY,
  importado_em TEXT NOT NULL
) STRICT;

CREATE TABLE notificacoes (
  id            TEXT PRIMARY KEY,
  chave         TEXT NOT NULL,
  tipo          TEXT NOT NULL,
  tom           TEXT NOT NULL,
  titulo        TEXT NOT NULL,
  detalhe       TEXT NOT NULL DEFAULT '',
  href          TEXT,
  canais        TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(canais)),
  criado_em     TEXT NOT NULL,
  atualizado_em TEXT NOT NULL,
  visto_em      TEXT NOT NULL,
  resolvido_em  TEXT,
  lido_em       TEXT
) STRICT;

CREATE INDEX idx_notificacoes_chave ON notificacoes(chave);
CREATE INDEX idx_notificacoes_criado ON notificacoes(criado_em);
CREATE INDEX idx_notificacoes_visto ON notificacoes(visto_em);
CREATE INDEX idx_notificacoes_lido ON notificacoes(lido_em);
