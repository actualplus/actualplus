# Initial configuration

[Português](SETUP.md) · **English**

## 1. Install dependencies

Requires Node.js 24.

```bash
npm install
npx playwright install chromium
```

The second command downloads the Chromium (~110 MB) used for email charts and UI tests. It is only
needed once; repeat it when an update changes Playwright.

## 2. Prepare the bootstrap and open the configuration page

```bash
cp .env.example.en .env
node sync.js --hash-password    # optional: sets a password through .env
```

In Docker, run `docker compose up -d --build` (or
`docker compose -f compose.simples.yaml up -d --build` to start only Actual+ against an Actual
Budget you already have), open `http://localhost:8765` and sign in with the random initial password shown in the first startup log (`docker compose logs`; it may take a few seconds to appear — repeat the command if it is not there yet). The first screen
requires a new password of at least 12 characters before it unlocks configuration. The hash is saved
automatically in the volume and reused across restarts. Change it before exposing the service to the
internet.

Outside Docker, enable the frontend with `FRONTEND_ENABLE=1`. The first access works the same way.
To set a password through the environment, use `FRONTEND_PASSWORD_HASH='scrypt$…'`; the explicit
value takes precedence. Behind a reverse proxy (Caddy, nginx, Tailscale serve), also set
`FRONTEND_TRUST_PROXY=1`. All remaining configuration lives in `~/.cache/actualplus/parameters.json`
and is edited on the `/configuracao` page — the Actual server and budget, accounts, categories,
goals, notifications, LLM, Pluggy, email and Web Push. In setup, enter only the Actual Budget server
and password: click **Find budgets** to list the available budgets. Choose one to load accounts by
name and classify them. There is no need to locate a Sync ID or account IDs.
The budget must have open accounts, including an emergency fund account and an investment account,
and both emergency fund and investment categories. A new budget only comes with the default
categories in English (`Food`, `General`, `Bills`, `Bills (Flexible)`, `Savings`, `Income` and
`Starting Balances`); `Savings` can be the emergency fund one. The assistant does not create
accounts or categories. When you save, automatic sync follows the scheduled times; use **Sync now**
on the final screen to download the budget now and open the Dashboard after it finishes. The
**Actual Budget browser address** field lives on the Configuration page, not in the assistant
(section 7).
The reference for each parameter is in [PARAMETERS.en.md](PARAMETERS.en.md).

```bash
node sync.js --daemon
# open http://<ip>:8765/configuracao
```

On the first run the daemon starts with ticks paused until configuration is valid.

The Actual server URL and the base URL of cloud LLM providers must be `https://`; `http://` is accepted
only for a local or internal network address — `localhost`, `host.docker.internal`, a private IP,
Tailscale or a name without a dot, such as Docker's `http://actual:5006`. The Custom provider accepts
`http://` for `localhost` and your LAN IP.

Actual+ verifies the certificate of every HTTPS connection, including the Actual server. If your
server uses a self-signed certificate or one from a private CA, trust it at the system level: point
`NODE_EXTRA_CA_CERTS` to the `.pem` file in the process environment (in the systemd service,
`Environment=NODE_EXTRA_CA_CERTS=/path/ca.pem`). `.env` does not work for this: Node reads that
variable at startup, before `.env` is loaded.

If you come from a version that stored everything in `.env`, use
`node scripts/migrate-env-to-parameters.js --dry-run` and then run it without `--dry-run`.

### Pluggy / Actual Budget (optional)

Link each bank through Pluggy **inside Actual Budget**. In Actual Budget 26.12, Pluggy is an
experimental integration: enable it in the advanced settings and follow *Add account → Set up bank
sync*. The walkthrough is in the [Actual Budget
documentation](https://actualbudget.org/docs/advanced/bank-sync/pluggyai/).
Actual+ periodically imports the statement that Actual Budget already has, without opening a
browser or forcing collection. When you need fresher data, trigger collection manually in
[Passport](https://passport.pluggy.ai); then use the **Budget data** button in the top bar (or
`node sync.js --import-pluggy`), which imports what was collected, saves it to the server and
downloads the updated budget.

In `/configuracao` → Pluggy, official API credentials (`Client ID`/`Client Secret`, optional) and
item IDs only feed complementary reads (consents, bills, loans, investments, balance, identity and
archive). With Client ID/Secret, you can also use **Connect bank** (the Pluggy widget) and **Link
accounts**. To enter the IDs manually, copy each original item ID from the Dashboard (Applications →
your application → Demo → Connected Items) or the Passport guide. The personal API does not list
items (`GET /v2/items` is unavailable); do not use the aggregator ID from `/accounts/{id}`. Without
these credentials, Actual Budget's bank sync keeps working normally.

### Pushover, LLM and email (optional)

- **Pushover:** user and token from [pushover.net](https://pushover.net).
- **LLM:** `anthropic` (default), `openai`, `deepseek` (official platform) or `custom` (local
  OpenAI-compatible LLM: Ollama, LM Studio, llama.cpp, vLLM). The Custom provider asks for a base
  URL, model and, if the server requires it, a key; the default timeout is longer because local
  models are slow. You can also pick a backup provider (optional, different from the primary).
  The **Test connection** button checks URL, key and model without saving. Writes the Weekly
  Summary and Monthly Executive readings (`prompts/`) and suggests a category and payee.
  Reading PDFs (payslip, debt and FGTS statements) requires Anthropic or OpenAI, the latter with a
  model that accepts images.
- **Email:** SMTP server, sender and recipient.

## 3. Test without really running

```bash
node sync.js --dry-run --no-notify
```

Even with the daemon running, `--dry-run` runs immediately and writes or sends nothing, not even with force or import options.

## 4. Verify statement import

Actual Budget's bank sync does not depend on a catalog or old portal credentials.
The dry run does not test the import (in a dry run the import is skipped on every account); use
`--import-pluggy` and check the result.

To manually import already collected data (after requesting collection in Passport):

```bash
node sync.js --import-pluggy
```

## 5. Run

```bash
node sync.js --daemon    # recommended: keeps the SDK alive between ticks
node sync.js             # one full sync
```

## 6. Run as a service

Adjust `WorkingDirectory` and `ExecStart` in `scripts/actualplus.service` to your path (the example
uses `/opt/actualplus`) and add `User=<your user>` to `[Service]`; without it the service runs as root
and reads `/root/.cache/actualplus`, not your configuration. Then install it:

```bash
sudo cp scripts/actualplus.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now actualplus.service
journalctl -fu actualplus
```

After updating the code, `npm ci --omit=dev` and `systemctl restart actualplus`: the daemon does not
reload on its own.

## 7. Access the frontend

The daemon serves the dashboard and the configuration page on the LAN/Tailscale at
`http://<ip>:8765`. To install it as a PWA on iPhone and Android and receive Web Push, serve it over
HTTPS (see the Caddy and Tailscale options in the README). If the configured Actual server URL does
not open in the browser, fill in **Actual Budget browser address** on the Configuration page.

## 8. Audit Envelope readiness (read-only)

Before approving a mode change, run this against a consistent copy of the SQLite database. The
auditor does not call `downloadBudget` and opens the file in readonly mode:

```bash
node scripts/audit-envelope-readiness.js
node scripts/audit-envelope-readiness.js --json
```

`/api/health` reports only the mode and whether the selected table is available. After
authentication, `/api/diagnostics` shows snapshot age/duration and operational counters, without
payee names or transactions.

For a complete acceptance run — including a consistent backup, Tracking baseline, controlled switch,
`carry-in`/overspending scenarios and rollback — use `npm run envelope:migrate` (`-- help` lists the
commands, in change order). Do not change the mode by editing SQLite tables directly.

## 9. Apple Pay capture (iPhone)

The iPhone Shortcuts app can notify Actual+ as soon as you pay with Apple Pay,
before the bank sync for the day. The purchase is created as an expense, uncleared
and without `imported_id`; when the bank import arrives, Actual's fuzzy match
merges the two (±7 days, same amount).

In the Configuration page, **Automation** tab, **Receive Apple Pay purchases?** card:

1. Set the **cap per purchase** (anything above it is refused) and after how many
   days the daemon warns that a Wallet purchase still has **no match** in the bank.
2. Under **Devices**, create one token per iPhone. The token text is shown only
   once; the server stores only its hash. Revoke the token if the device is
   lost — the Shortcut using it stops working immediately.
3. Under **Wallet cards**, map the name Wallet shows (e.g. `Cartão Principal`,
   `Cartão Inter`) to the Actual account where the purchase should be recorded.
   A purchase from an unmapped card is not written: it waits in **To classify**,
   where you choose the account and record it with one click.

### Build the Shortcut

With the **Ready-made Shortcut link** filled in on the Configuration page, use **Install ready-made
Shortcut** in the iPhone capture panel; it already comes with the URL and token questions. If you
prefer to build it yourself (or there is no link), on the iPhone: **Shortcuts → Automation → ＋ →
Transaction**, choose the cards and turn on **Run Immediately** (turn off **Ask Before Running**).
Add **Get Contents of URL**:

- URL: `https://YOUR-SERVER/api/captura`
- Method: `POST`
- Header: `Authorization` = `Bearer <token created in Configuration>`
- Body: JSON with the fields below (use the variables the **Transaction**
  automation provides for amount, merchant, card and name).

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

`valor` accepts the Brazilian format (`R$ 1.234,56`, `1234,56`, with or without a
non-breaking space). `data` is the **device** date/time, ISO 8601 with a time
zone; a future date or one older than 30 days is not written and goes to **To
classify**. `id` is the stable key of the purchase (date/time + card + amount +
merchant): resending the same `id` hours later does not duplicate. Without `id`,
a short 2-minute window applies to token + card + amount + merchant.

### Offline and failover

The Shortcut does not retry on its own. If the POST fails (no network, server
down or during failover), append the purchase JSON to
`iCloud Drive/Atalhos/actualplus-pendentes.txt`. On the next successful run,
build a batch and send it at once:

```json
{ "origem": "wallet", "compras": [ { "id": "…", "valor": "…" }, { "id": "…", "valor": "…" } ] }
```

The response has one result per item (`gravada`, `duplicada`, `a-classificar`,
`ja-importada` or `recusada`) and the Shortcut only deletes the file after a 200.
A batch accepts up to 50 items. The pending file is plain text in iCloud: treat it
as financial data.

If the bank import arrives **before** the purchase (phone delayed), the server
looks for an already imported transaction with the same amount within ±7 days in
the mapped account and does not write again — it answers `ja-importada`.

### Known limitations

- Only **contactless purchases on the iPhone**. Apple Watch, online purchases,
  physical card, Pix and automatic debit do not trigger the automation.
- Installment purchases: Wallet sends the total and the bank sends the
  installment. Nothing is merged and the "no match" warning points to the case;
  there is no automatic fix.
- Refunds and cards without sync also appear in the "no match" warning. The
  warning only lists: it never deletes or changes an entry.
- Use HTTPS when the server is exposed outside the LAN/Tailscale. The token is
  the device credential: anyone holding it can write expenses to the mapped
  accounts.

## 10. Public demo

`compose.demo.yaml` runs an isolated demo — an Actual Budget and an Actual+ with
100% fictional data (the persona in `tools/screenshots/demo/`), already
configured and with no forced password change. It is for demonstration, not for
real use: the budget is recreated and nothing a visitor does is preserved.

```bash
docker compose -f compose.demo.yaml up -d
```

- Actual+: http://127.0.0.1:8865 (`DEMO_ACTUALPLUS_PORT` changes the port).
- Actual Budget: http://127.0.0.1:5106 (`DEMO_ACTUAL_PORT` changes the port).
- Password `actualplus` on both. The ports listen on `127.0.0.1` only: HTTPS
  proxying and DNS are the operator's job.

The `semear` service creates the budget on first start (Actual+ only starts
after it succeeds). To reset the demo every day with the containers running:

```bash
docker compose -f compose.demo.yaml exec actualplus node tools/demo/semear.js --reset
```

The command deletes the demo budget and the Actual+ local stores, seeds the book
again with the dates shifted to today (the persona keeps salary on the 5th,
card statement on the 5th, closing on the 28th, schedules in the future) and
restarts the daemon so it downloads the new budget. The shift rule lives at the
top of `tools/demo/deslocamento.js`. Schedule it with cron or a systemd timer on
the host; the demo itself has no timer.

**What is turned off** (and why): Open Finance/Pluggy, AI (Pergunte and any LLM
call), email/SMTP, Web Push, Amazon and Mercado Livre, and the scheduled sync.
The demo mode blocks the calls in code (`lib/demo.js`), not just by clearing
keys: no request leaves the installation. Those screens show "unavailable in the
demo" instead of an error, the Actual Budget address cannot be edited from
Settings and there is no password change. The Mercado page indicators are empty
(not collected in the demo).

The mode only turns on with `ACTUALPLUS_DEMO=1` (the compose file sets it). On a
real installation the variable does not exist and nothing changes.

## 11. MCP connector (Claude and ChatGPT)

The read-only connector lets Claude and ChatGPT query this instance (see [MCP.md](MCP.md), in Portuguese). They call
Actual+ from their own servers, so the instance needs a **public HTTPS address with a valid certificate**. The local
network or the tailnet alone are not enough.

Two ways to publish it:

- **Caddy with your own domain**: the `caddy` profile in `compose.yaml` with `ACTUALPLUS_DOMAIN` in `.env`, DNS
  pointing to the host and ports 80/443 open. Caddy forwards every path to Actual+.
- **Tailscale Funnel**: publishes a local port at `https://<machine>.<tailnet>.ts.net`, reachable from the internet.
  On the host: `tailscale funnel --bg 8765` (Funnel must be allowed in the tailnet policy). Plain `tailscale serve`
  stays inside the tailnet and does not work for the connector.

If the tunnel or proxy exposes only the connector paths, with a closed list (for example `https://mcp.example.com`),
use that address in the **connector public URL** field, inside the connector card: the dashboard public URL keeps the
address the emails already use, and only MCP goes through the new address.

Then:

1. Set `FRONTEND_TRUST_PROXY=1` in `.env` (in the compose files the value is already fixed at 1; the proxy reports
   the client IP and HTTPS; the login attempt limit then applies per client). Restart Actual+.
2. In Settings → System → Access, fill in the **dashboard public URL** with `https://` and no path
   (`https://finance.example.com`). It is the address in the email links and the connector's when its own field is
   empty.
3. In Settings → System → Connector for Claude and ChatGPT, enable the connector and save. If the connector address
   is a different one (tunnel for MCP only), fill in the **connector public URL** first, also with `https://` and no
   path.
4. Check: `curl https://finance.example.com/.well-known/oauth-authorization-server` returns JSON with
   `"issuer": "https://finance.example.com"`, and `curl -i -X POST https://finance.example.com/mcp` returns 401 with
   `WWW-Authenticate`.
5. In Claude or ChatGPT, add the connector with the URL `https://finance.example.com/mcp`.

Paths the proxy must pass through unchanged (including the `Authorization` header): `/mcp`, `/oauth/authorize`,
`/oauth/token`, `/oauth/register`, `/.well-known/oauth-protected-resource`,
`/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server`, `/login` (authorization
asks for the Actual+ login when there is no session) and `/static/*` (consent page assets).

With the domain exposed, the Actual+ login is also reachable from the internet: use the strong password required on
first access. The login attempt limit and the global ceiling still apply.
