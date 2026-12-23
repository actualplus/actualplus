-- Chamadas reais da categorização por IA (AUT-04), uma linha por chamada/lote.
--
-- Uma chamada do provedor pode classificar VÁRIOS lançamentos: o uso (tokens) e o
-- custo informados pelo provedor ficam aqui, uma única vez, e nunca são copiados
-- para a etapa de cada lançamento. `automacao_etapas` liga cada lançamento à
-- chamada (`ia_chamada_id`) e diz se a categoria veio do provedor (`provider`) ou
-- do cache de sugestões (`cache`); `ia_modelo`/`ia_versao_prompt` guardam só os
-- identificadores observados, inclusive no hit de cache, cuja chamada original
-- pode já ter saído da retenção.
--
-- `tokens_entrada`/`tokens_saida` NULL significam "o provedor não informou";
-- zero é um zero informado. O custo só existe quando o provedor informa valor e
-- moeda — não há estimativa por tabela de preço nesta entrega.
--
-- A retenção é a mesma trilha fiscal do trace (`actual/retencao-auditoria.js`).
CREATE TABLE automacao_ia_chamadas (
  id               TEXT PRIMARY KEY,
  orcamento        TEXT NOT NULL,
  lote_id          TEXT NOT NULL,
  iniciada_em      TEXT NOT NULL,
  terminada_em     TEXT,
  provedor         TEXT,
  modelo           TEXT,
  versao_prompt    TEXT,
  estado           TEXT NOT NULL CHECK (estado IN ('ok', 'partial', 'failed')),
  motivo           TEXT,
  latencia_ms      INTEGER CHECK (latencia_ms IS NULL OR latencia_ms >= 0),
  tokens_entrada   INTEGER CHECK (tokens_entrada IS NULL OR tokens_entrada >= 0),
  tokens_saida     INTEGER CHECK (tokens_saida IS NULL OR tokens_saida >= 0),
  custo_valor      REAL CHECK (custo_valor IS NULL OR custo_valor >= 0),
  custo_moeda      TEXT,
  custo_fonte      TEXT,
  criado_em        TEXT NOT NULL
) STRICT;

CREATE INDEX idx_automacao_ia_chamadas_iniciada
  ON automacao_ia_chamadas(orcamento, iniciada_em);

ALTER TABLE automacao_etapas ADD COLUMN ia_chamada_id TEXT;
ALTER TABLE automacao_etapas ADD COLUMN ia_origem TEXT
  CHECK (ia_origem IS NULL OR ia_origem IN ('provider', 'cache'));
ALTER TABLE automacao_etapas ADD COLUMN ia_modelo TEXT;
ALTER TABLE automacao_etapas ADD COLUMN ia_versao_prompt TEXT;
