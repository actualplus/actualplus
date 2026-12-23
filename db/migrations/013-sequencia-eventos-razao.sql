-- Marca d'água do `seq` da trilha do razão (AUD-04).
--
-- `seq` é monotônico por banco e é a chave de paginação keyset. O expurgo apaga
-- linhas, então `MAX(seq)` deixa de representar o último número emitido e o
-- próximo insert reutilizaria números já entregues a um leitor que retoma pelo
-- `proximoSeq`. A linha de controle sobrevive ao expurgo e é semeada com o
-- maior `seq` já gravado, preservando a marca d'água em bancos existentes.
CREATE TABLE sequencias_auditoria (
  nome       TEXT PRIMARY KEY,
  ultimo_seq INTEGER NOT NULL CHECK (ultimo_seq >= 0)
) STRICT;

INSERT INTO sequencias_auditoria(nome, ultimo_seq)
SELECT 'eventos_razao', COALESCE(MAX(seq), 0) FROM eventos_razao;
