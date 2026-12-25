- Backup diário: a cópia do `parameters.json` sai sem senhas, tokens e chaves. Ao restaurar com
  `scripts/restaurar-parametros.js`, as credenciais atuais são mantidas e a Configuração lista as que
  faltam.
- Backup diário: se o `parameters.json` não puder ser copiado, a última cópia boa é mantida,
  Configuração mostra o motivo e o backup do dia é completado quando o arquivo é corrigido.
- Restauração: quando o destino de uma credencial atual difere da cópia, nada é gravado sem escolher
  `--par=atual` ou `--par=copia`.
