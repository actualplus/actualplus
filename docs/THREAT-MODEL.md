# Modelo de ameaças

Para **uma pessoa, numa rede privada** (LAN ou VPN), atrás de HTTPS quando acessada de outros
aparelhos. Para relatar uma falha, veja o [SECURITY.md](../SECURITY.md).

## O que se protege

- Dado financeiro: orçamento, extratos, holerite, dívidas, identidade.
- Credenciais: Actual, Pluggy, provedor de IA, SMTP, Pushover, Web Push, integrações de compra.
- Acessos emitidos: senha, sessões, tokens de captura e do MCP.
- Integridade do orçamento: nada grava sem a pessoa ou uma automação que ela ligou.

## Adversário considerado

- Outro aparelho ou pessoa na rede, sem a senha.
- Página maliciosa aberta no navegador de quem está logado.
- Texto de terceiros (descrição de PIX, favorecido, PDF) que tente virar script ou instrução.
- Quem obtém uma cópia do backup ou um token antigo.
- Com o MCP ligado, o servidor precisa de URL pública: aí também a internet.

Fora do modelo: quem tem root ou acesso aos arquivos do servidor; servidor Actual, Pluggy ou
provedor configurado agindo de má-fé; aparelho comprometido; dependência maliciosa.

## Fronteiras e defesas

### Navegador ↔ daemon

- Senha de login guardada só como hash scrypt. Sessão por cookie `HttpOnly`, `SameSite=Lax`, `Secure`
  sob HTTPS; o servidor guarda só o hash do token, e trocar a senha encerra todas
  (`daemon/session.js`).
- Primeiro acesso com senha aleatória mostrada no log e troca obrigatória
  (`daemon/first-password-http.js`).
- Login com limite por cliente e global (`createLoginLimiter`, `daemon/http.js`).
- Rota declara `auth` na tabela `ROUTES`; handler fora dela confere a sessão. Rota nova faz um dos
  dois. Sem sessão ficam páginas sem dado, login, `ping`, `health` (versão e estado), arquivos
  estáticos, a captura (token próprio) e o MCP/OAuth.
- Escrita exige mesma origem (`_allowedOrigin`, `daemon/http.js`). Corpo tem teto e prazo.
- CSP sem script inline e sem permitir que o app seja embutido em iframe (`_SECURITY_HEADERS`). Só a Configuração libera o widget da
  Pluggy, com versão fixa e SRI (`web/configuracao.js`).
- Todo texto do orçamento ou do banco é escapado antes de ir ao HTML (`esc`, `web/components.js`);
  e-mails fazem o mesmo.
- Segredo nunca volta ao navegador (`secret: true` no `config/config-schema.js`,
  `config/config-editor.js`). A máscara de valores (`web/privacy.js`) é contra olhar alheio, não
  controle de acesso.
- Sair do aparelho apaga o cache offline.

### Captura pelo celular

- `POST /api/captura` aceita só token Bearer do aparelho, guardado por hash, revogável e com limite
  de uso (`daemon/captura-http.js`, `actual/captura-store.js`).

### Daemon ↔ Actual

- Leitura no SQLite em modo somente leitura (`actual/db.js`); escrita pela API oficial.

### Daemon ↔ Pluggy e outras fontes

- Client secret só no servidor. Resposta de fora é dado: passa por parser e é escapada na tela.

### Daemon ↔ provedor de IA

- Desligado sem chave. Sai o que o README lista em "Para onde vão seus dados", e no Pergunte a
  pergunta, os catálogos e os resultados consultados.
- Resposta não é confiável: categoria precisa existir no catálogo (`applyCategorizations`,
  `actual/sdk.js`), número citado no Pergunte precisa existir nos dados
  (`daemon/pergunte-facts.js`), e PDF lido passa por prévia antes de gravar.
- PDF só vai à Anthropic e à OpenAI, dentro da própria requisição, sem upload de arquivo. DeepSeek e
  servidor customizado não o recebem (no DeepSeek o provedor teria de receber e armazenar o arquivo).
- Falha HTTP do provedor vai ao log com o motivo saneado (`integrations/llm/error-detail.js`):
  sem chave, sem o conteúdo enviado e, em leitura de PDF, só até a primeira citação.
- O Pergunte só recebe ferramentas de leitura; entrada do modelo não vira SQL, código nem caminho.
  Cada chamada roda em domínio que recusa escrita e com prazo (`daemon/ferramentas/execucao.js`).

### Daemon ↔ assistente (MCP)

- Desligado por padrão, somente leitura, em domínio que recusa escrita (`runReadOnlyDomain`,
  `daemon/mcp-tool-calls.js`).
- OAuth com PKCE, consentimento na sessão, tokens guardados por hash, rotação de refresh, limites
  e revogação (`daemon/mcp-oauth.js`, `daemon/mcp-store.js`).
- Busca do documento de cliente só em IP público, sem redirecionamento
  (`daemon/mcp-client-metadata.js`). Detalhes em [MCP.md](../MCP.md).

### Disco, logs e backup

- Configuração, banco e credencial com permissão 0600. Sessão do Mercado Livre e da Amazon cifrada,
  com a chave em arquivo à parte (`integrations/encryption-key.js`).
- Log e histórico redigem segredos (`lib/segredos.js`, `daemon/journal.js`).
- O backup do estado leva a configuração sem o valor dos campos secretos do schema
  (`lib/segredos-config.js`); se a retirada falhar, o `parameters.json` fica fora da cópia. Também
  não leva sessões, tokens de captura e MCP nem as credenciais cifradas (`lib/backup.js`).
- Restaurar não junta credencial atual com destino da cópia sem escolha explícita: o par de cada
  segredo é declarado no schema (`pairedWith`).

## Risco aceito

- **Uma senha, sem segundo fator nem papéis**: há um só usuário.
- **HTTP direto na rede local**: o daemon não faz TLS e escuta em todas as interfaces fora do
  Compose, que publica só em `127.0.0.1`. HTTPS vem de proxy ou VPN; `FRONTEND_TRUST_PROXY=1` só
  atrás dele.
- **Credenciais dos serviços externos em claro no `parameters.json`** (Actual, Pluggy, IA, SMTP,
  Pushover, Web Push): o app precisa do valor original para se conectar, e a chave de uma cifra
  ficaria no mesmo servidor. O arquivo é 0600. O backup diário sai sem esses valores; cópias do
  diretório ou do volume inteiro, e backups feitos por versões anteriores, ainda os têm: proteja-as.
  Segredo escrito à mão em campo que o schema não marca como secreto não é reconhecido. A senha de
  login não está no arquivo: dela só se guarda o hash.
- **Dados saem para os serviços que a pessoa configurar** (IA, e-mail, push, assistente MCP), sob a
  política de cada um.
- **Texto de terceiros pode influenciar a IA** (sugestão ou leitura errada). O efeito fica limitado
  a escolher categoria existente e escrever texto.
- **`actual.sdkAutoRepair`** baixa código do npm sem revisão; nasce desligado.
- **Demonstração** tem senha pública e só dados fictícios (`lib/demo.js`).
