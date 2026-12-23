-- Registro de acessos do conector MCP: metadados por chamada em vez de um
-- JSON Lines que só cresce (daemon/mcp-log.js).
CREATE TABLE mcp_acessos (
  id           INTEGER PRIMARY KEY,
  em           TEXT NOT NULL,
  cliente      TEXT NOT NULL,
  nome_cliente TEXT NOT NULL DEFAULT '',
  ferramenta   TEXT NOT NULL,
  ok           INTEGER NOT NULL,
  duracao_ms   INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_mcp_acessos_em ON mcp_acessos(em);
