# Actual+

**Um complemento para o [Actual Budget](https://actualbudget.org), feito para quem tem conta em banco brasileiro.**

O Actual+ roda ao lado do seu Actual Budget. Traz os lançamentos dos bancos, confere o saldo com o que o banco informa, mostra quanto você ainda pode gastar e avisa antes de faltar dinheiro. Roda no seu servidor, em português ou inglês, e tem código aberto.

[![Versão](https://img.shields.io/github/v/release/actualplus/actualplus?label=vers%C3%A3o)](https://github.com/actualplus/actualplus/releases/latest)
[![Licença MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-blue)](LICENSE)
[![Código 100% IA](https://img.shields.io/badge/c%C3%B3digo-100%25%20IA-blueviolet)](#feito-por-ia)

**Português** · [English](README.en.md) · [Site](https://actualpl.us) · [Demo](https://demo.actualpl.us) (senha `actualplus`) · [Instalação](#instalação)

![Dashboard do Actual+ no navegador](assets/screenshots/dashboard.png)

> As capturas e o demo usam dados fictícios.

## O que ele faz

- **Bancos:** importa várias vezes por dia os lançamentos que chegam ao Actual Budget pela [Pluggy](https://passport.pluggy.ai) (Open Finance) e compara o saldo de cada conta com o do banco.
- **Quanto posso gastar:** calcula a folga por dia até o próximo salário, já descontando contas agendadas, faturas e aportes.
- **Plano Consciente:** divide a receita em Fixos, Gasto livre, Reserva e Investimentos e mostra o que passou do alvo.
- **Projeção:** saldo dia a dia dos próximos 60 dias e do mês em curso mais 12 meses, com simulação de compras e de quitação de dívidas.
- **Agendamentos, cartões e dívidas:** o que vence, o que atrasou, faturas, parcelas, juros e saldo devedor.
- **Holerite e imposto de renda:** lê o holerite, confere com o depósito e estima o IRPF do ano.
- **Avisos:** notificações no celular e relatórios por e-mail, do resumo do dia à revisão do ano.
- **App no celular:** instala pelo navegador no iPhone e no Android e abre sem internet com os últimos dados.
- **IA opcional:** sugere categorias e escreve a leitura da semana e do mês. Funciona com Anthropic, OpenAI, DeepSeek ou um modelo local.
- **Claude e ChatGPT:** um conector [MCP](MCP.md), somente leitura, responde perguntas sobre o seu orçamento.

O Actual+ não substitui o Actual Budget, onde o orçamento continua, e não faz pagamentos nem transferências. É feito para uma pessoa por instalação.

<details>
<summary><strong>Ver as telas</strong></summary>

| Dashboard | Contas | Transações |
|:---------:|:------:|:----------:|
| ![Dashboard mobile](assets/screenshots/mobile-dashboard.png) | ![Contas mobile](assets/screenshots/mobile-contas.png) | ![Transações mobile](assets/screenshots/mobile-transacoes.png) |

| Relatórios | Automação de importação | Sobre |
|:----------:|:-----------------------:|:-----:|
| ![Relatórios mobile](assets/screenshots/mobile-relatorios.png) | ![Automação mobile](assets/screenshots/mobile-automacao.png) | ![Sobre mobile](assets/screenshots/mobile-sobre.png) |

No navegador:

| Plano Consciente | Agendamentos |
|:----------------:|:------------:|
| ![Plano Consciente](assets/screenshots/plano.png) | ![Agendamentos](assets/screenshots/agendamentos.png) |

| Projeção | Contas |
|:--------:|:------:|
| ![Projeção](assets/screenshots/forecast.png) | ![Contas](assets/screenshots/contas.png) |

| Transações | Relatórios |
|:----------:|:----------:|
| ![Transações](assets/screenshots/transacoes.png) | ![Relatórios](assets/screenshots/relatorios.png) |

Em **Relatórios**, o quadro **Orçado vs Realizado** compara o gasto nas categorias com o orçado. Os descontos do holerite ficam fora dessa comparação porque não têm valor orçado.

Na tabela mês a mês de **Relatórios** e da **Projeção**, as colunas **Acumulado** e **Média** mostram a soma e a média do período; na Projeção, só os 12 meses seguintes ao mês em curso. Linhas de saldo ficam com "—" no Acumulado para não contar o mesmo dinheiro várias vezes.

| Insights | Mercado | Automação de importação |
|:--------:|:-------:|:-----------------------:|
| ![Insights](assets/screenshots/insights.png) | ![Mercado](assets/screenshots/mercado.png) | ![Automação de importação](assets/screenshots/automacao.png) |

| Holerite | Holerite no celular |
|:--------:|:-------------------:|
| ![Holerite](assets/screenshots/holerite.png) | ![Holerite no celular](assets/screenshots/mobile-holerite.png) |

**Sem rede**, o app segue mostrando os últimos dados carregados e avisa, no topo, de quando
eles são:

| Desktop | Celular |
|:-------:|:-------:|
| ![Modo offline](assets/screenshots/offline.png) | ![Modo offline no celular](assets/screenshots/mobile-offline.png) |

</details>

<details>
<summary><strong>Ver os relatórios por e-mail</strong></summary>

Todos em tema escuro, legíveis no celular. Relatórios: e-mail ou desligado. Erros:
Pushover, e-mail, ambos ou desligado.

| E-mail | Quando | O que traz |
|---|---|---|
| Agenda do dia | Manhã | Agendamentos do dia e atrasados, folga diária, categorias perto do teto |
| Resumo diário | Última janela do dia (padrão 22h) | Gasto do dia contra ontem, para onde foi, maiores transações, saldos e indicadores |
| Resumo semanal | 1º dia útil após a semana, à noite | Leitura da semana, gasto da semana, Plano Consciente acumulado, destino da despesa, maiores categorias contra a semana anterior |
| Executivo mensal | 1º dia útil do mês, à noite | Leitura do mês, receita, despesa, resultado, patrimônio, aportes, saldos de fechamento, pilares em uma linha, pagamentos recorrentes e saldo de viagens a trabalho quando houver movimento e ambas as categorias estiverem configuradas |
| Plano Consciente | 1º dia útil do mês, à noite | Os quatro pilares do mês fechado e o histórico |
| Orçado vs Realizado | 1º dia útil do mês, à noite | Despesa contra o orçado do mês, receita por fonte, pilares e categorias com os maiores desvios |
| Revisão anual | 2º dia útil do ano, à noite | Balanço do ano fechado, com despesas, dívidas e viagens a trabalho |
| Orçamento e projeção | 1º dia útil do mês, à noite | Margem projetada dos próximos 12 meses, orçamento do mês comparado ao gasto habitual por grupo e as maiores divergências entre orçado e projetado |

| Agenda do dia | Resumo diário |
|:-------------:|:-------------:|
| ![Agenda do dia](assets/screenshots/morning.png) | ![Resumo diário](assets/screenshots/daily.png) |

| Resumo semanal | Executivo mensal |
|:--------------:|:----------------:|
| ![Resumo semanal](assets/screenshots/weekly.png) | ![Executivo mensal](assets/screenshots/executive.png) |

| Plano Consciente | Orçado vs Realizado |
|:----------------:|:-------------------:|
| ![Plano Consciente](assets/screenshots/big4.png) | ![Orçado vs Realizado](assets/screenshots/monthly-spending.png) |

| Orçamento e projeção |
|:--------------------:|
| ![Orçamento e projeção](assets/screenshots/budget-forecast.png) |

</details>

## Instalação

Você precisa de um computador ou servidor ligado o dia todo, com [Docker](https://docs.docker.com/engine/install/) e o Compose. As imagens servem para `amd64`.

| Sua situação | Use |
|---|---|
| Ainda não tenho o Actual Budget | [Imagem completa](#começar-do-zero): os dois programas num container só |
| Já tenho o Actual Budget no ar | [Só o Actual+](#já-tenho-o-actual-budget) |
| Quero os dois em containers separados, ou HTTPS com Caddy ou Tailscale | [Dois containers](#dois-containers) |

### Começar do zero

```bash
mkdir actualplus && cd actualplus
curl -fLO https://github.com/actualplus/actualplus/releases/latest/download/compose.completo.yaml
docker compose -f compose.completo.yaml up -d
```

1. Abra o Actual Budget em `http://localhost:5006`, defina a senha dele e crie o orçamento com as contas que vai usar. As contas e categorias de reserva e de investimento são opcionais.
2. Veja a senha inicial do Actual+ no log. O container leva alguns segundos para iniciar; se ainda não aparecer nada, repita o comando:

   ```bash
   docker compose -f compose.completo.yaml logs | grep "Primeiro acesso"
   ```

3. Abra o Actual+ em `http://localhost:8765`, entre com essa senha e escolha uma nova.
4. Siga a [configuração inicial](#configuração-inicial). O endereço do servidor já vem preenchido.

### Já tenho o Actual Budget

O servidor precisa estar na **mesma versão** indicada nas notas da [release](https://github.com/actualplus/actualplus/releases/latest) do Actual+. Faça um backup dele antes.

```bash
mkdir actualplus && cd actualplus
curl -fLO https://github.com/actualplus/actualplus/releases/latest/download/compose.simples.yaml
docker compose -f compose.simples.yaml pull
docker compose -f compose.simples.yaml up -d
docker compose -f compose.simples.yaml logs | grep "Primeiro acesso"
```

A última linha mostra a senha inicial; se ainda não aparecer, aguarde alguns segundos e rode-a de novo. Abra `http://localhost:8765`, entre com a senha mostrada, escolha uma nova e siga a [configuração inicial](#configuração-inicial). No endereço do servidor:

- em outro computador, use o endereço HTTPS dele;
- no mesmo computador, use `http://host.docker.internal:5006`. O Actual Budget precisa aceitar conexões do Docker (escutar em `0.0.0.0` ou no IP da ponte, `172.17.0.1`), não só em `127.0.0.1`.

### Dois containers

```bash
git clone https://github.com/actualplus/actualplus.git && cd actualplus
git checkout "$(git describe --tags --abbrev=0)"
docker compose pull
docker compose up -d
docker compose logs actualplus | grep "Primeiro acesso"
```

A última linha mostra a senha inicial; se ainda não aparecer, aguarde alguns segundos e rode-a de novo. Crie a senha e o orçamento do Actual Budget, com as contas que vai usar, antes de abrir o Actual+. Na configuração inicial, o servidor é `http://actual:5006`.

### Configuração inicial

O orçamento escolhido precisa ter pelo menos uma conta aberta. Reserva e investimento são opcionais. Para cada um que usar, escolha uma conta e uma categoria que já existam no Actual Budget.

1. Informe o endereço e a senha do Actual Budget e clique em **Buscar orçamentos**. Para endereços internos do Docker, o assistente sugere um endereço editável para o navegador.
2. Escolha o orçamento e o papel de cada conta. Use **Não incluir** para deixar uma conta fora.
3. Salve e abra o **Dashboard**. Ele mostra que os dados estão sendo preparados durante o primeiro download e se atualiza quando o orçamento estiver pronto.

Pilares sem conta aparecem como **Não configurado**. Você pode adicioná-los pela aba **Contas** da **Configuração**. O **Endereço do Actual Budget no navegador**, destino do botão **Abrir Actual Budget**, também pode ser editado na **Configuração**, aba **Conexões**, em **Avançado**. Use o endereço que você abre no navegador, como `http://localhost:5006`. As URLs `http://actual:5006` e `http://host.docker.internal:5006` são para a conexão do Actual+ no Docker.

Credenciais da API da Pluggy, e-mail, notificações, IA, metas e o conector para Claude e ChatGPT também são opcionais.

### Conectar os bancos

Os bancos são ligados **dentro do Actual Budget**. No Actual Budget 26.12, habilite a integração experimental da Pluggy nas configurações avançadas e siga *Adicionar conta → Configurar sincronização*; o passo a passo está na [documentação do Actual Budget](https://actualbudget.org/docs/advanced/bank-sync/pluggyai/). O Actual+ importa o que chega lá e nunca vê a senha do banco; as credenciais da API da Pluggy no Actual+ continuam opcionais. Com Client ID/Secret, também dá para usar **Conectar banco** (widget da Pluggy) e **Vincular contas**.

### Acessar pelo celular

Por segurança, as portas só respondem no próprio computador. O app instalável e as notificações exigem HTTPS. **Troque a senha inicial antes de abrir o acesso.**

| Opção | Comando | O que precisa |
|---|---|---|
| Caddy | `docker compose --profile caddy up -d` | `ACTUALPLUS_DOMAIN` e `ACTUAL_DOMAIN` no `.env`, DNS apontando para o host e portas 80/443 abertas; o Caddy obtém os certificados. Sem os domínios, usa `actualplus.localhost` e `actual.localhost` com CA interna, só para testar na própria máquina |
| Tailscale | `docker compose --profile tailscale up -d` | `TS_AUTHKEY` no `.env`, MagicDNS e HTTPS habilitados na tailnet. O Actual+ fica em `https://actualplus.<tailnet>.ts.net` e o Actual Budget na porta 8443 |
| HTTP na LAN | `BIND_ADDRESS=0.0.0.0` no `.env` | Abre o Actual+ (8765) em HTTP, sem PWA nem Web Push. Expõe também a porta 5006, mas o Actual Budget só abre com HTTPS. Use apenas em rede de confiança: as senhas trafegam sem cifra e, sem proxy, o cliente pode forjar o IP do limite de tentativas de login |

Caddy e Tailscale valem para a instalação de [dois containers](#dois-containers). Nas outras, ponha o seu proxy com HTTPS na frente da porta 8765 e, na imagem completa, também da 5006.

### Problemas comuns

| O que acontece | O que fazer |
|---|---|
| O Actual Budget não abre em outro aparelho | Ele exige HTTPS fora de `localhost`. Veja [Acessar pelo celular](#acessar-pelo-celular) |
| "Não foi possível conectar ao Actual Budget. Detalhe técnico: Authentication failed: network-failure" ao informar o servidor | Dentro do container, `localhost` é o próprio container. Use o endereço indicado na sua forma de instalar |
| `sdk_version_mismatch` em `/api/health` | O Actual Budget está em outra versão. Use a indicada nas notas da release |
| Outro erro | `docker compose logs` (com o `-f` do seu arquivo). Confira se não há dados pessoais e [abra uma issue](https://github.com/actualplus/actualplus/issues) |

### Atualizar

Os dados ficam em volumes, que sobrevivem à troca dos containers. **Nunca use `docker compose down -v`: o `-v` apaga os volumes.**

Na pasta da instalação, rode primeiro a linha do seu caso (vale para todos os comandos desta seção, no mesmo terminal, em bash ou zsh):

| Instalação | Comando |
| --- | --- |
| Dois containers (`compose.yaml`) | `export COMPOSE_FILE=compose.yaml; services=(actualplus actual)` |
| Imagem completa | `export COMPOSE_FILE=compose.completo.yaml; services=(actualplus)` |
| Só o Actual+ (`compose.simples.yaml`) | `export COMPOSE_FILE=compose.simples.yaml; services=(actualplus)` |

1. Faça o backup dos volumes. Os containers são parados e a cópia vai para uma pasta nova, `backup-<data>-<hora>` (ela contém senhas e dados financeiros):

   <!-- readme:backup -->
   ```bash
   (
     set -e
     umask 077
     test "${#services[@]}" -gt 0
     docker compose stop
     backup="backup-$(date +%Y%m%d-%H%M%S)"
     mkdir "$backup"
     for service in "${services[@]}"; do
       docker cp "$(docker compose ps -aq "$service")":/data "$backup/$service"
     done
     echo "$backup"
   )
   ```

2. Use os `compose*.yaml` da versão nova: `git fetch --tags && git checkout v<versão>`, ou os arquivos anexados à release, e `ACTUALPLUS_VERSION=<versão>` no `.env`. Os arquivos da release vão na **mesma pasta** da instalação: em outra pasta o Compose cria volumes vazios e os dados parecem perdidos. O `compose.yaml` precisa do `compose.simples.yaml` ao lado.
3. Suba a versão nova:

   ```bash
   docker compose pull && docker compose up -d
   ```

#### Restaurar um backup

Para voltar de uma atualização, use antes os `compose*.yaml` e a `ACTUALPLUS_VERSION` da versão anterior. Informe a pasta do backup:

```bash
backup=backup-AAAAMMDD-HHMMSS
```

Depois de `docker compose down` ou numa máquina nova, rode `docker compose create` antes de restaurar.

O comando abaixo para os containers, guarda o estado atual em `backup-before-restore-<data>-<hora>`, **substitui** o conteúdo dos volumes pelo do backup e devolve os arquivos ao usuário do container (`1000:1000`):

<!-- readme:restore -->
```bash
(
  set -e
  umask 077
  test "${#services[@]}" -gt 0
  test -n "$backup"
  backup="$(CDPATH= cd -- "$backup" >/dev/null && pwd)"
  for service in "${services[@]}"; do test -n "$(ls -A "$backup/$service")"; done
  docker compose stop
  current="backup-before-restore-$(date +%Y%m%d-%H%M%S)"
  mkdir "$current"
  for service in "${services[@]}"; do
    docker cp "$(docker compose ps -aq "$service")":/data "$current/$service"
  done
  for service in "${services[@]}"; do
    docker compose run --rm --no-deps -T --user root -v "$backup/$service:/backup:ro" \
      --entrypoint sh "$service" -c \
      'test -n "$(ls -A /backup)" && find /data -mindepth 1 -delete && cp -a /backup/. /data/ && chown -R 1000:1000 /data'
  done
  echo "$current"
)
```

Depois, suba com `docker compose up -d`.

**Com Actual Budget próprio** (`compose.simples.yaml`): mantenha o servidor na versão indicada nas notas da release e atualize os dois juntos. Se as versões divergirem, `/api/health` responde 503 com `"error":"sdk_version_mismatch"` e as versões esperada e encontrada, e o log diz o mesmo; o container continua no ar, sem reiniciar. O auto-reparo do SDK não funciona na imagem Docker.

<details>
<summary><strong>Instalar sem Docker (Node.js e systemd)</strong></summary>

Precisa do Node.js 24 e de um Actual Budget na versão do `@actual-app/api` do `package.json`. Na pasta do código:

```bash
npm ci
npx playwright install chromium
cp .env.example .env
node sync.js --hash-password        # cole a linha impressa no .env e ponha FRONTEND_ENABLE=1
node sync.js --daemon               # abra http://<ip>:8765 e siga a Configuração
```

Para rodar como serviço, ajuste `WorkingDirectory` e `ExecStart` em
`scripts/actualplus.service` (o exemplo usa `/opt/actualplus`) e acrescente `User=<seu usuário>` em
`[Service]`; sem isso o serviço roda como root e lê `/root/.cache/actualplus`, não a sua configuração. Depois:

```bash
sudo cp scripts/actualplus.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now actualplus
journalctl -fu actualplus
```

Depois de atualizar o código: `npm ci --omit=dev` e `systemctl restart actualplus` — o daemon
não recarrega sozinho, e trocar a versão major do Node exige o `npm ci` (o `better-sqlite3`
é binário nativo).

Passo a passo mais detalhado, incluindo a vinculação da Pluggy no Actual Budget: [SETUP.md](SETUP.md). Em inglês: [SETUP.en.md](SETUP.en.md).

</details>

<details>
<summary><strong>Construir as imagens a partir do código</strong></summary>

```bash
docker compose up -d --build                                    # dois containers
docker compose -f compose.simples.yaml up -d --build            # só o Actual+

docker build -t actualplus-base .                               # imagem completa
docker build -f Dockerfile.completo -t actualplus-completo .
ACTUALPLUS_COMPLETO_IMAGE=actualplus-completo docker compose -f compose.completo.yaml up -d
```

</details>

## Feito por IA

**Todo o código do Actual+ foi escrito por IA**, principalmente Claude (Anthropic), com participação de Codex (OpenAI) e DeepSeek. Uma pessoa decide o que o produto faz, define as regras e usa o sistema no próprio orçamento, mas não escreve o código.

**Como o código é conferido:** as mudanças passam por testes automatizados e as maiores ou mais delicadas são revisadas por um modelo diferente do que as escreveu. Isso reduz erros, mas não equivale a uma auditoria humana.

**Antes de usar:**

- Confira os números importantes com o banco. Saldos, projeções e imposto de renda podem estar errados.
- Faça backup do Actual Budget: o Actual+ também grava nele.
- Não exponha o sistema direto na internet. Veja o [SECURITY.md](SECURITY.md).
- Nada aqui é recomendação financeira, contábil ou tributária.

O software é fornecido como está, sem garantia, nos termos da [licença MIT](LICENSE). Se isso incomoda, o código está aberto para você ler. Se achar um erro, [conte para a gente](https://github.com/actualplus/actualplus/issues).

## Para onde vão seus dados

O Actual+ não tem servidor próprio nem telemetria. Tudo o que sai da sua máquina
vai para um serviço que você configurou, com a sua credencial — exceto as consultas públicas da tabela (BCB, ANBIMA, CoinGecko e GitHub) e o teste de internet:
a cada ciclo o daemon abre uma conexão com `api.pushover.net` e `api.pluggy.ai`, sem enviar
dados; eles veem o IP.

| Destino | O que recebe | Quando | Como desligar |
|---|---|---|---|
| Actual Budget (seu servidor) | Leitura e escrita do orçamento | Todo tick | — |
| API oficial da Pluggy (opcional) | Consulta de saldo, faturas, dívidas, investimentos, identidade, consentimentos e arquivo pelos itens configurados ou pelas conexões feitas com Conectar banco | Janelas completas | Deixe Client ID/Secret em branco; o bank sync do Actual continua |
| LLM (Anthropic, OpenAI, DeepSeek ou LLM local compatível com OpenAI) | O conteúdo do Resumo semanal e do Executivo mensal (valores, categorias, maiores transações, agenda) para as leituras; descrição, valor, data e conta das transações sem categoria ou sem favorecido para as sugestões; os PDFs que você enviar (holerite, extratos de dívida e de FGTS), lidos só pela Anthropic ou pela OpenAI (DeepSeek e LLM local não recebem PDF); no Pergunte, após sua autorização: a pergunta e os dados consultados (saldos, lançamentos, dívidas, holerites, IRPF) | Semanal, mensal, janelas completas, no envio de um PDF e no Pergunte | Deixe a API key em branco (no LLM local, a URL e o modelo) |
| Pushover | Falhas e, na falta do Web Push, alertas, com valores | Conforme `notify.*` | `notify.errors` = `email` ou `off`; alertas exigem Web Push |
| Servidor SMTP | Os relatórios por e-mail e os avisos de erro, com valores | Conforme `notify.*` | Relatórios: `notify.*` = `off`; avisos: `notify.errors` = `pushover` ou `off` |
| Serviço de push do aparelho (Apple/Google) | Notificação cifrada de ponta a ponta (RFC 8291); o serviço só vê o tamanho e a hora | Transações novas e alertas | `webpush.enable` desligado |
| BCB, ANBIMA e CoinGecko | Nenhum dado seu, só a consulta pública de indicadores, feriados e criptomoedas (com a sua chave da CoinGecko, se você informar uma) | Janelas completas | — |
| Mercado Livre e Mercado Pago (opcional) | Consulta das suas compras e pagamentos, com a autorização que você deu | Depois de conectar | Desconecte na Configuração |
| Amazon Brasil (opcional, experimental) | Consulta dos seus pedidos e pagamentos, com a sessão que você colou | Depois de conectar | Desconecte na Configuração |
| Claude ou ChatGPT (conector MCP) | O resultado das ferramentas que o assistente chamar: valores, datas, categorias, contas, favorecidos e notas | Só quando você conversa e depois de autorizar | `mcp.enabled` desligado (padrão), revogar em Configuração ou encerrar todas as sessões em Sobre |
| GitHub | Nenhum dado seu, só o IP do servidor na consulta pública da release mais recente, para avisar no sino | No máximo uma vez por dia | Desligue o aviso em Configuração, aba Sistema |
| Registry do npm | A versão do servidor Actual, para conferir se o SDK existe | Só com `actual.sdkAutoRepair` ligado | Padrão desligado |

## Documentação

- [SETUP.md](SETUP.md): Pluggy, captura do Apple Pay, demo e conector, passo a passo
- [Referência](docs/referencia.md): comandos, configuração, horários, segurança, backup e arquitetura
- [PARAMETERS.md](PARAMETERS.md): cada parâmetro da Configuração
- [MCP.md](MCP.md): conector para Claude e ChatGPT
- Apresentação "Actual+ por dentro", com a arquitetura e o processo: [PDF](https://actualpl.us/apresentacao/actualplus-por-dentro.pdf) e [PowerPoint](https://actualpl.us/apresentacao/actualplus-por-dentro.pptx)
- [CHANGELOG.md](CHANGELOG.md) e [releases](https://github.com/actualplus/actualplus/releases): o que mudou

## Contribuir e relatar problemas

Dúvidas e defeitos vão nas [issues](https://github.com/actualplus/actualplus/issues). Para mandar código, leia o [CONTRIBUTING.md](CONTRIBUTING.md). Falha de segurança **não** vai em issue: siga o [SECURITY.md](SECURITY.md).

## Licença

[MIT](LICENSE). O Actual+ é um projeto da comunidade, sem vínculo oficial com o Actual Budget.
