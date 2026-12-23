-- Histórico de revisões do orçamento. Só cria tabelas.
--
-- Cada linha é uma mudança observada em um par (categoria, mês): nada é regravado. `valor` em
-- centavos; NULL é ausência (linha ou valor), diferente de zero. Só ids: nada de nome, nota ou
-- texto livre. A tabela de séries marca a primeira captura de cada orçamento e modo, mesmo sem
-- valor orçado e depois de o expurgo apagar os meses antigos. A retenção é a fiscal, pelo mês do
-- orçamento (`actual/retencao-auditoria.js`).
CREATE TABLE orcamento_revisoes (
  sequencia    INTEGER PRIMARY KEY AUTOINCREMENT,
  orcamento    TEXT NOT NULL,
  modo         TEXT NOT NULL CHECK (modo IN ('tracking', 'envelope')),
  mes          TEXT NOT NULL,
  categoria_id TEXT NOT NULL,
  valor        INTEGER,
  observado_em TEXT NOT NULL,
  origem       TEXT NOT NULL CHECK (origem IN ('inicial', 'alteracao'))
) STRICT;

CREATE INDEX idx_orcamento_revisoes_par
  ON orcamento_revisoes(orcamento, modo, mes, categoria_id, sequencia);

CREATE TABLE orcamento_revisoes_series (
  orcamento           TEXT NOT NULL,
  modo                TEXT NOT NULL CHECK (modo IN ('tracking', 'envelope')),
  primeira_captura_em TEXT NOT NULL,
  PRIMARY KEY (orcamento, modo)
) STRICT;
