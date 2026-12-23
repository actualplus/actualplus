-- Trilha de auditoria do razão (etapa F0.3 / AUD-01).
--
-- Só cria tabelas: nenhuma tabela existente é alterada. `antes_json` e
-- `depois_json` guardam objetos JSON em que campo ausente e campo null são
-- diferentes (o texto guardado é a própria presença). `seq` é monotônico por
-- banco e serve de chave de paginação keyset junto com `orcamento`.
--
-- `conta_id` é a conta de destino da mutação em lote (o evento identifica o
-- lançamento e a conta). `operacao = 'import'` é a intenção de uma importação
-- antes de o SDK dizer o desfecho: fica 'create'/'update' quando o resultado
-- traz os ids, e continua 'import' (commitada) quando não há ids — desfecho
-- desconhecido, nunca um create presumido. `antes_desconhecido = 1` marca o
-- antes que a fusão da importação sobrescreveu sem cópia: desconhecido não é
-- null silencioso. `estado = 'skipped'` é o no-op da reconciliação (o item
-- casou com uma linha inalterada/já conciliada): não é alteração do razão e
-- fica fora das consultas de alterações.
CREATE TABLE eventos_razao (
  id                 TEXT PRIMARY KEY,
  orcamento          TEXT NOT NULL,
  entidade           TEXT NOT NULL,
  entidade_id        TEXT,
  conta_id           TEXT,
  operacao           TEXT NOT NULL CHECK (operacao IN ('create', 'update', 'delete', 'import')),
  campos_alterados   TEXT NOT NULL CHECK (json_valid(campos_alterados)),
  antes_json         TEXT CHECK (antes_json IS NULL OR json_valid(antes_json)),
  depois_json        TEXT CHECK (depois_json IS NULL OR json_valid(depois_json)),
  antes_desconhecido INTEGER NOT NULL DEFAULT 0 CHECK (antes_desconhecido IN (0, 1)),
  ator               TEXT NOT NULL CHECK (ator IN ('system', 'import', 'rule', 'ai', 'user', 'unknown')),
  proveniencia       TEXT,
  execucao_id        TEXT,
  chave_idempotencia TEXT NOT NULL UNIQUE,
  estado             TEXT NOT NULL CHECK (estado IN ('intent', 'committed', 'failed', 'skipped')),
  criado_em          TEXT NOT NULL,
  confirmado_em      TEXT,
  seq                INTEGER NOT NULL UNIQUE
) STRICT;

CREATE INDEX idx_eventos_razao_orcamento_seq ON eventos_razao(orcamento, seq);
CREATE INDEX idx_eventos_razao_entidade ON eventos_razao(entidade, entidade_id);

-- Início efetivo da captura por fonte/orçamento. A primeira intenção de cada
-- fonte grava o marco; uma consulta anterior a ele é declarada indisponível em
-- vez de devolver uma janela incompleta.
CREATE TABLE cobertura_captura (
  fonte          TEXT NOT NULL,
  orcamento      TEXT NOT NULL,
  inicio_captura TEXT NOT NULL,
  atualizado_em  TEXT NOT NULL,
  PRIMARY KEY (fonte, orcamento)
) STRICT;
