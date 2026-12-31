# Actual+

**An add-on for [Actual Budget](https://actualbudget.org), made for people with Brazilian bank accounts.**

Actual+ runs alongside your Actual Budget. It brings in bank transactions, checks the balance against what the bank reports, shows how much you can still spend and warns you before money runs short. It runs on your own server, in English or Brazilian Portuguese, and is open source.

[![Release](https://img.shields.io/github/v/release/actualplus/actualplus?label=release)](https://github.com/actualplus/actualplus/releases/latest)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Code 100% AI](https://img.shields.io/badge/code-100%25%20AI-blueviolet)](#built-by-ai)

**English** · [Português](README.md) · [Website](https://actualpl.us/en/) · [Demo](https://demo.actualpl.us) (password `actualplus`) · [Installation](#installation)

![Actual+ dashboard in the browser](assets/screenshots/en/dashboard.png)

> Screenshots and the demo use fictional data.

## What it does

- **Banks:** several times a day, imports the transactions that reach Actual Budget through [Pluggy](https://passport.pluggy.ai) (Brazilian Open Finance) and compares each account balance with the bank's.
- **How much can I spend:** works out the daily allowance until the next payday, after scheduled bills, card statements and contributions.
- **Conscious Plan:** splits income into Fixed, Guilt-free, Emergency fund and Investments and shows what went past its target.
- **Projection:** day-by-day balance for the next 60 days and a view of the current month plus 12, with simulations of purchases and debt payoff.
- **Schedules, cards and debt:** what is due, what is overdue, statements, installments, interest and outstanding balances.
- **Payslip and income tax:** reads the Brazilian payslip, checks it against the deposit and estimates the year's income tax.
- **Alerts:** phone notifications and email reports, from the daily summary to the annual review.
- **Phone app:** installs from the browser on iPhone and Android and opens offline with the latest data.
- **Optional AI:** suggests categories and writes the weekly and monthly readings. Works with Anthropic, OpenAI, DeepSeek or a local model.
- **Claude and ChatGPT:** a read-only [MCP](MCP.md) connector answers questions about your budget.

Actual+ does not replace Actual Budget, where the budget stays, and makes no payments or transfers. It is built for one person per installation.

<details>
<summary><strong>See the screens</strong></summary>

| Dashboard | Accounts | Transactions |
|:---------:|:--------:|:------------:|
| ![Dashboard mobile](assets/screenshots/en/mobile-dashboard.png) | ![Accounts mobile](assets/screenshots/en/mobile-contas.png) | ![Transactions mobile](assets/screenshots/en/mobile-transacoes.png) |

| Reports | Import automation | About |
|:-------:|:-----------------:|:-----:|
| ![Reports mobile](assets/screenshots/en/mobile-relatorios.png) | ![Automation mobile](assets/screenshots/en/mobile-automacao.png) | ![About mobile](assets/screenshots/en/mobile-sobre.png) |

In the browser:

| Conscious Spending Plan | Schedules |
|:-----------------------:|:---------:|
| ![Conscious Spending Plan](assets/screenshots/en/plano.png) | ![Schedules](assets/screenshots/en/agendamentos.png) |

| Projection | Accounts |
|:----------:|:--------:|
| ![Projection](assets/screenshots/en/forecast.png) | ![Accounts](assets/screenshots/en/contas.png) |

| Transactions | Reports |
|:------------:|:-------:|
| ![Transactions](assets/screenshots/en/transacoes.png) | ![Reports](assets/screenshots/en/relatorios.png) |

In **Reports**, **Budgeted vs Actual** compares category spending with budgeted amounts. Payslip deductions stay out of this comparison because they have no budgeted amount.

In the month-by-month table of **Reports** and **Projection**, the **Accumulated** and **Average** columns show the period sum and average; in the Projection, only the 12 months after the month in progress. Balance rows show "—" in Accumulated so the same money is not counted more than once.

| Insights | Market | Import automation |
|:--------:|:------:|:-----------------:|
| ![Insights](assets/screenshots/en/insights.png) | ![Market](assets/screenshots/en/mercado.png) | ![Import automation](assets/screenshots/en/automacao.png) |

| Payslips | Payslips on the phone |
|:--------:|:---------------------:|
| ![Payslips](assets/screenshots/en/holerite.png) | ![Payslips on the phone](assets/screenshots/en/mobile-holerite.png) |

**Offline**, the app keeps showing the latest loaded data and tells you at the top how old it is:

| Desktop | Phone |
|:-------:|:-----:|
| ![Offline mode](assets/screenshots/en/offline.png) | ![Offline mode on the phone](assets/screenshots/en/mobile-offline.png) |

</details>

<details>
<summary><strong>See the email reports</strong></summary>

All in a dark theme, readable on a phone. Reports: email or off. Errors: Pushover, email, both, or off.

| Email | When | What it contains |
|---|---|---|
| Daily agenda | Morning | Today's and overdue schedules, daily allowance, categories near their cap |
| Daily summary | Last window of the day (default 22:00) | Today's spending against yesterday, where the money went, largest transactions, balances and indicators |
| Weekly summary | First business day after the week, in the evening | Reading of the week, weekly spending, accumulated Conscious Spending Plan, destination of expenses, largest categories against the previous week |
| Monthly executive | First business day of the month, in the evening | Reading of the month, income, expense, result, net worth, contributions, closing balances, pillars on one line, recurring payments and the work trip balance when there is activity and both categories are configured |
| Conscious Spending Plan | First business day of the month, in the evening | The four pillars of the closed month and their history |
| Budgeted vs Actual | First business day of the month, in the evening | Expense against the month's budget, income by source, pillars and categories with the largest deviations |
| Annual review | Second business day of the year, in the evening | Review of the closed year, including spending, debt, and work trips |
| Budget and projection | First business day of the month, in the evening | Projected margin for the next 12 months, the month's budget compared to typical spending by group and the largest deviations between budgeted and projected |

| Daily agenda | Daily summary |
|:------------:|:-------------:|
| ![Daily agenda](assets/screenshots/en/morning.png) | ![Daily summary](assets/screenshots/en/daily.png) |

| Weekly summary | Monthly executive |
|:--------------:|:-----------------:|
| ![Weekly summary](assets/screenshots/en/weekly.png) | ![Monthly executive](assets/screenshots/en/executive.png) |

| Conscious Spending Plan | Budgeted vs Actual |
|:-----------------------:|:------------------:|
| ![Conscious Spending Plan](assets/screenshots/en/big4.png) | ![Budgeted vs Actual](assets/screenshots/en/monthly-spending.png) |

| Budget and projection |
|:---------------------:|
| ![Budget and projection](assets/screenshots/en/budget-forecast.png) |

</details>

## Installation

You need a computer or server that stays on, with [Docker](https://docs.docker.com/engine/install/) and Compose. The images support `amd64`.

| Your situation | Use |
|---|---|
| I do not have Actual Budget yet | [Complete image](#starting-from-scratch): both programs in a single container |
| I already run Actual Budget | [Actual+ only](#i-already-run-actual-budget) |
| I want them in separate containers, or HTTPS with Caddy or Tailscale | [Two containers](#two-containers) |

### Starting from scratch

```bash
mkdir actualplus && cd actualplus
curl -fLO https://github.com/actualplus/actualplus/releases/latest/download/compose.completo.yaml
docker compose -f compose.completo.yaml up -d
```

1. Open Actual Budget at `http://localhost:5006`, set its password and create the budget with the accounts you will use. Emergency fund and investment accounts and categories are optional.
2. Find the initial Actual+ password in the log (the message is in Portuguese). The container takes a few seconds to start; if nothing appears yet, run the command again:

   ```bash
   docker compose -f compose.completo.yaml logs | grep "Primeiro acesso"
   ```

3. Open Actual+ at `http://localhost:8765`, sign in with that password and choose a new one.
4. Follow the [initial configuration](#initial-configuration). The server address is already filled in.

### I already run Actual Budget

The server must be on the **same version** stated in the notes of the Actual+ [release](https://github.com/actualplus/actualplus/releases/latest). Back it up first.

```bash
mkdir actualplus && cd actualplus
curl -fLO https://github.com/actualplus/actualplus/releases/latest/download/compose.simples.yaml
docker compose -f compose.simples.yaml pull
docker compose -f compose.simples.yaml up -d
docker compose -f compose.simples.yaml logs | grep "Primeiro acesso"
```

The last line shows the initial password; if nothing appears yet, wait a few seconds and run it again. Open `http://localhost:8765`, sign in with the password shown, choose a new one and follow the [initial configuration](#initial-configuration). For the server address:

- on another computer, use its HTTPS address;
- on the same computer, use `http://host.docker.internal:5006`. Actual Budget must accept connections from Docker (listen on `0.0.0.0` or on the bridge IP, `172.17.0.1`), not only on `127.0.0.1`.

### Two containers

```bash
git clone https://github.com/actualplus/actualplus.git && cd actualplus
git checkout "$(git describe --tags --abbrev=0)"
docker compose pull
docker compose up -d
docker compose logs actualplus | grep "Primeiro acesso"
```

The last line shows the initial password; if nothing appears yet, wait a few seconds and run it again. Set the Actual Budget password and create the budget, with the accounts you will use, before opening Actual+. In the initial configuration, the server is `http://actual:5006`.

### Initial configuration

Choose a budget with at least one open account. Emergency fund and investment accounts are optional. For each role you use, choose one account and a category that already exist in Actual Budget.

1. Enter the Actual Budget address and password and click **Find budgets**. For Docker-internal addresses, the assistant suggests an editable browser address.
2. Choose the budget and assign a role to each account. Use **Do not include** to leave an account out.
3. Save and open the **Dashboard**. It shows that data is being prepared during the first download and refreshes when the budget is ready.

Pillars without an account appear as **Not configured**. You can add them from **Configuration → Accounts**. The **Actual Budget browser address** used by **Open Actual Budget** can also be edited in **Configuration → Connections → Advanced**. Enter the address you open in your browser, such as `http://localhost:5006`. Actual+ uses `http://actual:5006` and `http://host.docker.internal:5006` to connect from Docker.

Pluggy API credentials, email, notifications, AI, targets, and the connector for Claude and ChatGPT are also optional.

### Connecting your banks

Banks are linked **inside Actual Budget**. In Actual Budget 26.12, enable the experimental Pluggy integration in the advanced settings and follow *Add account → Set up bank sync*; the walkthrough is in the [Actual Budget documentation](https://actualbudget.org/docs/advanced/bank-sync/pluggyai/). Actual+ imports what arrives there and never sees your bank password; Pluggy API credentials in Actual+ remain optional. With Client ID/Secret, you can also use **Connect bank** (the Pluggy widget) and **Link accounts**.

### Using it on your phone

For safety, the ports only answer on the computer itself. The installable app and notifications require HTTPS. **Change the initial password before opening access.**

| Option | Command | What it needs |
|---|---|---|
| Caddy | `docker compose --profile caddy up -d` | `ACTUALPLUS_DOMAIN` and `ACTUAL_DOMAIN` in `.env`, DNS pointing to the host and ports 80/443 open; Caddy obtains the certificates. Without the domains it uses `actualplus.localhost` and `actual.localhost` with an internal CA, for testing on the same machine only |
| Tailscale | `docker compose --profile tailscale up -d` | `TS_AUTHKEY` in `.env`, MagicDNS and HTTPS enabled on the tailnet. Actual+ is served at `https://actualplus.<tailnet>.ts.net` and Actual Budget on port 8443 |
| HTTP on the LAN | `BIND_ADDRESS=0.0.0.0` in `.env` | Opens Actual+ (8765) over HTTP, with no PWA or Web Push. It also exposes port 5006, but Actual Budget only opens over HTTPS. Use only on a trusted network: passwords travel unencrypted and, without a proxy, the client can forge the IP used for the login attempt limit |

Caddy and Tailscale apply to the [two-container](#two-containers) installation. For the others, put your own HTTPS proxy in front of port 8765 and, with the complete image, also port 5006.

### Common problems

| What happens | What to do |
|---|---|
| Actual Budget does not open on another device | It requires HTTPS outside `localhost`. See [Using it on your phone](#using-it-on-your-phone) |
| "Could not connect to Actual Budget. Technical detail: Authentication failed: network-failure" when entering the server | Inside the container, `localhost` is the container itself. Use the address given for your installation |
| `sdk_version_mismatch` in `/api/health` | Actual Budget is on another version. Use the one stated in the release notes |
| Another error | `docker compose logs` (with the `-f` of your file). Check it for personal data and [open an issue](https://github.com/actualplus/actualplus/issues) |

### Updating

Data lives in volumes, which survive replacing the containers. **Never run `docker compose down -v`: `-v` deletes the volumes.**

In the installation folder, first run the line for your setup (it applies to every command in this section, in the same terminal, bash or zsh):

| Installation | Command |
| --- | --- |
| Two containers (`compose.yaml`) | `export COMPOSE_FILE=compose.yaml; services=(actualplus actual)` |
| Complete image | `export COMPOSE_FILE=compose.completo.yaml; services=(actualplus)` |
| Actual+ only (`compose.simples.yaml`) | `export COMPOSE_FILE=compose.simples.yaml; services=(actualplus)` |

1. Back up the volumes. The containers are stopped and the copy goes to a new `backup-<date>-<time>` folder (it holds passwords and financial data):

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

2. Use the new version's `compose*.yaml`: `git fetch --tags && git checkout v<version>`, or the files attached to the release, and `ACTUALPLUS_VERSION=<version>` in `.env`. The release files go in the **same folder** as the installation: in another folder Compose creates empty volumes and your data looks lost. `compose.yaml` needs `compose.simples.yaml` next to it.
3. Start the new version:

   ```bash
   docker compose pull && docker compose up -d
   ```

#### Restoring a backup

To roll back an update, first go back to the previous version's `compose*.yaml` and `ACTUALPLUS_VERSION`. Set the backup folder:

```bash
backup=backup-YYYYMMDD-HHMMSS
```

After `docker compose down` or on a new machine, run `docker compose create` before restoring.

The command below stops the containers, saves the current state in `backup-before-restore-<date>-<time>`, **replaces** the volume contents with the backup and gives the files back to the container user (`1000:1000`):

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

Then start it with `docker compose up -d`.

**With your own Actual Budget** (`compose.simples.yaml`): keep the server on the version stated in the release notes and update both together. If they diverge, `/api/health` returns 503 with `"error":"sdk_version_mismatch"` and the expected and found versions, and the log says the same; the container stays up without restarting. SDK auto-repair does not work in the Docker image.

<details>
<summary><strong>Installing without Docker (Node.js and systemd)</strong></summary>

Requires Node.js 24 and an Actual Budget on the `@actual-app/api` version in `package.json`. In the code folder (the bootstrap example is [`.env.example.en`](.env.example.en)):

```bash
npm ci
npx playwright install chromium
cp .env.example.en .env
node sync.js --hash-password        # paste the printed line into .env and set FRONTEND_ENABLE=1
node sync.js --daemon               # open http://<ip>:8765 and follow the Configuration
```

To run it as a service, adjust `WorkingDirectory` and `ExecStart` in
`scripts/actualplus.service` (the example uses `/opt/actualplus`) and add `User=<your user>` to
`[Service]`; without it the service runs as root and reads `/root/.cache/actualplus`, not your configuration. Then:

```bash
sudo cp scripts/actualplus.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now actualplus
journalctl -fu actualplus
```

After updating the code: `npm ci --omit=dev` and `systemctl restart actualplus` — the daemon does
not reload on its own, and changing the Node major version requires `npm ci` (`better-sqlite3` is a
native binary).

A more detailed walkthrough, including linking Pluggy in Actual Budget: [SETUP.en.md](SETUP.en.md).

</details>

<details>
<summary><strong>Building the images from source</strong></summary>

```bash
docker compose up -d --build                                    # two containers
docker compose -f compose.simples.yaml up -d --build            # Actual+ only

docker build -t actualplus-base .                               # complete image
docker build -f Dockerfile.completo -t actualplus-completo .
ACTUALPLUS_COMPLETO_IMAGE=actualplus-completo docker compose -f compose.completo.yaml up -d
```

</details>

## Built by AI

**All of the Actual+ code was written by AI**, mainly Claude (Anthropic), with contributions from Codex (OpenAI) and DeepSeek. A person decides what the product does, sets the rules and uses it for their own budget, but does not write the code.

**How the code is checked:** changes go through automated tests, and the larger or more sensitive ones are reviewed by a different model from the one that wrote them. This reduces errors, but it is not equivalent to a human audit.

**Before you use it:**

- Check important numbers against your bank. Balances, projections and income tax may be wrong.
- Back up Actual Budget: Actual+ also writes to it.
- Do not expose the system directly to the internet. See [SECURITY.md](SECURITY.md) (in Portuguese).
- Nothing here is financial, accounting or tax advice.

The software is provided as is, without warranty, under the [MIT license](LICENSE). If that bothers you, the code is open for you to read. If you find a mistake, [let us know](https://github.com/actualplus/actualplus/issues).

## Where your data goes

Actual+ has no server of its own and no telemetry. Everything that leaves your machine goes to a
service you configured, with your credential — except the public lookups in the table (BCB, ANBIMA, CoinGecko and GitHub) and the internet check: each cycle the daemon
opens a connection to `api.pushover.net` and `api.pluggy.ai`, without sending data; they see your IP.

| Destination | What it receives | When | How to turn it off |
|---|---|---|---|
| Actual Budget (your server) | Read and write access to the budget | Every tick | — |
| Official Pluggy API (optional) | Balance, statements, debt, investments, identity, consents and archive lookups for configured items or connections made with Connect bank | Full windows | Leave Client ID/Secret blank; Actual's bank sync keeps working |
| LLM (Anthropic, OpenAI, DeepSeek or a local OpenAI-compatible server) | The contents of the Weekly Summary and Monthly Executive (values, categories, largest transactions, schedule) for the readings; description, amount, date and account of transactions without a category or payee for suggestions; the PDFs you upload (payslip, debt and FGTS statements), read only by Anthropic or OpenAI (DeepSeek and the local LLM never receive a PDF); in Pergunte, after your authorization: the question and the queried data (balances, transactions, debts, payslips, income tax) | Weekly, monthly, full windows, when you upload a PDF and in Pergunte | Leave the API key blank (for a local LLM, the URL and model) |
| Pushover | Failures and, without Web Push, alerts, including values | Per `notify.*` | `notify.errors` = `email` or `off`; alerts require Web Push |
| SMTP server | The email reports and error notices, including values | Per `notify.*` | Reports: `notify.*` = `off`; notices: `notify.errors` = `pushover` or `off` |
| Device push service (Apple/Google) | An end-to-end encrypted notification (RFC 8291); the service only sees the size and time | New transactions and alerts | `webpush.enable` off |
| BCB, ANBIMA and CoinGecko | None of your data, only public lookups of indicators, holidays and cryptocurrencies (with your CoinGecko key, if you enter one) | Full windows | — |
| Mercado Livre and Mercado Pago (optional) | Lookup of your purchases and payments, with the authorization you gave | After connecting | Disconnect on the Configuration page |
| Amazon Brazil (optional, experimental) | Lookup of your orders and payments, with the session you pasted | After connecting | Disconnect on the Configuration page |
| Claude or ChatGPT (MCP connector) | The result of the tools the assistant calls: amounts, dates, categories, accounts, payees and notes | Only while you chat, after you authorize it | `mcp.enabled` off (default), revoke on the Configuration page or end all sessions on About |
| GitHub | None of your data, only the server IP in the public lookup of the latest release, for the bell notice | At most once a day | Turn the notice off in Configuration, System tab |
| npm registry | The Actual server version, to check whether the SDK exists | Only with `actual.sdkAutoRepair` on | Off by default |

## Documentation

- [SETUP.en.md](SETUP.en.md): Pluggy, Apple Pay capture, demo and connector, step by step
- [Reference](docs/reference.en.md): commands, configuration, schedule, security, backup and architecture
- [PARAMETERS.en.md](PARAMETERS.en.md): every Configuration parameter
- [MCP.md](MCP.md): connector for Claude and ChatGPT (in Portuguese)
- "Actual+ por dentro" presentation, on architecture and process (in Portuguese): [PDF](https://actualpl.us/apresentacao/actualplus-por-dentro.pdf) and [PowerPoint](https://actualpl.us/apresentacao/actualplus-por-dentro.pptx)
- [CHANGELOG.md](CHANGELOG.md) and [releases](https://github.com/actualplus/actualplus/releases): what changed

## Contributing and reporting problems

Questions and bugs go to [issues](https://github.com/actualplus/actualplus/issues). To send code, read [CONTRIBUTING.md](CONTRIBUTING.md). Security flaws do **not** go in an issue: follow [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). Actual+ is a community project, not officially affiliated with Actual Budget.
