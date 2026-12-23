-- Um store de documento por linha (lib/document-store.js).
CREATE TABLE documentos (
  nome          TEXT PRIMARY KEY,
  versao        INTEGER NOT NULL,
  conteudo      TEXT NOT NULL CHECK (json_valid(conteudo)),
  atualizado_em TEXT NOT NULL
) STRICT;
