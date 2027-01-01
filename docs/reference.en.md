# Reference

**English** · [Português](referencia.md) · [Back to the README](../README.en.md)

Operating details of Actual+. To install, update and restore, see the [README](../README.en.md#installation).

## Usage

```bash
node sync.js --daemon          # long-running process: sleeps until the next window (what Docker runs)
node sync.js                   # one full sync, now
node sync.js --dry-run         # write or send nothing
```

With the daemon running, the commands below become **requests** to it (answered in ~1 s); without a
daemon, they run immediately. `--dry-run` is the exception: it runs immediately, even with the
daemon running and with any force or import option, and never queues a request. In Docker, replace `node sync.js` with
`docker compose -f <your file> exec actualplus node sync.js`.

```bash
node sync.js --force                      # everything, ignoring "nothing changed"
node sync.js --import-pluggy              # imports already collected data (no collection request)
node sync.js --import-account=<id>        # imports a single account linked to Pluggy
node sync.js --force-actual-sync          # full Actual Budget bank sync
node sync.js --force-morning-email        # daily agenda (same: -daily-, -weekly-, -monthly-,
node sync.js --force-big4-email           #   -big4-, -monthly-spending, -budget-)
node sync.js --monthly-email-of=YYYY-MM   # executive for a past month
```

The same actions are in the interface: the sync button at the top, per-account sync in Accounts and
**Resend** an email in About. A forced email is generated again with the current data and does not
count as the scheduled send of the day; if it does not go out (send failure, missing SMTP or a
channel turned off in Notifications), the command exits with code 1.

## Configuration

**Everything is configured on the `/configuracao` page**, saved to
`~/.cache/actualplus/parameters.json` (mode 0600). The password created on first access lives in
`frontend-credentials.json`, in the same directory, also mode 0600. The reference for each parameter
is in [PARAMETERS.en.md](../PARAMETERS.en.md), generated from the schema.

Under **Accounts and categories → Work trip categories**, choose an income category for per diem
and an expense category for spending and reimbursements. With both selected, the Monthly
executive shows per diem, reimbursements, gross spending and the balance (per diem +
reimbursements − gross spending) for months with activity, plus the balance from January through
the reported month.

`.env` holds only **9 bootstrap variables** — the recovery path: if `parameters.json` disappears or
becomes invalid, the daemon still starts and serves the page that repairs the rest. The English
example is [`.env.example.en`](../.env.example.en); the Portuguese one is
[`.env.example`](../.env.example).

```ini
TZ=America/Sao_Paulo         # optional for standalone commands; the daemon uses São Paulo
ACTUALPLUS_CACHE_DIR=        # optional; where parameters.json lives

FRONTEND_ENABLE=1            # serve the interface (and the configuration page itself)
FRONTEND_HOST=0.0.0.0
FRONTEND_PORT=8765
FRONTEND_PASSWORD_HASH=      # optional; without a hash, first login with the initial password from the log requires a change
FRONTEND_TRUST_PROXY=0       # 1 behind a reverse proxy (fixed at 1 in compose)

AB_DATA_DIR=                 # optional; Actual SDK cache
AB_DIRECT_DB_PATH=           # optional; direct SQL on db.sqlite
```

### Notification routing

Reports: `email` or `off`. Errors: `pushover`, `email`, `both`, or `off`. In **Alerts › Notifications**.

| Parameter | When | Default |
|---|---|---|
| `notify.errors` | Actual Budget failures | `pushover` |
| `notify.morning` · `notify.daily` | Once a day (morning · evening) | `email` |
| `notify.weekly` | Last sync window on the first business day after the Sunday–Saturday week closes | `email` |
| `notify.monthly` · `big4` · `spending` · `budget` | Last sync window on the first business day of the month; covers the closed month, except `budget`, which projects from the send date | `email` |
| `notify.annual` | Last sync window on the second business day of the year; covers the previous closed year | `email` |

In **Settings → Alerts**, you can enable or disable the Annual review. To send the review of the last closed year, use **About → Annual review → Resend**. **About** shows the last delivery. If automatic delivery fails, it is retried at the next full sync. Work trips appear when both categories are configured and there was trip activity during the year.

Both delivery paths cover January 1 through December 31 and use the observed months in the table, totals and Year in review. The review groups consecutive months by the signs of the result and cash, with monthly amounts and changes between groups. The monthly table includes cash after contributions and principal. Months before the available history are marked unavailable. The budget shows coverage and scores separately for income and spending and reconciles the actuals with the annual result. Any difference without a breakdown is shown. The debt service ratio uses median income from the prior three months, including months in the previous year, and flags months without a positive base. Payroll totals use matched credits by payment date. Fixed pay references use payslip months. Real pay change requires those months to match the available 12-month IPCA window. When an opening balance cannot be verified, the net worth section identifies the month-end balances it could compare.

The fixed pay comparison starts with the first comparable payslip month. Temporary bonuses are left out of gross fixed pay when a nearby regular payslip confirms the same fixed pay items and amounts. The review explains exclusions when regular items are missing, fixed pay cannot be isolated, or vacation affects the payslip. The comparison from gross pay to bank deposits shows its own period and identifies any months where the temporary pay's deductions and deposit cannot be isolated. Temporary pay remains in the totals by payment date.

**Web Push** (`webpush.enable`) is a separate channel: new transactions and alerts that need action
go through it, with Pushover as a fallback when no device receives them. Errors never go through Web
Push. The VAPID keys come from `node sync.js --generate-vapid`.

### Open Finance on the Accounts page

- **Financial profile** — overdraft and card limits come from the bank; `Automatic` uses the
  reported fact and only falls back to the typed value when the bank reports nothing, `Manual`
  forces the typed value.
- **Statements** — each card's panel separates the limit in use (the whole ledger) from the open
  statement (current cycle plus the most recent closed statement).
- **Debt** — one card per loan account, with contract data recorded from the statement
  (`scripts/divida-extrato.js`). Debt outside Pluggy with no entry for more than 35 days gets the
  `out of date` badge.
  - **Contract terms** — a loan with no statement and no linked Pluggy contract gets a "Contract
    terms" button on its card: type (no correction, fixed rate, index or index + rate), rate per month
    or per year, index (IPCA, INPC, CDI with % of CDI, TR, Savings or Selic), base-date day and
    whether deflation reduces the balance (default: no, a negative index counts as 0). "Work out
    the rate from the installment" derives the monthly rate by the Price table (amount financed,
    installment and number of installments). On each base date the daemon posts one correction to
    the account ledger (compound interest, pro rata die, plus the previous month's index; CDI and
    Selic accumulated day by day) in the "💸 Juros e encargos de crédito" category, with the account
    as payee and the calculation in the note, and sends a push. No retroactivity: the first period
    starts when the terms are saved, and changing the terms closes the current period pro rata with
    the old terms. An index not yet published postpones the entry, which is posted dated on the base
    date. A deleted entry is not recreated. The card shows the terms and the next correction (an
    estimate using the last known index); a "no correction" account does not get the `out of date`
    badge. State lives in `actualplus.sqlite`; authenticated API at `GET`/`PUT /api/condicoes-divida`.
  - **Interest and principal from the contract statement** — for a loan with a statement on record,
    interest and late charges come from the installment that matches the payment (due date and
    amount); scheduled installments are projected with those of the upcoming one. The option lives
    on the debt card (on by default when the statement lists interest per installment). Past
    payments are split only through the "Split past payments" button, after a preview.
  - **Interest and principal on payments** — with the option on in the terms (default: fixed rate
    only, as in a Price-table installment), the daemon splits each new payment transferred from an
    on-budget account to the off-budget debt: interest posted since the previous payment, capped at
    the amount paid, goes to "💸 Juros e encargos de crédito" and the rest stays a plain transfer.
    Payments already split, reconciled, categorized or dated before activation are left alone. In
    the API, `separarJuros` on `PUT /api/condicoes-divida`.
- **Consents** — the health of each institution is visible, with a reconnect link. Budget accounts
  not yet registered appear with a suggested role; confirmation is always manual.
- **Identity** — the account holder's CPF/CNPJ, used to recognize self-transfers, is proposed masked
  and never travels in clear text.

## Schedule

The daemon sleeps until the next window, with 1–9 min of random variation:

| Window | Time | What runs |
|---|---|---|
| Morning | 07:00 | Imports statement from Actual Budget → daily agenda |
| Afternoon | 13:00 | Imports statement from Actual Budget → alerts if something changed |
| Late afternoon | 19:00 | Imports statement from Actual Budget → alerts if something changed |
| Evening | 22:00 | Imports statement from Actual Budget → daily summary, plus the weekly and monthly reports when due |

The daily summary goes out in the last window configured in `daemon.syncWindows` (`22:00` by default).

Pending weekly and monthly editions are retried after the next full sync. If any account fails to
import, the edition waits until the last window of the day after it is due and then goes out with the
data available. After an app update, only the most recent overdue edition of each report stays pending.

- **Light sync** — every hour from 08:00 to 18:00 (`daemon.lightSyncWindows`): bank sync,
  self-transfer and Web Push of new transactions only. No email, no LLM.
- **Night silence** — between 00:00 and 06:00 no scheduled window imports statements.
- **No internet** — the cycle is skipped without writing state and retried after 2, 5, 10 and 15 min.

## Security and backup

- **Access** — one password (scrypt hash in `frontend-credentials.json`; `FRONTEND_PASSWORD_HASH`
  in `.env` is optional and takes precedence). Sessions last `frontend.sessionDays` (7 days,
  renewed with use) and are stored on the server by hash. In **About** there is **Sign out of this
  device** (also clears the offline cache) and **End all sessions** (lost device). Changing the
  password ends them all.
- **Proxy** — behind Caddy, nginx or Tailscale, set `FRONTEND_TRUST_PROXY=1` so the login attempt
  limit applies per client and the cookie gets `Secure`. Leave it `0` if port 8765 is reachable
  without a proxy. In the compose files the value is fixed at 1; do not expose port 8765 without a
  proxy. There is also a global cap of 30 attempts every 15 min.
- **Writes** only accept requests from the same origin (CSRF defense), and the CSP does not allow
  inline script.
- **Credentials** live in `parameters.json` (0600) and never return to the browser. Bank sync
  imports what Actual/Pluggy already collected; request manual collection in Passport.
- **Backup** — after each good cycle, once a day, the daemon copies the state a sync cannot rebuild
  (configuration, state, statements, debt contracts, profiles) to `backups/YYYY-MM-DD/` inside the
  state directory, keeping 7 days. Sessions, access tokens (capture and MCP) and the old portal session are left out. The budget
  copies that rule automation and maintenance scripts make before writing are deleted after 30 days
  (the 3 newest script copies are always kept). The budget itself
  belongs to Actual Budget: back up the `actual-data` volume (or the server's data directory) with
  your usual process.
- **Credentials in the backup** — the daily copy of `parameters.json` leaves out the value of every
  secret field (marked 🔒 in [PARAMETERS.en.md](../PARAMETERS.en.md)); `_credenciaisRemovidas` lists
  which ones had a value. To restore without erasing the credentials the current file still has, run
  `node scripts/restaurar-parametros.js <state directory>/backups/YYYY-MM-DD/parameters.json` and
  restart the daemon (copying the file over it erases them). The script neither reads nor changes
  `.env`. Whatever is missing is listed on the Settings page, where you fill it in.
  If the destination or public counterpart of a current credential (server, budget and budget name;
  AI base URL; Web Push public key; SMTP server and user; Pluggy client ID) differs between the copy
  and the current file, the script writes nothing and lists the fields. Choose `--par=atual` (keep the
  current file's destination and credentials) or `--par=copia` (take the copy's destination, leaving
  credentials blank); the choice applies to every pair listed. The budget ID is not in the backup: if
  the copy had one it cannot be compared, so a choice is always required when there is a current
  Actual credential.
- **Backup without the settings** — if `parameters.json` cannot be copied, the backup only has the
  database, the Settings page shows why and the last good copy is kept (at most one directory beyond
  the 7). Once the file is fixed, the next run completes that day's backup.
- **SDK self-repair** (`actual.sdkAutoRepair`, off by default) — when the Actual server upgrades,
  installs the matching version of `@actual-app/api` and restarts. It downloads code from npm without
  review and does not work in the Docker image; the normal path is to upgrade Actual+ and the server
  together.

Vulnerabilities: see [SECURITY.md](../SECURITY.md).

## Architecture

Node.js CommonJS, no build. `sync.js` (CLI) → `orchestration/pipeline.js` (only chains phases)
→ modules by purpose:

```
actualplus/
├── sync.js              # CLI: flags, daemon request or direct run, metrics
├── orchestration/       # declarative pipeline (PHASES) — no computation
├── config/              # schema (validation, defaults, form), projection and editor
├── lib/                 # bootstrap, state, gates, locks, dates, formatting, backup
├── actual/              # SDK + SQLite: flow, schedules, pillars, projection, accounts, debt…
│   └── import-rules/    # supervised import rule automation
├── integrations/
│   ├── llm/             # Anthropic, OpenAI, DeepSeek and local OpenAI-compatible LLM
│   ├── webpush/         # Web Push (RFC 8291/8292) on node:crypto
│   └── notify.js        # push bodies and Pushover delivery
├── pluggy/              # official Pluggy API reads and catalog helpers
├── daemon/              # loop, schedule, requests, HTTP server (ROUTES table) and sessions
├── db/migrations/       # application database schema, applied in order
├── email/               # report HTML, charts and SMTP
├── web/                 # framework-free frontend (PWA)
├── prompts/             # email reading prompts and shared domain rules
├── vendor/              # Chart.js and plugins, versions and hashes in VERSIONS.json
├── tools/screenshots/   # generates README and site captures with synthetic data
└── tests/               # node:test — in-memory SQLite and browser (Chromium/WebKit)
```

### Lint rules

`npm run lint` runs oxlint and an own ratchet (`scripts/lint/ap-plugin.mjs` + `scripts/lint-baseline.json`) with eight rules for patterns that history shows becoming defects: **catch-mudo** (captured error never used: handle or log with `warn(errMsg(e))` from `lib/utils.js`, or `console.warn` in the browser); **innerhtml** (page replaces the DOM directly: preserve focus with `setMonthNavHtml`, `_syncCard` or `_focusPage`); **relogio** (`new Date()`/`todayMonth()` direct: receive `now`/`today` as a parameter and derive with `dates.monthKey`/`dates.isoDate`, or use the payload's `currentMonth`/`currentToday` in the browser); **por-nome** (match or index by name: use the stable `id` in a `Map`); **dia-utc** (`toISOString().slice()` and `new Date(text)`: use `isoDate`/`parseIso`/`addDays` from `lib/dates.js`, or `Fmt.fmtDayMonth`/`fmtDayHeader`); **escrita-direta** (`writeFile*` direct: use `saveState`, `saveParameters`, `documents.gravar`, `writeCredentials` or tmp + `renameSync`); **mapa-objeto** (object literal as a map: use `new Map()` or `Object.create(null)` for data keys); and **html-sem-escape** (raw data in HTML: use `esc()` from `web/components.js` or `escapeHtml()` from `lib/localized-template.js`). Inherited occurrences are frozen per file and rule: a file that gets worse fails, a new file enters clean, and an improvement requires lowering the number with `node scripts/lint-catraca.js --update`. A one-off exception is only allowed as `// ap-lint-disable-next-line <rule> -- reason` (or `ap-lint-disable-line`), and an exception without a reason or unused fails.

State in `~/.cache/actualplus/` (in Docker, `/data`):

| File | Contents |
|---|---|
| `parameters.json` | Configuration (0600), edited at `/configuracao` |
| `actualplus.sqlite` | Application database (0600). Cannot be rebuilt: run state, interface sessions (token hash), preferences, push subscriptions, debt contracts and terms, payslips, manual income tax fields, FGTS statement, emitted forecasts and schedule occurrences. Also holds the MCP connector, capture, LLM suggestions, card statements, loans, balance check, installments, investments, financial profile, identity, consents, reconciliation, indicators and holidays. The JSON files of earlier installs are imported once and no longer read |
| other `*.json` | Notifications and other daemon state |
| `backups/` | Daily copy of what cannot be rebuilt (7 days) |
| `actual-budget/` | Local cache of the Actual SDK |

| Dependency | Use |
|---|---|
| `@actual-app/api` | Actual Budget SDK |
| `better-sqlite3` | Application database and direct reads of the budget SQLite |
| `nodemailer` | Sending reports over SMTP |
| `playwright` | Email charts (and UI tests) |
| `adm-zip` | Export package in the Envelope mode migration |

<details>
<summary><strong>Structured output (stdout)</strong> — for integrating with other systems</summary>

`stdout` emits parseable lines; progress logs go to `stderr`.

| Line | Meaning |
|---|---|
| `STATUS:OK` | Sync completed |
| `STATUS:FAIL:<code>` | Fatal error (error code, exception name or short reason text such as `email não configurado`) |
| `STATUS:LOCKED` | Another sync is running |
| `STATUS:QUEUED:<type>` | Trigger queued for the daemon |
| `STATUS:OFFLINE` | Tick skipped for lack of network; new probe in 2–15 min |
| `AB_FAIL:<account>` | AB account that failed bank sync (not fatal) |
| `STALE_ACCOUNT:<account>` | Account with no transactions in the last 5 days |
| `STALE_DEBT:<account>:<date>` | Debt outside Pluggy with no entry for more than 35 days (`none` if never entered) |
| `BALANCE_NEGATIVE:<account>:<value>` | Account with a negative balance |
| `OVERDRAFT:<account>:<value>:<pct>/<limit>` | Overdraft in use |
| `CREDIT_CARD:<account>:<value>` | Card limit in use |
| `SCHEDULE_DUE:<name>:<value>` · `SCHEDULE_INCOME:…` | Payment (or income) scheduled for today |
| `OVERDUE_SCHEDULE:<name>:<value>:<N>d_atraso` | Overdue and unpaid schedule |
| `DAY_TOTAL:<summary>` | Total transactions of the day |
| `DAY_CAT:<category>:<value>` | Day's expenses by category |
| `UNCATEGORIZED:<suggestions>` | AI category suggestions |
| `ATYPICAL:<category>:<value> (average <average>)` | Purchase outside the category pattern |
| `NET_WORTH:<current>:delta <d> (<pct>)` | Net worth change vs previous month |
| `RESERVE:<current>m/<target>m:<value>/<target_$>:<ok\|incomplete>` | Emergency fund health |
| `FIXED_RATIO:<pct>%:<status>` | Fixed expense over income |
| `GOAL:<pct>%:<current>/<target>` · `GOAL_SAVINGS:…` | Investment and savings goal progress |
| `INCOME_TARGET:<target>:realized:<realized>:gap:<gap>` | Month income against the target |
| `SUBSCRIPTIONS:<n>:<total>/month` | Recurring payments detected |
| `LOAN:<account>:<value>` | Loan account balance |
| `SAVINGS_RATE:<pct>%` | Savings rate = contributions / monthly income basis; in the current month the basis includes budgeted and scheduled income |
| `DAILY_BUDGET:<value>/day for <N>d` | Remaining daily allowance |
| `DAILY_BUDGET_SHORT:<value> until <date>` | No allowance until payday: how much is missing |
| `DEBT_TIMELINE:<name>:<$/month>:<Nx>:<total>:<end_date>` | Debt with a defined term |
| `CASH_FLOW_PIVOT:<name>:<Nm>:+<$/month>` | Large debt ending in ≤12 months |
| `METRIC:<name>:<value>` | Run metrics (duration, tokens, retries) |

</details>

<details>
<summary><strong>Envelope mode and budget diagnostics</strong></summary>

Actual+ detects whether the budget is in **Tracking** or **Envelope** mode and fails closed when the
Envelope snapshot is unavailable. `/api/health` (no login) reports only the mode and whether the
table exists; `/api/diagnostics` (with login) shows snapshot age and counters, without payee names or
transactions.

To evaluate a mode change on a copy of the budget, without downloading or changing anything:

```bash
node scripts/audit-envelope-readiness.js [--json]
```

The change itself uses `npm run envelope:migrate` (`-- help` lists the commands, in change order):
dry-run by default, only on a copy with a distinct Sync ID, with backup, acceptance scenarios and
rollback. Never change the mode by editing SQLite.

</details>
