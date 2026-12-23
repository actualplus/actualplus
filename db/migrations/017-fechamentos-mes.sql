-- Fotografia do realizado de um mês fechado. Só cria tabelas.
--
-- Uma fotografia por orçamento e mês; a primeira válida nunca é regravada. As linhas
-- guardam só o que a comparação precisa: nada de favorecido, nota ou descrição.
-- `categoria_id`/`grupo_id` são os resolvidos; `categoria_origem_id` é o id gravado no
-- lançamento, e separa "trocaram a categoria" de "o mapeamento mudou". `valor` mantém o
-- sinal do Actual (centavos); `receita`/`despesa` do cabeçalho são líquidas e positivas
-- no caso comum. A tabela de categorias guarda a configuração vigente na captura (mapeamento,
-- grupo, receita, transferência), só ids e indicadores: separa o que o lançamento mudou do que
-- a configuração mudou. A retenção é a fiscal (`actual/retencao-auditoria.js`).
CREATE TABLE fechamentos_mes (
  orcamento      TEXT NOT NULL,
  mes            TEXT NOT NULL,
  versao_formato INTEGER NOT NULL,
  capturado_em   TEXT NOT NULL,
  data_corte     TEXT NOT NULL,
  origem         TEXT NOT NULL CHECK (origem IN ('regular', 'tardia')),
  receita        INTEGER NOT NULL,
  despesa        INTEGER NOT NULL,
  impressao      TEXT NOT NULL,
  PRIMARY KEY (orcamento, mes)
) STRICT;

CREATE TABLE fechamentos_mes_linhas (
  orcamento           TEXT NOT NULL,
  mes                 TEXT NOT NULL,
  lancamento_id       TEXT NOT NULL,
  data                INTEGER NOT NULL,
  conta_id            TEXT NOT NULL,
  categoria_origem_id TEXT,
  categoria_id        TEXT,
  grupo_id            TEXT,
  tipo                TEXT NOT NULL CHECK (tipo IN ('receita', 'despesa')),
  valor               INTEGER NOT NULL,
  PRIMARY KEY (orcamento, mes, lancamento_id),
  FOREIGN KEY (orcamento, mes) REFERENCES fechamentos_mes(orcamento, mes) ON DELETE CASCADE
) STRICT;

CREATE TABLE fechamentos_mes_categorias (
  orcamento     TEXT NOT NULL,
  mes           TEXT NOT NULL,
  id            TEXT NOT NULL,
  categoria_id  TEXT,
  grupo_id      TEXT,
  receita       INTEGER NOT NULL CHECK (receita IN (0, 1)),
  transferencia INTEGER NOT NULL CHECK (transferencia IN (0, 1)),
  PRIMARY KEY (orcamento, mes, id),
  FOREIGN KEY (orcamento, mes) REFERENCES fechamentos_mes(orcamento, mes) ON DELETE CASCADE
) STRICT;

CREATE INDEX idx_fechamentos_mes_corte ON fechamentos_mes(data_corte);
