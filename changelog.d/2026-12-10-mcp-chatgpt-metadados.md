- MCP: o CIMD aceita o documento do ChatGPT, cuja lista `token_endpoint_auth_methods_supported` inclui `none` e cujo
  campo legado prefere `private_key_jwt`; a lista governa quando presente e o campo legado continua valendo quando ela
  falta, preservando DCR, PKCE, callback exato e `resource`.
- MCP: `initialize`, descoberta OAuth e `tools/list` publicam metadados de apresentação — título, descrição,
  `websiteUrl`, ícones oficiais por HTTPS, documentação do recurso e do serviço, além de título humano, descrição de
  leitura e documentação dos parâmetros em cada ferramenta.
