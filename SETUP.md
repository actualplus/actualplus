# Configuração inicial

**Português** · [English](SETUP.en.md)

## 1. Instalar dependências

Requer Node.js 24.

```bash
npm install
npx playwright install chromium
```

O segundo comando baixa o Chromium (~110 MB) usado nos gráficos dos e-mails e nos testes de interface. Só é necessário uma vez; repita quando uma atualização mudar o Playwright.

## 2. Preparar o bootstrap e abrir a página de configuração

```bash
cp .env.example .env
node sync.js --hash-password    # opcional: define uma senha pelo .env
```

No Docker, execute `docker compose up -d --build` (ou
`docker compose -f compose.simples.yaml up -d --build` para subir só o Actual+ contra um
Actual Budget que você já tem), abra `http://localhost:8765` e
entre com a senha inicial aleatória mostrada no log do primeiro arranque (`docker compose logs`; ela pode levar alguns segundos para aparecer — se ainda não estiver lá, repita o comando). A primeira tela exige uma nova senha de pelo menos 12
caracteres antes de liberar a configuração. O hash é salvo automaticamente no
volume e reutilizado nos reinícios. Faça a troca antes de expor o serviço à internet.

Fora do Docker, habilite o frontend com `FRONTEND_ENABLE=1`. O primeiro acesso
funciona da mesma maneira. Para definir uma senha pelo ambiente, use
`FRONTEND_PASSWORD_HASH='scrypt$…'`; o valor explícito tem precedência. Atrás de
um proxy reverso (Caddy, nginx, Tailscale serve), ligue também `FRONTEND_TRUST_PROXY=1`. Toda a configuração restante mora em
`~/.cache/actualplus/parameters.json` e se edita pela página `/configuracao` — servidor e
orçamento do Actual, contas, categorias, metas, notificações, LLM, Pluggy, e-mail e Web Push.
No setup, informe apenas o servidor e a senha do Actual Budget: clique em **Buscar orçamentos**
para listar os orçamentos disponíveis. Escolha um deles para carregar as contas pelo nome e
classificá-las. Não é necessário localizar Sync ID nem ID das contas.
O orçamento precisa ter contas abertas, incluindo uma de reserva e uma de investimento, e as
categorias de reserva e investimento. O orçamento novo só traz as categorias padrão em inglês
(`Food`, `General`, `Bills`, `Bills (Flexible)`, `Savings`, `Income` e `Starting Balances`);
`Savings` pode ser a de reserva. O assistente não cria contas nem categorias. Ao salvar, a
sincronização automática segue os horários agendados; use **Sincronizar agora** na tela final para
baixar o orçamento na hora e abra o Dashboard depois que ela concluir. O campo **Endereço do Actual
Budget no navegador** fica na página Configuração, não no assistente (seção 7).
A referência de cada parâmetro está em [PARAMETERS.md](PARAMETERS.md) (em inglês:
[PARAMETERS.en.md](PARAMETERS.en.md)).

```bash
node sync.js --daemon
# abra http://<ip>:8765/configuracao
```

Na primeira execução o daemon sobe com os ticks pausados até a configuração ficar válida.

A URL do servidor do Actual e a URL base dos provedores de LLM em nuvem precisam ser `https://`;
`http://` só é aceito para endereço local ou da rede interna — `localhost`, `host.docker.internal`,
IP privado, Tailscale ou nome sem ponto, como o `http://actual:5006` do Docker. O provedor
Customizado (LLM local) aceita `http://` para `localhost` e para o IP da sua rede local.

O Actual+ verifica o certificado de toda conexão HTTPS, inclusive a do servidor do Actual. Se o
seu servidor usa certificado autoassinado ou de uma CA própria, confie nele no sistema: aponte
`NODE_EXTRA_CA_CERTS` para o arquivo `.pem` no ambiente do processo (no serviço systemd,
`Environment=NODE_EXTRA_CA_CERTS=/caminho/ca.pem`). O `.env` não serve para isso: o Node lê
essa variável ao iniciar, antes de o `.env` ser carregado.
Se você vem de uma versão que guardava tudo no `.env`, use
`node scripts/migrate-env-to-parameters.js --dry-run` e depois sem `--dry-run`.

### Pluggy / Actual Budget (opcional)

Vincule cada banco pela Pluggy **dentro do Actual Budget**. No Actual Budget 26.12, a Pluggy é uma
integração experimental: habilite-a nas configurações avançadas e siga *Adicionar conta →
Configurar sincronização*. O passo a passo está na [documentação do Actual
Budget](https://actualbudget.org/docs/advanced/bank-sync/pluggyai/).
O Actual+ importa periodicamente o extrato que o Actual Budget já tem, sem abrir
navegador nem forçar coleta. Quando precisar de dados mais novos, acione a coleta manualmente no
[Passport](https://passport.pluggy.ai); depois use o botão **Dados do orçamento** na barra superior
(ou `node sync.js --import-pluggy`), que importa o que foi coletado, grava no servidor e baixa o
orçamento atualizado.

Em `/configuracao` → Pluggy, as credenciais da API oficial (`Client ID`/`Client Secret`, opcionais)
e os IDs de item só alimentam leituras complementares (consentimentos, faturas, dívidas,
investimentos, saldo, identidade e arquivo). Com Client ID/Secret, também dá para usar **Conectar banco**
(widget da Pluggy) e **Vincular contas**. Para informar os IDs manualmente, copie cada ID de item
original do Dashboard (Aplicações → sua aplicação → Demo → Itens Conectados) ou do guia do Passport.
A API pessoal não lista itens (`GET /v2/items` não está disponível); não use o ID agregador de
`/accounts/{id}`. Sem essas credenciais, o bank sync do Actual Budget continua funcionando normalmente.

### Pushover, LLM e e-mail (opcionais)

- **Pushover:** usuário e token de [pushover.net](https://pushover.net).
- **LLM:** `anthropic` (padrão), `openai`, `deepseek` (plataforma oficial) ou `custom` (LLM local
  compatível com OpenAI: Ollama, LM Studio, llama.cpp, vLLM). O Customizado pede URL base,
  modelo e, se o servidor exigir, chave; o tempo limite padrão é maior, porque modelo local é
  lento. Escolha também um provedor de reserva (opcional, diferente do principal). O botão
  **Testar conexão** confere URL, chave e modelo sem salvar. Escreve as leituras do Resumo
  semanal e do Executivo mensal (`prompts/`) e sugere categoria e favorecido. A leitura de PDF
  (holerite, extratos de dívida e de FGTS) exige Anthropic ou OpenAI, esta com um modelo que
  aceite imagem.
- **E-mail:** servidor SMTP, remetente e destinatário.

## 3. Testar sem executar de verdade

```bash
node sync.js --dry-run --no-notify
```

Mesmo com o daemon no ar, `--dry-run` roda na hora e não escreve nem envia nada, nem com opções de força ou importação.

## 4. Verificar a importação do extrato

O bank sync do Actual Budget não depende de catálogo nem de credenciais antigas do portal.
O dry-run não testa a importação (em dry-run a importação é pulada em todas as contas); use
`--import-pluggy` e confira o resultado.

Para importar manualmente o que já foi coletado (após pedir a coleta no Passport):

```bash
node sync.js --import-pluggy
```

## 5. Executar

```bash
node sync.js --daemon    # recomendado: mantém o SDK vivo entre os ticks
node sync.js             # sync completo, uma vez
```

## 6. Rodar como serviço

Ajuste `WorkingDirectory` e `ExecStart` de `scripts/actualplus.service` para o seu caminho (o
exemplo usa `/opt/actualplus`) e acrescente `User=<seu usuário>` em `[Service]`; sem isso o serviço
roda como root e lê `/root/.cache/actualplus`, não a sua configuração. Depois instale:

```bash
sudo cp scripts/actualplus.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now actualplus.service
journalctl -fu actualplus
```

Depois de atualizar o código, `npm ci --omit=dev` e `systemctl restart actualplus`: o daemon não
recarrega sozinho.

## 7. Acessar o frontend

O daemon serve o dashboard e a página de configuração na LAN/Tailscale, em
`http://<ip>:8765`. Para instalar como PWA no iPhone e no Android e receber Web Push, sirva
por HTTPS (veja as opções de Caddy e Tailscale no README). Se a URL do servidor do Actual
configurada não abrir no navegador, preencha **Endereço do Actual Budget no navegador** na
Configuração.

## 8. Auditar prontidão do Envelope (somente leitura)

Antes de homologar uma troca de modo, execute sobre uma cópia consistente do
SQLite. O auditor não chama `downloadBudget` e abre o arquivo em modo readonly:

```bash
node scripts/audit-envelope-readiness.js
node scripts/audit-envelope-readiness.js --json
```

`/api/health` informa apenas o modo e se a tabela selecionada está disponível.
Após autenticação, `/api/diagnostics` mostra idade/duração do snapshot e
contadores operacionais, sem nomes de payees ou transações.

Para uma homologação completa — incluindo backup consistente, baseline
Tracking, troca controlada, cenários de `carry-in`/overspending e rollback —
use `npm run envelope:migrate` (`-- help` lista os comandos, na ordem da troca).
Não troque o modo editando tabelas SQLite diretamente.

## 9. Captura pelo Apple Pay (iPhone)

O Atalhos do iPhone pode avisar o Actual+ assim que você paga com Apple Pay, antes
do sync bancário do dia. A compra entra como despesa, sem conciliação e sem
`imported_id`; quando a importação do banco chegar, o fuzzy match do Actual funde
as duas (±7 dias, mesmo valor).

Na Configuração, aba **Automação**, cartão **Receber compras do Apple Pay?**:

1. Defina o **teto por compra** (compra acima dele é recusada) e depois de quantos
   dias o daemon avisa que uma compra da Wallet ficou **sem par** no banco.
2. Em **Aparelhos**, crie um token por iPhone. O texto do token aparece uma única
   vez; o servidor guarda só o hash. Revogue o token se o aparelho for perdido —
   o Atalho que o usa para de funcionar na hora.
3. Em **Cartões da Wallet**, mapeie o nome que a Wallet mostra (ex.: `Cartão Principal`,
   `Cartão Inter`) para a conta do Actual onde a compra deve ser lançada. Compra
   de cartão sem mapeamento não é gravada: fica na lista **A classificar**, onde
   você escolhe a conta e lança com um clique.

### Montar o Atalho

Com o **Link do Atalho pronto** preenchido na Configuração, use **Instalar Atalho pronto** no
painel de Captura pelo iPhone; ele já vem com as perguntas de URL e token. Se preferir montar do
zero (ou não houver link), no iPhone: **Atalhos → Automação → ＋ → Transação**, escolha os cartões
e ative **Executar Imediatamente** (desligue **Perguntar Antes de Executar**). Adicione
**Obter Conteúdo do URL**:

- URL: `https://SEU-SERVIDOR/api/captura`
- Método: `POST`
- Cabeçalho: `Authorization` = `Bearer <token criado na Configuração>`
- Corpo: JSON com os campos abaixo (use as variáveis que a automação **Transação**
  oferece para valor, estabelecimento, cartão e nome).

```json
{
  "origem": "wallet",
  "id": "2026-09-20T12:34:56-03:00|Cartão Principal|12,34|Padaria",
  "valor": "R$ 12,34",
  "estabelecimento": "Padaria",
  "cartao": "Cartão Principal",
  "nome": "Ana",
  "data": "2026-09-20T12:34:56-03:00"
}
```

`valor` aceita o formato brasileiro (`R$ 1.234,56`, `1234,56`, com ou sem espaço
não separável). `data` é a data/hora do **aparelho**, ISO 8601 com fuso; data
futura ou com mais de 30 dias não é gravada e vai para **A classificar**. `id` é a
chave estável da compra (data/hora + cartão + valor + estabelecimento): reenviar
o mesmo `id` horas depois não duplica. Sem `id`, vale uma janela curta de 2
minutos para token + cartão + valor + estabelecimento.

### Offline e failover

O Atalho não reenvia sozinho. Se o POST falhar (iPhone sem rede, servidor fora do
ar ou em failover), anexe o JSON da compra ao arquivo
`iCloud Drive/Atalhos/actualplus-pendentes.txt`. Na próxima execução que der
certo, monte um lote e envie de uma vez:

```json
{ "origem": "wallet", "compras": [ { "id": "…", "valor": "…" }, { "id": "…", "valor": "…" } ] }
```

A resposta traz um resultado por item (`gravada`, `duplicada`, `a-classificar`,
`ja-importada` ou `recusada`) e o Atalho só apaga o arquivo depois de receber
200. O lote aceita até 50 itens. O arquivo de pendentes fica em texto claro no
iCloud: trate-o como dado financeiro.

Se a importação do banco chegar **antes** da compra (atraso do celular), o
servidor procura na conta mapeada uma transação já importada de mesmo valor em
±7 dias e não grava de novo — responde `ja-importada`.

### Limitações conhecidas

- Só compras por **aproximação no iPhone**. Apple Watch, compra online, cartão
  físico, Pix e débito automático não disparam a automação.
- Compra parcelada: a Wallet manda o total e o banco manda a parcela. Nada é
  fundido e o aviso de "sem par" aponta o caso; não há correção automática.
- Estorno e cartão sem sync também aparecem no aviso de "sem par". O aviso só
  lista: não apaga nem altera lançamento.
- Use HTTPS quando o servidor estiver exposto fora da LAN/Tailscale. O token é a
  credencial do aparelho: qualquer um com ele grava despesas nas contas
  mapeadas.

## 10. Demonstração pública

`compose.demo.yaml` sobe um demo isolado — um Actual Budget e um Actual+ com
dados 100% fictícios (a persona de `tools/screenshots/demo/`), já configurados e
sem troca obrigatória de senha. É para demonstração, não para uso real: o
orçamento é recriado e nada do que o visitante fizer é preservado.

```bash
docker compose -f compose.demo.yaml up -d
```

- Actual+: http://127.0.0.1:8865 (`DEMO_ACTUALPLUS_PORT` muda a porta).
- Actual Budget: http://127.0.0.1:5106 (`DEMO_ACTUAL_PORT` muda a porta).
- Senha `actualplus` nos dois. As portas escutam só em `127.0.0.1`: o proxy
  HTTPS e o DNS são do operador.

O serviço `semear` cria o orçamento na primeira subida (só depois o Actual+
sobe). Para redefinir o demo todos os dias, com os containers no ar:

```bash
docker compose -f compose.demo.yaml exec actualplus node tools/demo/semear.js --reset
```

O comando apaga o orçamento de demonstração, apaga os stores locais do Actual+,
semeia o livro de novo com as datas deslocadas para hoje (a persona continua
com salário no dia 5, fatura no dia 5, fechamento no dia 28, agendamentos no
futuro) e reinicia o daemon para ele baixar o orçamento novo. A regra do
deslocamento está no topo de `tools/demo/deslocamento.js`. Agende no cron ou num
timer do systemd do host; o demo em si não tem timer.

**O que fica desligado** (e por quê): Open Finance/Pluggy, IA (Pergunte e
qualquer chamada a LLM), e-mail/SMTP, Web Push, Amazon e Mercado Livre, e o sync
agendado. O modo demo barra as chamadas no código (`lib/demo.js`), não só nas
chaves: nenhuma requisição sai para a internet. As telas dessas funções mostram
"indisponível na demonstração" no lugar do erro, o endereço do Actual Budget não
se edita pela Configuração e não há troca de senha. Os indicadores da página
Mercado aparecem vazios (não são coletados no demo).

O modo só liga com `ACTUALPLUS_DEMO=1` (o compose já define). Numa instalação
real a variável não existe e nada muda.

## 11. Conector MCP (Claude e ChatGPT)

O conector somente leitura deixa o Claude e o ChatGPT consultarem esta instância (ver [MCP.md](MCP.md)). Eles chamam o
Actual+ a partir dos servidores deles, então a instância precisa de **endereço público com HTTPS e certificado
válido**. A rede local ou a tailnet sozinhas não bastam.

Duas formas de publicar:

- **Caddy com domínio próprio**: o perfil `caddy` do `compose.yaml` com `ACTUALPLUS_DOMAIN` no `.env`, DNS apontando
  para o host e portas 80/443 abertas. O Caddy encaminha todos os caminhos ao Actual+.
- **Tailscale Funnel**: publica uma porta da máquina em `https://<máquina>.<tailnet>.ts.net`, alcançável pela
  internet. No host: `tailscale funnel --bg 8765` (o Funnel precisa estar liberado na política da tailnet). O
  `tailscale serve` comum fica só dentro da tailnet e não serve para o conector.

Se o túnel ou proxy expõe só os caminhos do conector, com lista fechada (por exemplo `https://mcp.exemplo.com`), use
esse endereço em **URL pública do conector**, no cartão do conector: a URL pública do dashboard continua com o
endereço que os e-mails já usam, e só o MCP passa pelo endereço novo.

Depois:

1. Ligue `FRONTEND_TRUST_PROXY=1` no `.env` (nos compose o valor já é fixo em 1; o proxy informa o IP do cliente
   e o HTTPS; o limite de tentativas passa a valer por cliente). Reinicie o Actual+.
2. Em Configuração → Sistema → Acesso, preencha a **URL pública do dashboard** com `https://` e sem caminho
   (`https://financas.exemplo.com`). É o endereço dos links dos e-mails e o do conector quando o campo próprio está
   vazio.
3. Em Configuração → Sistema → Conector para Claude e ChatGPT, ligue o conector e salve. Se o endereço do conector for
   outro (túnel só do MCP), preencha antes a **URL pública do conector**, também com `https://` e sem caminho.
4. Confira: `curl https://financas.exemplo.com/.well-known/oauth-authorization-server` devolve um JSON com
   `"issuer": "https://financas.exemplo.com"`, e `curl -i -X POST https://financas.exemplo.com/mcp` devolve 401 com
   `WWW-Authenticate`.
5. No Claude ou no ChatGPT, adicione o conector com a URL `https://financas.exemplo.com/mcp`.

Caminhos que o proxy precisa deixar passar sem alteração (inclusive o cabeçalho `Authorization`): `/mcp`,
`/oauth/authorize`, `/oauth/token`, `/oauth/register`, `/.well-known/oauth-protected-resource`,
`/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server`, `/login` (a autorização
pede o login do Actual+ quando não há sessão) e `/static/*` (assets da página de consentimento).

Com o domínio exposto, o login do Actual+ também fica acessível pela internet: use a senha forte exigida no
primeiro acesso. O limite de tentativas de login e o teto global continuam valendo.
