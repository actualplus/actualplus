-- Retenção da trilha de auditoria (AUD-04).
--
-- `retencao_inicio` marca, por fonte e orçamento, o primeiro instante ainda
-- retido. É nulo enquanto nenhum expurgo aconteceu: a consulta usa o início da
-- captura como piso. Depois do expurgo, uma janela anterior a esse marco fica
-- `fora_da_retencao` em vez de ser confundida com captura que nunca começou.
--
-- Os índices servem só ao expurgo interno por data; nenhuma tabela existente é
-- reescrita e nenhum dado é apagado por esta migração.
ALTER TABLE cobertura_captura ADD COLUMN retencao_inicio TEXT;

CREATE INDEX idx_eventos_razao_criado ON eventos_razao(criado_em);
CREATE INDEX idx_execucoes_coleta_iniciada ON execucoes_coleta(iniciada_em);
CREATE INDEX idx_itens_coleta_criado ON itens_coleta(criado_em);
