- Auditoria: a coleta Open Finance passa a registrar cada execução (gatilho, estado e totais) e o
  desfecho exclusivo de cada item/conta (páginas, completude, recebidos, importados, fundidos e
  ignorados), com erro sanitizado e chave de idempotência. Coleta vazia e página interrompida são
  desfechos distintos; falha da auditoria não altera a coleta, o watermark nem a importação.
