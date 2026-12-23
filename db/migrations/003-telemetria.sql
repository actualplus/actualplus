-- Telemetria por dia: histogramas e contadores agregados em linhas próprias,
-- sem reescrever o documento inteiro a cada 30 s (daemon/telemetry.js).
CREATE TABLE telemetria_hist (
  dia        TEXT NOT NULL,
  aparelho   TEXT NOT NULL,
  categoria  TEXT NOT NULL,
  rota       TEXT NOT NULL,
  n          INTEGER NOT NULL,
  soma_ms    REAL NOT NULL,
  max_ms     REAL NOT NULL,
  histograma TEXT NOT NULL CHECK (json_valid(histograma)),
  bytes      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (dia, aparelho, categoria, rota)
) STRICT;

CREATE INDEX idx_telemetria_hist_dia ON telemetria_hist(dia);

CREATE TABLE telemetria_contagem (
  dia       TEXT NOT NULL,
  aparelho  TEXT NOT NULL,
  categoria TEXT NOT NULL,
  rota      TEXT NOT NULL,
  nome      TEXT NOT NULL,
  -- REAL: as durações de alcance aceitas pela validação (`outageMs`,
  -- `maxOutageMs`) podem ser fracionárias e não podem derrubar o lote.
  valor     REAL NOT NULL,
  PRIMARY KEY (dia, aparelho, categoria, rota, nome)
) STRICT;

CREATE INDEX idx_telemetria_contagem_dia ON telemetria_contagem(dia);
