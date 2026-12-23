-- Execuções e itens da coleta Open Finance (AUD-03).
--
-- Só cria tabelas: nenhuma tabela existente é alterada. A trilha responde
-- "o que a coleta viu e importou" para a futura consulta de completude:
--   * `execucoes_coleta` é o cabeçalho de um gatilho (tick, manual, conta,
--     extrato) com estado agregado e totais por desfecho;
--   * `itens_coleta` guarda o desfecho exclusivo de cada item/conta, a janela
--     consultada, a paginação e as contagens da importação.
--
-- O item/conexão é referência opaca (UUID do provedor ou id local da conta),
-- nunca credencial. `erro_mensagem` é sanitizada pelo store antes de gravar.
-- `chave_idempotencia` é UNIQUE: repetir a mesma execução/item devolve a linha
-- existente em vez de duplicar a trilha.
CREATE TABLE execucoes_coleta (
  id             TEXT PRIMARY KEY,
  orcamento      TEXT NOT NULL,
  gatilho        TEXT NOT NULL CHECK (gatilho IN ('tick', 'manual', 'conta', 'extrato')),
  iniciada_em    TEXT NOT NULL,
  terminada_em   TEXT,
  estado         TEXT NOT NULL CHECK (estado IN ('running', 'ok', 'partial', 'failed')),
  total_itens    INTEGER NOT NULL DEFAULT 0 CHECK (total_itens >= 0),
  total_ok       INTEGER NOT NULL DEFAULT 0 CHECK (total_ok >= 0),
  total_empty    INTEGER NOT NULL DEFAULT 0 CHECK (total_empty >= 0),
  total_partial  INTEGER NOT NULL DEFAULT 0 CHECK (total_partial >= 0),
  total_failed   INTEGER NOT NULL DEFAULT 0 CHECK (total_failed >= 0),
  total_skipped  INTEGER NOT NULL DEFAULT 0 CHECK (total_skipped >= 0),
  recebidos      INTEGER NOT NULL DEFAULT 0 CHECK (recebidos >= 0),
  importados     INTEGER NOT NULL DEFAULT 0 CHECK (importados >= 0),
  fundidos       INTEGER NOT NULL DEFAULT 0 CHECK (fundidos >= 0),
  ignorados      INTEGER NOT NULL DEFAULT 0 CHECK (ignorados >= 0)
) STRICT;

CREATE TABLE itens_coleta (
  id                 TEXT PRIMARY KEY,
  execucao_id        TEXT NOT NULL REFERENCES execucoes_coleta(id),
  orcamento          TEXT NOT NULL,
  item_id            TEXT,
  conta_id           TEXT,
  janela_de          TEXT,
  janela_ate         TEXT,
  paginas            INTEGER CHECK (paginas IS NULL OR paginas >= 0),
  completo           INTEGER CHECK (completo IS NULL OR completo IN (0, 1)),
  recebidos          INTEGER NOT NULL DEFAULT 0 CHECK (recebidos >= 0),
  importados         INTEGER CHECK (importados IS NULL OR importados >= 0),
  fundidos           INTEGER CHECK (fundidos IS NULL OR fundidos >= 0),
  ignorados          INTEGER CHECK (ignorados IS NULL OR ignorados >= 0),
  desfecho           TEXT NOT NULL CHECK (desfecho IN ('ok', 'empty', 'partial', 'failed', 'skipped')),
  erro_codigo        TEXT,
  erro_mensagem      TEXT,
  chave_idempotencia TEXT NOT NULL UNIQUE,
  criado_em          TEXT NOT NULL
) STRICT;

CREATE INDEX idx_itens_coleta_execucao ON itens_coleta(execucao_id, criado_em);
CREATE INDEX idx_execucoes_coleta_orcamento ON execucoes_coleta(orcamento, iniciada_em);
