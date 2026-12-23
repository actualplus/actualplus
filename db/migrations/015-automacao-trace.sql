-- Trace das automações aplicadas a um lançamento (AUT-01).
--
-- Duas tabelas, sempre no mesmo banco local: `automacao_execucoes` é o cabeçalho
-- de UMA observação do pipeline para UM lançamento (gatilho, versão, estado
-- minimizado antes/depois e etapas esperadas) e `automacao_etapas` guarda o que
-- foi de fato observado, em ordem. Uma etapa `unavailable`/`inconclusive` diz
-- que o motor não expôs a avaliação — nunca que a regra foi a vencedora.
--
-- `estado_entrada_json`/`estado_final_json` guardam só campos minimizados do
-- lançamento. `etapas_esperadas_json` separa etapa que não ocorreu de etapa
-- cuja observação se perdeu: a diferença vira `missingSteps` na consulta.
-- A retenção é a mesma trilha fiscal dos eventos do razão (ver
-- `actual/retencao-auditoria.js`); o expurgo apaga as etapas antes do cabeçalho.
CREATE TABLE automacao_execucoes (
  id                    TEXT PRIMARY KEY,
  orcamento             TEXT NOT NULL,
  lancamento_id         TEXT NOT NULL,
  gatilho               TEXT NOT NULL CHECK (gatilho IN ('tick', 'manual', 'conta', 'extrato', 'reprocessamento')),
  iniciada_em           TEXT NOT NULL,
  terminada_em          TEXT,
  versao_pipeline       TEXT NOT NULL,
  estado                TEXT NOT NULL CHECK (estado IN ('running', 'ok', 'partial', 'failed')),
  estado_entrada_json   TEXT CHECK (estado_entrada_json IS NULL OR json_valid(estado_entrada_json)),
  estado_final_json     TEXT CHECK (estado_final_json IS NULL OR json_valid(estado_final_json)),
  etapas_esperadas_json TEXT NOT NULL CHECK (json_valid(etapas_esperadas_json)),
  execucao_coleta_id    TEXT,
  criado_em             TEXT NOT NULL
) STRICT;

CREATE INDEX idx_automacao_execucoes_lancamento
  ON automacao_execucoes(orcamento, lancamento_id, iniciada_em);
CREATE INDEX idx_automacao_execucoes_iniciada ON automacao_execucoes(iniciada_em);

CREATE TABLE automacao_etapas (
  execucao_id    TEXT NOT NULL REFERENCES automacao_execucoes(id) ON DELETE CASCADE,
  sequencia      INTEGER NOT NULL CHECK (sequencia >= 1),
  etapa          TEXT NOT NULL CHECK (etapa IN ('importacao', 'regra_gerenciada', 'categorizacao_ia')),
  estado         TEXT NOT NULL CHECK (estado IN ('executed', 'skipped', 'failed', 'unavailable')),
  regra_id       TEXT,
  regra_revisao  TEXT,
  avaliacao      TEXT NOT NULL CHECK (avaliacao IN ('matched', 'not_matched', 'inconclusive', 'not_applicable')),
  antes_json     TEXT CHECK (antes_json IS NULL OR json_valid(antes_json)),
  depois_json    TEXT CHECK (depois_json IS NULL OR json_valid(depois_json)),
  motivos_json   TEXT NOT NULL CHECK (json_valid(motivos_json)),
  latencia_ms    INTEGER CHECK (latencia_ms IS NULL OR latencia_ms >= 0),
  evidencia_ref  TEXT,
  proveniencia   TEXT NOT NULL,
  PRIMARY KEY (execucao_id, sequencia)
) STRICT;

CREATE INDEX idx_automacao_etapas_execucao ON automacao_etapas(execucao_id, sequencia);
