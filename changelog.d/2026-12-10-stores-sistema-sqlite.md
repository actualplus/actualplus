- Dados: estado das execuções, preferências, registro de instalação, inscrições de push, sessão do
  Meu Pluggy, conector MCP, captura, sugestões do LLM, indicadores e feriados passam a morar no banco
  único; os JSON antigos são importados uma vez e mantidos no lugar, e o `state.json.bak` deixa de ser
  gravado. Cookies e tokens de acesso são retirados da cópia do banco no backup diário. No backup, os
  JSON ainda não importados são importados antes do snapshot, para nenhum documento ficar de fora.
