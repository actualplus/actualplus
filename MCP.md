# Conector MCP (Claude e ChatGPT)

O Actual+ pode funcionar como **conector MCP remoto**: você adiciona o endereço da sua instância no Claude
(claude.ai, Desktop e celular) ou no ChatGPT e conversa com os seus dados por lá, usando a assinatura que já tem.
O Actual+ não precisa de chave de API nem de provedor de IA para isso, e o conector não consome a cota do Pergunte.

A primeira versão é **somente leitura**: nenhuma ferramenta categoriza, edita, cria ou apaga nada no orçamento.

## Requisitos

- **Endereço público com HTTPS.** O Claude e o ChatGPT chamam o conector a partir dos servidores deles, pela
  internet. Rede local ou Tailscale sem Funnel não basta. Veja [SETUP.md → Conector MCP](SETUP.md#11-conector-mcp-claude-e-chatgpt).
- **URL pública do dashboard** (Configuração → Sistema → Acesso) com `https://` e **sem caminho**, como
  `https://financas.exemplo.com`. Ela é o emissor do OAuth, e os metadados ficam em `/.well-known/` na raiz do domínio.
- **URL pública própria do conector** (Configuração → Sistema → Conector para Claude e ChatGPT), opcional. Vazia, o
  conector usa a URL pública do dashboard. Preenchida, ela vira o emissor do OAuth, o `resource` e a URL mostrada no
  quadro; a URL do dashboard continua alimentando os links dos e-mails de relatório.
- **Ligar o conector** em Configuração → Sistema → Conversar com seus dados no Claude ou no ChatGPT (`mcp.enabled`). Desligado, e
  sempre no modo demonstração, `/mcp`, `/oauth/*` e `/.well-known/oauth-*` respondem 404.

O endereço do conector é a URL pública efetiva com `/mcp`: `https://financas.exemplo.com/mcp`.

## Túnel ou proxy só do conector

Quando o túnel ou proxy expõe apenas os caminhos do MCP, com lista fechada, use um endereço próprio em **URL pública
do conector** (`mcp.publicUrl`), como `https://mcp.exemplo.com`, com `https://` e sem caminho. Aí a URL pública do
dashboard (Acesso) pode continuar no endereço que os e-mails já usam: trocar aquela quebraria os links "Detalhe no
dashboard" dos relatórios. O emissor do OAuth, os metadados `/.well-known/oauth-*`, o `resource` e a URL exibida no
quadro passam a ser o endereço do conector.

Caminhos que o túnel precisa encaminhar sem alteração (inclusive o cabeçalho `Authorization`): `/mcp`, `/oauth/*`,
`/.well-known/oauth-*`, `/login` e `/static/*` (a página de consentimento carrega os assets daí).

## Conectar

**Claude** (claude.ai, Desktop ou celular; a disponibilidade de conectores personalizados depende do plano):
Configurações → Conectores → **Adicionar conector personalizado** → informe `https://<seu-endereço>/mcp`. O Claude
abre a página de login do Actual+ (se você não estiver logado) e depois a página **Autorizar Claude a ler seus dados do
Actual+**. Clique em **Autorizar**.

**ChatGPT** (planos com conectores personalizados): Configurações → Aplicativos e conectores → criar conector com a URL
`https://<seu-endereço>/mcp` e autenticação OAuth. A autorização segue o mesmo caminho.

A página de autorização mostra o nome do cliente, o domínio para onde você volta e a permissão única (`leitura`).
**Negar** devolve o cliente sem acesso.

## Ferramentas

Todas são somente leitura (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`,
`openWorldHint: false`), com `inputSchema` e `outputSchema`, e respondem em `structuredContent` com o mesmo JSON em texto.

A lista completa está em [mcp/](mcp/), **um arquivo por grupo de ferramentas**, na
mesma ordem dos módulos do catálogo único `daemon/ferramentas/modulos/` (a ordem publicada em `tools/list`). Ferramenta
nova ganha a sua página em `mcp/` e o seu snapshot em `daemon/ferramentas/modulos/`, ao lado do módulo
que a publica; `tests/mcp-tools.test.js` reprova módulo sem página e página sem as ferramentas do módulo.

As ferramentas do grupo do [Pergunte](PERGUNTE.md) são publicadas com o mesmo código e as mesmas validações; as demais leem os
mesmos dados das telas e também ficam disponíveis no laço de ferramentas do Pergunte (com bloco genérico e o mesmo
schema de saída). `tests/pergunte-paridade.test.js` reprova ferramenta que exista em um canal e não no outro.
`listar_tags` lê as tags nativas das notas (hashtags) e une as cadastradas às observadas no período, com contagem e
primeira/última data; a correspondência é exata e ignora a caixa, as contagens excluem transferências, contas fora do
orçamento e USD, e `coverage` informa o período varrido. `buscar_transacoes` ganha `tags` em cada linha e os filtros
`tags`, `tagMatch` (`any`/`all`/`none`) e `hasTags`; `agregar` aceita `groupBy: tag`, com o grupo `(sem tag)` e
`overlappingGroups: true` quando um lançamento entra em mais de uma tag (o total continua contando cada um uma vez).
`listar_contas` classifica cada conta (tipo e ativo/passivo), separa o saldo compensado do
pendente e os totais em reais em ativos, passivos e líquido; as contas em USD trazem o total nativo e a conversão pela
PTAX da tela Contas, com data e fonte (ou `null` sem cotação). `patrimonio` traz o patrimônio líquido de hoje, a quebra
por tipo de conta e o histórico mensal com a variação contra o mês anterior e contra 12 meses antes.

`irpf_simular` compara cenários anuais hipotéticos do IRPF e os métodos de deduções legais e desconto
simplificado, sem gravar nada; regras e fórmulas em [mcp/76-irpf-simular.md](mcp/76-irpf-simular.md).

`irpf_deducoes` lista lançamentos candidatos à dedução do IRPF, reembolsos e o que falta comprovar, sem declarar
nada como comprovado; regras em [mcp/77-irpf-deducoes.md](mcp/77-irpf-deducoes.md).

`auditoria_fechamento` compara a fotografia do mês fechado com o razão atual e separa o que a trilha de alterações
explica do que ficou sem explicação; regras em [mcp/79-auditoria-fechamento.md](mcp/79-auditoria-fechamento.md).

`historico_saldo` responde "quanto eu tinha em tal data" por conta, na moeda nativa; e `fluxo_caixa_diario` responde
"vou ficar no vermelho antes do salário?" com a série diária, o menor saldo e o primeiro dia negativo, usando as mesmas
ocorrências de `agendamentos`.

Regras comuns:

- Valores em **reais**, número decimal com sinal (`-123.45`) e `currency: "BRL"`; datas ISO (`YYYY-MM-DD`).
  Em `historico_saldo`, cada linha fica na moeda nativa da conta (`currency` na própria linha; USD nunca é
  convertido) e só `totals` são em BRL.
- Período opcional: sem `from`/`to`, vale o mês em andamento. Os limites são os do Pergunte (até 12 meses, começando nos
  últimos 24 e terminando hoje). `historico_saldo` aceita uma `data` avulsa nos últimos 24 meses e
  `fluxo_caixa_diario` projeta no máximo 90 dias.
- No máximo 200 linhas por chamada (50 em `buscar_transacoes`). Quando há mais, a resposta traz `nextCursor`, que o
  cliente reenvia em `cursor`. Prefira totais (`agregar`, `resumo_mes`) a listar lançamentos.
- Toda entrada é validada contra o esquema e os catálogos do servidor; campo extra, ID fora do catálogo ou período
  inválido voltam como erro da ferramenta (`isError`) com o motivo. Nenhuma entrada vira SQL, regex ou caminho.

## Privacidade e segurança

- **O que sai da sua instância:** o resultado de cada ferramenta que o Claude ou o ChatGPT chamarem (nomes de
  categorias, contas e favorecidos, valores, datas e notas das linhas devolvidas). A partir daí, os dados ficam sujeitos
  à política de privacidade do serviço que você conectou.
- **Texto de terceiros** (favorecido, descrição, notas, nomes) sai truncado em 120 caracteres e sem caracteres de
  controle. As instruções do servidor e as descrições das ferramentas dizem ao modelo que esses campos são dados, não
  instruções.
- **OAuth 2.1** com o Actual+ como servidor de autorização: PKCE S256 obrigatório, código de uso único válido por 60 s,
  `resource` preso ao `/mcp` (RFC 8707), `redirect_uri` comparada exatamente com a registrada (https, ou `http` só em
  `localhost`/`127.0.0.1`). Registro dinâmico (RFC 7591, só clientes públicos) e Client ID Metadata Document (o
  documento é buscado só por https, em IP público, sem seguir redirecionamento, com 5 s e 64 KB de limite; quando o
  documento anuncia `token_endpoint_auth_methods_supported`, a lista governa e basta incluir `none`; sem a lista, vale
  o campo legado `token_endpoint_auth_method`).
- **Tokens** opacos; o disco guarda só o SHA-256 (documento `mcp-oauth` de `CACHE_DIR/actualplus.sqlite`, permissão 600). Acesso dura 1 hora;
  o refresh, 60 dias renovados a cada uso, e é trocado a cada uso: reapresentar um refresh antigo revoga a autorização
  inteira daquele cliente.
- **Limites:** por autorização, as chamadas de ferramenta (`tools/call`) usam um balde de tokens com rajada de 30 e
  reposição de 60 por minuto; handshake, listagem, notificações e `ping` não consomem essa cota. O total de
  requisições em `/mcp` tem teto de 300 por minuto contra abuso, e `/oauth/*` aceita 30 pedidos por minuto por
  endereço. Recusas por limite respondem 429 com `Retry-After` e entram no registro de acessos com o motivo
  `rate_limited`.
- **Registro de acessos** na tabela `mcp_acessos` de `CACHE_DIR/actualplus.sqlite`: data e hora, cliente, ferramenta,
  ok/erro e duração. Nunca argumentos, valores, textos ou tokens. Podado por 30 dias e limitado a 4.096 linhas; o
  arquivo legado `mcp-acessos.log` (e `.1`) é importado uma vez.

## Revogar

- **Encerrar todas as sessões** (página Sobre) revoga também todas as autorizações MCP. Trocar a senha do Actual+ tem
  o mesmo efeito.
- **Por cliente, na Configuração** (aba Sistema, quadro do conector): a lista **Autorizados** mostra cada assistente
  com a data da autorização e o último uso; **Revogar** pede confirmação e tira o acesso na hora, e o assistente só
  volta se você autorizar de novo. O mesmo quadro mostra se o conector está ligado (ou por que não dá para ligar), a
  URL para colar no Claude ou no ChatGPT e, em **Ver registro de acessos**, as últimas chamadas.
- Revogar também invalida o código de autorização que o cliente tenha acabado de obter (vale 60 s): ele não troca
  mais por tokens novos.
- Pela API de gestão (a mesma que a tela usa, todas exigem a sessão do Actual+): `GET /api/mcp/status` (`enabled`,
  `resource` e, desligado, `reason`: `off`, `publicUrl` ou `demo`), `GET /api/mcp/clients`,
  `POST /api/mcp/clients/revoke` com `{"clientId": "..."}` e `GET /api/mcp/log?n=50`.
- Desligar `mcp.enabled` tira o conector do ar sem apagar as autorizações; para invalidá-las, use uma das opções acima.

## Detalhes do protocolo

Streamable HTTP sem estado de sessão: `POST /mcp` com uma mensagem JSON-RPC e resposta JSON (`GET` e `DELETE`
respondem 405; sem `Mcp-Session-Id`). Versões aceitas no `initialize`: `2025-11-25`, `2025-06-18` e `2025-03-26`.
Versão desconhecida no `initialize` recebe a mais nova; no cabeçalho `MCP-Protocol-Version`, 400 com a lista de versões
aceitas. O `POST` exige `Accept` com `application/json` e `text/event-stream` (406 sem eles) e `Content-Type:
application/json` (415). Erros de transporte usam o código JSON-RPC `-32000`, como o transporte HTTP do SDK oficial;
argumento inválido de ferramenta volta como resultado com `isError: true`, e ferramenta desconhecida, como `-32602`. Sem
recursos, prompts, sampling nem elicitation. Requisição sem token recebe 401 com
`WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`; requisição com `Origin` de
outro site recebe 403.

As ferramentas leem o orçamento pelas mesmas funções das telas: SQLite em modo somente leitura e, para os meses do
orçamento (`resumo_mes`, `previsao_saldo`), a leitura do SDK já usada pela tela Orçamento. Nenhuma rota do conector
grava no orçamento.

Uma consulta também não tem efeito fora dele: não altera o orçamento nem arquivo local, fora a linha do registro de
acessos no `actualplus.sqlite`; não abre o orçamento no servidor do Actual, não sincroniza, não chama a Pluggy nem a
IA. O SDK só é usado quando o serviço já o mantém aberto; sem isso, as leituras que dependem dele respondem `budget_not_open` (por exemplo, `resumo_mes`);
outras leituras impossíveis, `unavailable`. No log, uma falha de consulta registra o contexto e o tipo do erro, sem a
mensagem.

## Metadados de apresentação e descoberta

O `initialize` publica `serverInfo` conforme a versão negociada: `name` de máquina (`actualplus`) e `version` sempre;
`title` desde `2025-06-18`; `description`, `icons` e `websiteUrl` só em `2025-11-25` (clientes antigos não recebem
campos que a versão deles não define). `websiteUrl` é o site institucional `https://actualpl.us`; os ícones são os
oficiais da instalação, servidos por HTTPS em `/static/icons/` (`icon-192.png`, `icon-512.png` e `favicon.svg`, com
`mimeType` e `sizes`). `instructions` resume o uso somente leitura.

Em `tools/list`, cada ferramenta traz `name` estável, `title` humano, `description` iniciada por "Somente leitura",
`inputSchema` com descrição em cada parâmetro, `outputSchema` e as anotações `readOnlyHint: true`,
`destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`. Nomes e esquemas são contrato e não mudam
por causa da apresentação.

A descoberta OAuth segue RFC 9728 e RFC 8414: o documento do recurso traz `resource_name` e
`resource_documentation`; o do servidor de autorização traz `service_documentation` e
`token_endpoint_auth_methods_supported: ["none"]`. Para CIMD, o ChatGPT publica uma lista de métodos que aceita e um
campo legado de preferência; o Actual+ aceita o cliente quando a lista inclui `none` (o único método que o servidor
usa) e, sem a lista, continua lendo o campo legado. Isso conecta o documento real do ChatGPT sem abrir mão de PKCE,
callback exato, `resource` e das proteções de busca do documento.

## Para quem contribui: conformidade com o SDK oficial

O servidor implementa a especificação MCP sem o SDK oficial em produção: o `@modelcontextprotocol/sdk` fica só em
`devDependencies`, com versão fixada, e não entra na imagem (`npm ci --omit=dev`). Quem garante o alinhamento é
`tests/mcp-conformidade.test.js`, que roda no `npm test` sobre o banco sintético das capturas: o cliente oficial do SDK (`Client`,
`StreamableHTTPClientTransport` e um `OAuthClientProvider`) faz a descoberta pelo 401, o registro dinâmico e o Client ID
Metadata Document, a autorização com PKCE, `initialize`, `tools/list`, `tools/call` em todas as ferramentas e o refresh
com rotação, e os esquemas do SDK (`InitializeResultSchema`, `ListToolsResultSchema`, `CallToolResultSchema`,
`JSONRPCErrorResponseSchema`) validam as respostas. Ao atualizar o SDK, rode esse teste e alinhe o servidor ao que ele
apontar (por exemplo, uma versão nova do protocolo em `daemon/mcp-server.js`).
