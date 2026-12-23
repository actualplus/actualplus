- MCP: as ferramentas passam a viver em módulos próprios (`daemon/mcp-ferramentas/`), cada um com a
  definição, o executor e os argumentos de teste; a lista publicada, as contagens dos testes e a
  documentação saem deles, sem número fixo. Ferramenta nova acrescenta um módulo, o snapshot ao
  lado dele e a página em `mcp/`, sem editar a lista pública nem o módulo de outra ferramenta.
- Changelog: cada mudança entra como fragmento em `changelog.d/<data>-<assunto>.md`;
  `npm run changelog:release` junta os fragmentos na seção "Não lançado" e apaga os arquivos.
