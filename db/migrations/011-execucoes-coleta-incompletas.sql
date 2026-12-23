-- Evidência de itens que a auditoria não conseguiu registrar (AUD-03).
--
-- Falha de escrita num item (por exemplo, trava do SQLite) não pode sumir: sem
-- essa coluna, o encerramento agregaria só as linhas sobreviventes e poderia
-- marcar `ok` com itens faltando. `itens_nao_registrados` guarda a contagem e
-- `motivo_incompleto` o motivo sanitizado. As duas colunas só existem no
-- cabeçalho da auditoria; nenhuma tabela de coleta/razão é alterada.
ALTER TABLE execucoes_coleta ADD COLUMN itens_nao_registrados INTEGER NOT NULL DEFAULT 0
  CHECK (itens_nao_registrados >= 0);
ALTER TABLE execucoes_coleta ADD COLUMN motivo_incompleto TEXT;
