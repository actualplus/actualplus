/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// types.d.ts — ambient TypeScript declarations for JSDoc @type checking.
// No export/import — ambient only, consumed via jsconfig.json + @ts-check.

// ─── BUDGET SEMANTICS ────────────────────────────────────────────────────────

type BudgetMode = 'tracking' | 'envelope';

interface DailyBudgetEnvelopeAvailable {
  available: true;
  mode: 'envelope';
  perDay: number;
  amount: number;
  daysRemaining: number;
  daysInMonth: number;
  reserved: 0;
  components: {
    poolBalance: number;
    pendingPoolSchedules: number;
    available: number;
    toBudget: number;
    categories: Array<{id: string; name: string; balance: number; capacity: number | null}>;
    uncategorizedSchedules: Array<{id: string | null; name: string | null; amount: number}>;
  };
  diagnostics: {
    uncategorizedSchedules: Array<{id: string | null; name: string | null; amount: number}>;
  };
}

interface DailyBudgetEnvelopeUnavailable {
  available: false;
  mode: 'envelope';
  reason: string;
  components: Record<string, unknown>;
}

declare class UnsupportedBudgetModeError extends Error {
  value: unknown;
}

declare class BudgetSnapshotError extends Error {
  reason: string;
  month: string | null;
  field: string | null;
}

declare class BudgetModeChangedDuringLoadError extends Error {}

interface BudgetSemanticsMetadata {
  mode: BudgetMode;
  available: boolean;
  reason: string | null;
  referenceKind: 'target' | 'funding';
  /** Envelope only: Actual's money waiting to be allocated. */
  toBudget?: number | null;
  /** Envelope only: total amount allocated in the loaded month. */
  allocated?: number | null;
  reconciliation?: boolean | null;
  warnings?: ReadonlyArray<{
    categoryId: string;
    category: string;
    snapshot: number;
    sqlite: number;
    difference: number;
  }>;
}

interface BudgetCategorySnapshot {
  id: string;
  name: string;
  hidden: boolean;
  allocated: number | null;
  netActivity: number;
  spent: number;
  received: number;
  balance: number | null;
  targetHeadroom: number | null;
  carriedIn: number | null;
  capacity: number | null;
  carryover: boolean;
  overspentAmount: number;
  state: 'empty' | 'funded' | 'drawdown' | 'overspent' | 'overallocated' | null;
}

interface BudgetMonthSnapshot {
  mode: BudgetMode;
  month: string | null;
  source: 'actual-api';
  available: boolean;
  unavailableReason: string | null;
  totals: {
    receivedIncome: number;
    allocated: number | null;
    spent: number;
    balance: number | null;
    toBudget: number | null;
    fromLastMonth: number | null;
    lastMonthOverspent: number | null;
    heldForNextMonth: number | null;
  } | null;
  groups: Array<{
    id: string;
    name: string;
    isIncome: boolean;
    hidden: boolean;
    allocated: number | null;
    spent: number | null;
    balance: number | null;
    categories: BudgetCategorySnapshot[];
  }>;
}

interface BudgetContext {
  mode: BudgetMode;
  source: 'actual-api';
  requestedMonths: string[];
  snapshots: Map<string, BudgetMonthSnapshot>;
  budgetByMonth: Map<string, BudgetMonthSnapshot>;
  rawByMonth: Map<string, Record<string, unknown>>;
  missingMonths: string[];
  loadedAt: string;
  durationMs: number;
}

interface IncomeExpectation {
  mode: BudgetMode;
  received: number;
  expected: number;
  remaining: number;
  source: 'tracking-budget' | 'received-plus-schedules' | 'received-only';
  confidence: 'planned' | 'committed' | 'observed';
  partial: boolean;
  categories: ReadonlyArray<Record<string, unknown>>;
}

// ─── FORECAST ───────────────────────────────────────────────────────────────

interface ForecastFundingDivergence {
  id: string;
  cat: string;
  grp: string;
  forecastTotal: number;
  fundingTotal: number;
  gap: number;
  coveragePct: number | null;
  isDriven: boolean;
}

interface BudgetForecastFunding {
  /** Reference-month snapshot capacity by category and YYYYMM. Future is null. */
  fundingByCategory: Record<string, Record<number, number | null>>;
  fundingCarriedInByCategory: Record<string, Record<number, number | null>>;
  fundingAllocatedByCategory: Record<string, Record<number, number | null>>;
  fundedExpenses: Record<number, number | null>;
  projectedExpenses: Record<number, number>;
  fundingGap: Record<number, number | null>;
  fundingCoveragePct: Record<number, number | null>;
  toBudget: Record<number, number | null>;
  fundingAvailable: Record<number, boolean>;
  fundingReason: Record<number, string | null>;
  fundingReferenceMonth: number | null;
  fundingDivergences: ForecastFundingDivergence[];
  inactiveTrackingPlan: {
    preserved: true;
    firstMonth: string;
    lastMonth: string;
    months: number;
    rows: number;
    reason: 'tracking_plan_inactive_in_envelope';
  } | null;
}

interface BudgetForecastData extends BudgetForecastFunding {
  budgetMode: BudgetMode;
  planByCategory: Record<string, Record<number, number>>;
  budgeted: Record<string, Record<number, number>>;
  budgetedMoSet: Set<number>;
}

// ─── RAMIT BIG 4 ─────────────────────────────────────────────────────────────

/** One Ramit pillar: Fixed | Investment | Savings | Guilt-free. */
interface Big4Pillar {
  ok: boolean;
  /** Percent of gross income consumed by this pillar (integer, e.g. 52 = 52%). */
  pct: number;
  /** Absolute amount in centavos (negative for expenses). */
  amount: number;
  /** Target percentage (integer). */
  target: number;
  /** Human-readable explanation for Claude / email templates. */
  detail: string;
  /** Savings rate for the savings pillar (optional). */
  rate?: number;
  /** Spending limit for the guilt-free pillar (optional). */
  limit?: number;
  /** Unspent guilt-free amount available to invest (optional). */
  overflow?: number;
}

/** Full Big 4 evaluation for one calendar month. */
interface Big4Result {
  fixed: Big4Pillar;
  investment: Big4Pillar;
  savings: Big4Pillar;
  guiltFree: Big4Pillar | null;
  overrunCount: number;
  prevMonth: string; // YYYY-MM
}

// ─── RESERVE / GOAL ──────────────────────────────────────────────────────────

interface ReserveHealth {
  currentBalance: number;
  currentMonths: number;
  targetMonths: number;
  targetAmount: number;
  gapAmount: number;
  gapMonths: number;
  pct: number;
  complete: boolean;
}

interface GoalProgress {
  current: number;
  target: number;
  pct: number;
}

// ─── MONTHLY EXTRAS ──────────────────────────────────────────────────────────

interface FixedRatioResult {
  ratio: number;
  tier: 'ok' | 'warning' | 'critical';
  pct: number;
  target: number;
}

interface RecurringSeries {
  key: string;
  description: string;
  category: string | null;
  account: string;
  /** Última cobrança, centavos positivos. */
  amount: number;
  since: string;
  lastDate: string;
  occurrences: number;
  isNew: boolean;
  change: { from: number; to: number; since: string; ratio: number } | null;
}

interface RecurringResult {
  monthlyTotal: number;
  active: RecurringSeries[];
  stopped: RecurringSeries[];
}

interface Achievement {
  type: string;
  label: string;
}

/** Aggregate computed once per sync and shared across multiple pipeline phases. */
interface MonthlyExtras {
  avgSpending: number;
  big4: Big4Result | null;
  fixedRatio: FixedRatioResult | null;
  goalProgress: GoalProgress | null;
  savingsGoalProgress: GoalProgress | null;
  reserveHealth: ReserveHealth | null;
  recurring: RecurringResult;
  achievements: Achievement[];
}

// ─── ACCOUNTS & BALANCES ─────────────────────────────────────────────────────

/** Balance record for one account. Keyed by account ID in BalanceMap. */
interface AccountBalance {
  name: string;
  /** In centavos. Negative = in debt. Null = balance unavailable. */
  balance: number | null;
}

/** Map from account ID → AccountBalance. */
type BalanceMap = Record<string, AccountBalance>;

// ─── OPEN FINANCE FINANCIAL PROFILE ─────────────────────────────────────────

/** Allowlisted snapshot read from Pluggy; it never crosses an HTTP boundary. */
interface PluggyAccountSnapshot {
  id: string;
  /** id da conexão/item Pluggy a que a conta pertence (null/ausente se não veio). */
  itemId?: string | null;
  balance: number;
  type: string;
  subtype: string | null;
  currencyCode: string | null;
  updatedAt: string | null;
  bankData: object | null;
  creditData: PluggyCreditData | null;
}

interface PluggyCreditData {
  disaggregatedCreditLimits?: unknown[];
  creditLimit?: unknown;
  availableCreditLimit?: unknown;
  isLimitFlexible?: unknown;
  customizedCreditLimit?: unknown;
  customCreditLimit?: unknown;
}

interface FinancialCreditLine {
  consolidationType: string | null;
  creditLineLimitType: string | null;
  limitAmount: number | null;
  usedAmount: number | null;
  currencyCode: string | null;
}

/** Immutable, normalized Open Finance fact. All monetary fields are centavos. */
interface FinancialProfile {
  schemaVersion: 1;
  actualAccountId: string;
  /** Backend-only Pluggy UUID. Never project this field to HTTP. */
  pluggyAccountId: string;
  collectedAt: string;
  sourceUpdatedAt: string;
  source: 'pluggy';
  kind: 'bank' | 'credit-card';
  currency: string;
  overdraft: {
    contracted: number | null;
    used: number | null;
    unarranged: number | null;
  } | null;
  creditCard: {
    totalLimit: number | null;
    availableLimit: number | null;
    usedLimit: number | null;
    flexible: boolean;
    customizedLimit: number | null;
    lines: FinancialCreditLine[];
  } | null;
}

/** Sanitized financial fact retained on disk; it deliberately excludes the Pluggy UUID. */
type StoredFinancialProfile = Omit<FinancialProfile, 'pluggyAccountId'>;

interface FinancialProfileEntry {
  profile: StoredFinancialProfile | null;
  lastAttemptAt: string | null;
  lastAttemptState: 'success' | 'unavailable' | 'not-found' | 'invalid';
}

interface FinancialProfileDocument {
  schemaVersion: 1;
  accounts: Record<string, FinancialProfileEntry>;
}

interface FinancialProfileBatch {
  attemptedAt: string;
  successes: Map<string, FinancialProfile>;
  failures: Map<string, 'not-found' | 'unavailable' | 'invalid'>;
}

interface FinancialProfileStore {
  readonly filePath: string;
  read(): FinancialProfileDocument;
  recordBatch(batch: FinancialProfileBatch): void;
}

interface ResolvedOverdraft {
  contracted: number | null;
  /** Contracted limit reported by the bank, independent from a manual override. */
  bankContracted: number | null;
  used: number | null;
  available: number | null;
  unarranged: number | null;
  pct: number | null;
  tier: 'ok' | 'atencao' | 'critico' | 'estouro' | 'unknown';
  usageEstimated: boolean;
  usageLast30d?: { daysNegative: number | null; maxPct: number | null } | null;
  origin: 'manual-override' | 'pluggy-current' | 'pluggy-stale' | 'legacy-fallback' | 'unknown';
}

interface ResolvedCreditCard {
  totalLimit: number | null;
  availableLimit: number | null;
  usedLimit: number | null;
  flexible: boolean;
  customizedLimit: number | null;
  lines: FinancialCreditLine[];
  pct: number | null;
  tier: 'ok' | 'atencao' | 'critico' | 'unknown' | 'simbolico' | null;
  symbolic?: boolean;
  usageEstimated?: boolean;
  limitSource?: 'pluggy' | 'manual' | null;
  usageLast30d?: { daysNegative: number | null; maxPct: number | null } | null;
  origin: 'pluggy-current' | 'pluggy-stale' | 'manual-override' | 'unknown';
}

interface ResolvedFinancialProfile {
  actualAccountId: string;
  kind: 'bank' | 'credit-card';
  currency: string | null;
  sourceState: 'current' | 'stale' | 'unavailable';
  sourceUpdatedAt: string | null;
  collectedAt?: string | null;
  overdraft: ResolvedOverdraft | null;
  creditCard: ResolvedCreditCard | null;
}

/** Account in negative/overdraft/credit-card classification lists. */
interface ClassifiedAccount {
  id: string;
  name: string;
  balance: number;
  /** Overdraft usage as fraction 0–1 (null when no limit configured). */
  pct: number | null;
  /** Overdraft limit in centavos (null if unconfigured). */
  limit: number | null;
  /** Overdraft tier: 'ok' | 'atencao' | 'critico' | 'estouro' | 'unknown'. */
  tier?: string;
  /** Overdraft usage in centavos — resolved value or estimated from balance. */
  used: number | null;
  /** Last-30-days usage behind the tier (days negative, peak fraction 0–1). */
  usageLast30d?: { daysNegative: number | null; maxPct: number | null } | null;
  origin: 'manual-override' | 'pluggy-current' | 'pluggy-stale' | 'legacy-fallback' | 'unavailable' | 'unknown';
  sourceState: 'current' | 'stale' | 'unavailable';
}

interface InventoryAccount {
  id: string;
  name: string;
  closed: boolean;
  pluggyLinked: boolean;
  pluggyAccountId: string | null;
  configured: any | null;
  kind: 'bank' | 'credit-card' | 'unknown';
}

// ─── OPEN FINANCE CONSENT HEALTH ──────────────────────────────────────────────

/** Produto que a última execução da Pluggy não atualizou. */
interface StaleProduct {
  product: string;
  lastUpdatedAt: string | null;
}

/** Autorização da aplicação no item-espelho do conector MeuPluggy. */
interface ItemAuthorization {
  expiresAt: string | null;
  expired: boolean;
}

/** Normalized consent status for one Pluggy item. No PII. */
interface ConsentStatus {
  itemId: string;
  institutionName: string;
  state: 'connected' | 'login-error' | 'outdated' | 'consent-expiring' | 'consent-expired' | 'revoked' | 'no-consent' | 'error' | 'authorization-expiring' | 'authorization-expired' | 'updating' | 'waiting-user-input';
  products: string[];
  expiresAt: string | null;
  /** Fim da autorização anual da aplicação; ausente em documento gravado antes do campo. */
  authorizationExpiresAt?: string | null;
  /** Produtos não atualizados na última execução; ausente em documento antigo. */
  staleProducts?: StaleProduct[];
  revokedAt: string | null;
  sourceUpdatedAt: string;
}

interface ConsentHealthEntry {
  status: ConsentStatus | null;
  lastAttemptAt: string;
  lastAttemptState: 'success' | 'unavailable' | 'not-found' | 'invalid';
}

interface ConsentHealthDocument {
  schemaVersion: 1;
  items: Record<string, ConsentHealthEntry>;
}

interface ConsentHealthBatch {
  attemptedAt: string;
  successes: Map<string, ConsentStatus>;
  failures: Map<string, 'not-found' | 'unavailable' | 'invalid'>;
}

interface ConsentHealthStore {
  readonly filePath: string;
  read(): ConsentHealthDocument;
  recordBatch(batch: ConsentHealthBatch): void;
}

// ─── OPEN FINANCE BILLS ────────────────────────────────────────────────────

/** Normalized closed credit-card bill. Amounts in centavos. */
interface Bill {
  id: string;
  dueDate: string | null;
  closingDate: string | null;
  totalAmount: number;
  minimumPaymentAmount: number | null;
  totalInstallments: number | null;
  payments: Array<{ amount: number; date: string | null }>;
  paidAmount: number;
  remainingAmount: number;
}

interface BillsEntry {
  bills: Bill[];
  lastAttemptAt: string | null;
  lastAttemptState: 'success' | 'unavailable' | 'not-found' | 'invalid';
}

interface BillsDocument {
  schemaVersion: 1;
  accounts: Record<string, BillsEntry>;
}

interface BillsBatch {
  attemptedAt: string;
  successes: Map<string, Bill[]>;
  failures: Map<string, 'not-found' | 'unavailable' | 'invalid'>;
}

interface BillsStore {
  readonly filePath: string;
  read(): BillsDocument;
  recordBatch(batch: BillsBatch): void;
}

// ─── OPEN FINANCE LOANS ────────────────────────────────────────────────────

/** Normalized active credit contract. Amounts in centavos. cet/interestRate
 * pass through the API's own unit (unverified — see loans.js header). */
interface Loan {
  id: string;
  itemId: string;
  institutionName: string;
  type: string;
  originalAmount: number | null;
  outstandingBalance: number | null;
  cet: number | null;
  interestRate: number | null;
  termMonths: number | null;
  installmentsPaid: number | null;
  installmentsRemaining: number | null;
  installmentsOverdue: number | null;
  contractDate: string | null;
  dueDate: string | null;
}

interface LoansEntry {
  loans: Loan[];
  lastAttemptAt: string | null;
  lastAttemptState: 'success' | 'unavailable' | 'not-found' | 'invalid';
}

interface LoansDocument {
  schemaVersion: 1;
  items: Record<string, LoansEntry>;
}

interface LoansBatch {
  attemptedAt: string;
  successes: Map<string, Loan[]>;
  failures: Map<string, 'not-found' | 'unavailable' | 'invalid'>;
}

interface LoansStore {
  readonly filePath: string;
  read(): LoansDocument;
  recordBatch(batch: LoansBatch): void;
}

// ─── OPEN FINANCE INVESTMENTS ──────────────────────────────────────────────

/** Normalized investment position. Amounts in centavos. rate passes through
 * the API's own unit (unverified — see investments.js header). */
interface InvestmentPosition {
  id: string;
  itemId: string;
  type: string;
  subtype: string;
  netValue: number | null;
  amountWithdrawal: number | null;
  dueDate: string | null;
  gracePeriodEnd: string | null;
  rate: number | null;
  quantity: number | null;
  updatedAt: string | null;
}

/** Aggregate over one or more accounts' linked positions. */
interface InvestmentSummary {
  subtotal: number;
  positionCount: number;
  availableTodayCents: number;
  lockedCents: number;
  lockedUntil: string | null;
  unknownLiquidityCents: number;
}

interface InvestmentsEntry {
  positions: InvestmentPosition[];
  lastAttemptAt: string | null;
  lastAttemptState: 'success' | 'unavailable' | 'not-found' | 'invalid';
  lastSuccessAt: string | null;
}

interface InvestmentsDocument {
  schemaVersion: 1;
  items: Record<string, InvestmentsEntry>;
}

interface InvestmentsBatch {
  attemptedAt: string;
  successes: Map<string, InvestmentPosition[]>;
  failures: Map<string, 'not-found' | 'unavailable' | 'invalid'>;
}

interface InvestmentsStore {
  readonly filePath: string;
  read(): InvestmentsDocument;
  recordBatch(batch: InvestmentsBatch): void;
}

/** One configured `papel: investimento`/`reserva` account, with its linked
 * Pluggy items reconciled against the Actual ledger. */
interface AccountInvestmentView {
  accountId: string;
  rotulo: string;
  papel: string;
  linkedItemIds: string[];
  /** Same IDs as `linkedItemIds`, resolved against the full Pluggy catalog for
   * provenance. An item missing from the catalog keeps an empty name. */
  linkedItems: Array<{ id: string; institutionName: string }>;
  state: 'no-link' | 'awaiting-sync' | 'partial-sync' | 'ledger-unavailable' | 'reconciled' | 'divergent';
  summary: (InvestmentSummary & { updatedAt: string }) | null;
  ledgerCents: number | null;
  diffCents: number | null;
  driftFingerprint: string | null;
  /** Every linked item has been collected; independent of the reconciliation `state`. */
  collectionComplete: boolean;
  candidateItems: Array<{ id: string; institutionName: string; suggested: boolean }>;
}

// ─── OPEN FINANCE IDENTITY ─────────────────────────────────────────────────────

/** Candidato a documento do titular, achatado por dígito (não por item —
 * o mesmo CPF pode surgir em vários bancos conectados). `digits` é o único
 * campo sensível; nunca sai de identity-store.js/identity.js em texto puro. */
interface IdentityCandidate {
  digits: string;
  documentType: string;
  institutionNames: string[];
  itemIds: string[];
  firstSeenAt: string;
  lastSeenAt: string;
  dismissed: boolean;
  dismissedAt: string | null;
}

interface IdentityItemAttempt {
  lastAttemptAt: string | null;
  lastAttemptState: 'success' | 'unavailable' | 'not-found' | 'invalid';
}

interface IdentityDocument {
  schemaVersion: 1;
  candidates: Record<string, IdentityCandidate>;
  items: Record<string, IdentityItemAttempt>;
}

interface IdentityBatch {
  attemptedAt: string;
  foundByItem: Map<string, { institutionName: string, candidates: Array<{digits: string, documentType: string}> }>;
  failures: Map<string, 'not-found' | 'unavailable' | 'invalid'>;
  confirmedDocuments: string[];
}

// ─── SCHEDULES ───────────────────────────────────────────────────────────────

interface Schedule {
  id: string;
  name: string;
  amount: number; // centavos, negative = expense
  paid: boolean;
  next_date: string; // YYYY-MM-DD
}

interface OverdueSchedule {
  id: string;
  name: string;
  amount: number;
  daysLate: number;
  next_date: string;
}

interface ScheduleInfo {
  isFirstRun: boolean;
  schedules: Schedule[];
}

// ─── DAY SUMMARY ─────────────────────────────────────────────────────────────

interface DayCategoryItem {
  cat: string;
  amount: number;
}

interface DaySummary {
  txnCount: number;
  totalIncome: number;
  totalSpent: number;
  byCategory: DayCategoryItem[];
}

// ─── BUDGET COMPUTED FIELDS ──────────────────────────────────────────────────

interface DailyBudgetTracking {
  perDay: number;
  available: number;
  /** Aportes de metas (invest./reserva) do mês — não deduzido de `available`. */
  reserved: number;
  daysRemaining: number;
  /** Total agendado pendente por zona Ramit — ver computeZoneScheduledDebits. */
  scheduledByZone?: { fixos: number; guiltFree: number; investimento: number; reserva: number };
}

type DailyBudget = DailyBudgetTracking | DailyBudgetEnvelopeAvailable | DailyBudgetEnvelopeUnavailable;
type DailyBudgetResult = DailyBudget;

interface WeeklyReport {
  totalSpent: number;
  delta: number;
  pct: number;
  startDate: string; // YYYY-MM-DD
  endDate: string;
  byCategory: DayCategoryItem[];
}

// ─── FORWARD-LOOKING ─────────────────────────────────────────────────────────

interface DebtTimeline {
  name: string;
  monthlyAmount: number;
  occurrencesLeft: number;
  totalRemaining: number;
  endDate: string; // YYYY-MM
}

interface CashFlowPivot {
  name: string;
  monthlyAmount: number;
  monthsUntilEnd: number;
}

interface IncomeTarget {
  target: number;
  realized: number;
  gap: number;
}

interface IncomeBreakdownItem {
  name: string;
  budgeted: number;
  received: number;
  remaining: number;
}

/** Compra fora do padrão (`actual/fora-do-padrao.js`). Centavos positivos. */
interface AtypicalTransaction {
  id: string;
  date: string;
  amount: number;
  categoryId: string;
  category: string;
  group: string;
  description: string;
  account: string;
  median: number;
  ratio: number;
}

interface CategorizationRate {
  total: number;
  uncategorized: number;
  rate: number;
}

/** Sugestão estruturada de categoria do LLM para uma transação sem categoria. */
interface CategorySuggestion {
  id: string;
  account: string;
  amount: number;
  payee: string;
  description: string;
  categoryName: string;
  confidence: 'alta' | 'média' | 'baixa';
}

/** Resultado da gravação automática de categorias (applyCategorizations). */
interface CategorizationResult {
  applied: Array<CategorySuggestion & { categoryId: string }>;
  skipped: Array<CategorySuggestion & { reason: string }>;
  dryRun: boolean;
}

// ─── PIPELINE CONTEXT ────────────────────────────────────────────────────────

interface PhaseWarning {
  phase: string;
  msg: string;
  /** Linha própria no alerta interno, no lugar de `[fase] msg`. */
  line?: string;
}

interface PluggyCriticalRetryState {
  date: string;
  windowHour: number;
  startedAt: string;
  deadlineAt: string;
}

interface PluggyItemAccount {
  id: string;
  name: string;
  type: string;
  institution: string;
  /** Banco pelo código COMPE; ausente em leitura antiga, `null` sem código conhecido. */
  bank?: string | null;
  last4: string | null;
  balance: number | null;
  currency: string | null;
}

/** Cópia local das contas de um item (`state.pluggyConexoes`). */
interface PluggyConexao {
  institutionName: string;
  accounts: PluggyItemAccount[] | null;
  connectorId?: number | null;
  /** Apelido definido pelo usuário; prevalece sobre o nome derivado. */
  alias?: string;
  /** Instituição derivada do COMPE das contas da identidade (só em espelho sem contas). */
  bancoIdentidade?: string;
  /** Código COMPE de origem de `bancoIdentidade`; resolve o nome pelo catálogo vigente. */
  bancoIdentidadeCompe?: string;
  updatedAt: string;
}

interface PluggyItemDescriptor {
  id: string;
  institutionName: string | null;
}

interface PluggyItemsCatalog {
  items: Array<{ id: string; institutionName: string }>;
  discoveredAt: string;
}

interface SelfTransferLinkResult {
  linked: Array<{ debitId: string; creditId: string; account: string; transferAccount: string; amount: number; date: string }>;
  skipped: Array<{ id: string; reason: string }>;
  errors: Array<{ debitId: string; creditId: string; msg: string }>;
  dryRun: boolean;
}

/** Shared mutable context threaded through all do*() pipeline phases in main(). */
interface SyncCtx {
  warnings: PhaseWarning[];
  /** O executor já possui a trava compartilhada do SDK (tick do daemon). */
  sdkGateHeld?: boolean;
  /** O orçamento local foi atualizado e a sincronização do ciclo terminou. */
  orcamentoSincronizado?: boolean;
  financialProfiles: Map<string, ResolvedFinancialProfile>;
  pluggyItems: PluggyItemDescriptor[];
  pluggyFailed: Array<{ name: string; error: string }>;
  abFailed: Array<{ name: string; error: string }>;
  newTransactions: Array<{ id: string; account: string; date: string; amount: number; notes: string }>;
  selfTransfersLinked: SelfTransferLinkResult | null;
  balances: BalanceMap;
  onBudgetIds: Set<string>;
  reportAccounts: Array<{ id: string; name: string }>;
  onBudgetBalances: BalanceMap;
  offBudgetBalances: BalanceMap;
  staleAccounts: string[];
  staleDebts: import('./actual/dividas-desatualizadas.js').DebtFreshness[];
  payslipCredits: ReturnType<typeof import('./actual/holerite-conferencia.js').payslipCreditAlerts>['alerts'];
  isFirstRunToday: boolean;
  scheduleInfo: ScheduleInfo | null;
  overdueSchedules: OverdueSchedule[];
  daySummary: DaySummary | null;
  uncategorizedSuggestions: CategorySuggestion[] | null;
  categorizedApplied: CategorizationResult | null;
  atypicalTxns: AtypicalTransaction[];
  categorizationRate: CategorizationRate | null;
  monthlyExtras: MonthlyExtras | null;
  netWorthHistory: Record<string, number>;
  weeklyReport: WeeklyReport | null;
  overdraftAccounts: ClassifiedAccount[];
  creditCardAccounts: ClassifiedAccount[];
  loanAccounts: ClassifiedAccount[];
  negativeAccounts: ClassifiedAccount[];
  budgetContext: BudgetContext | null;
  budgetMonth: object | null;
  monthSchedules: Schedule[];
  dailyBudget: DailyBudget | null;
  savingsRate: number | null;
  debtTimeline: DebtTimeline[];
  cashFlowPivots: CashFlowPivot[];
  incomeTarget: IncomeTarget | null;
  incomeBreakdown: IncomeBreakdownItem[] | null;
  incomeExpectation: IncomeExpectation | null;
  hasChanged: boolean;
  forceEvening: boolean;
  currFingerprint: object | null;
  tokensIn: number;
  tokensOut: number;
  /** Chaves de `notify.*` dos e-mails que saíram neste run (confere os pedidos por `--force-*-email`). */
  emailsSent?: string[];
}

// ─── PHASE RUNNER ────────────────────────────────────────────────────────────

/** One pipeline phase declaration for the phase runner (A4). */
interface Phase {
  name: string;
  fn: (ctx: SyncCtx) => void | Promise<void>;
  /** ctx keys that must exist before this phase runs. */
  requires: string[];
  /** ctx keys this phase writes. */
  provides: string[];
}

// ─── MODULE DECLARATIONS ──────────────────────────────────────────────────

// lib/utils.js re-exports state.js, gates.js, and locks.js for backward compat.
// Multiple relative-paths needed: sync.js uses ./lib/utils.js, daemon/ uses ../lib/utils.js.
// DUPLICATE the content — export * from within declare module has unreliable resolution.

declare module '../lib/utils.js' {
  const CACHE_DIR: string;
  const RUN_STATE_FILE: string;
  function loadState(): Record<string, any>;
  function saveState(updates: Record<string, any>): void;
  function buildSyncFingerprint(...args: any[]): any;
  function fingerprintChanged(prev: any, curr: any): boolean;
  function fingerprintBalanceOrTxnChanged(prev: any, curr: any): boolean;
  function fingerprintDiff(prev: any, curr: any): string | null;
  function buildMonthlyReport(onBudgetBalances: any, offBudgetBalances: any, extras?: any, _now?: Date, opts?: { ptax?: number | null }): { netWorthHistory: Record<string, number>; report: any };
  function buildWeeklyReport(weekly: any): any;
  function openFinanceMonthsToExtract(_state: object, now?: Date): string[];
  function openFinanceBackfillMonths(monthsBack?: number, now?: Date): string[];
  function isFirstRunOfDay(): boolean;
  function markDayRun(): void;
  function wasPluggyRecentlyRun(minutes?: number): boolean;
  function markPluggySyncStarted(): void;
  function markPluggySyncRun(): void;
  function markPluggySyncFailure(message: string): { backoffMin: number; count: number; nextRetry: Date };
  function markPluggyConnectionFailure(message: string): void;
  function markBudgetDownloadRun(): void;
  function markBudgetDownloadFailure(message: string): void;
  function markDaemonStart(): void;
  function isCrashStorm(_state?: object): boolean;
  function markDaemonSuccess(): void;
  function shouldSendFatalErrorAlert(_state?: object): boolean;
  function markFatalErrorAlerted(): void;
  function isLlmBackingOff(_state?: object, _now?: number): boolean;
  function markLlmFailure(): { backoffMin: number; count: number };
  function markLlmSuccess(): void;
  function isProviderBackingOff(provider: string, _state?: Record<string, any> | null, _now?: number | null): boolean;
  function markProviderFailure(provider: string): { backoffMin: number; count: number };
  function markProviderSuccess(provider: string): void;
  function isBankQuietHours(_now: Date | undefined, startH: number, endH: number): boolean;
  function isFirstBusinessDayOfMonth(_now?: Date): boolean;
  function isFirstCalendarDayOfMonth(_now?: Date): boolean;
  function isMondayMorning(): boolean;
  function shouldEmitWeeklyReport(): boolean;
  function markWeeklyReportSent(): void;
  function shouldSendMonthlyEmail(_now?: Date): boolean;
  function markMonthlyEmailSent(): void;
  function shouldSendBig4Email(_now?: Date): boolean;
  function markBig4EmailSent(): void;
  function shouldSendMonthlySpendingReport(_now?: Date): boolean;
  function markMonthlySpendingReportSent(_now?: Date): void;
  function shouldSendDailyEmail(): boolean;
  function markDailyEmailSent(): void;
  function shouldSendMorningBriefing(_now?: Date): boolean;
  function markMorningBriefingSent(): void;
  function shouldSendWeeklyEmailReport(): boolean;
  function markWeeklyEmailSent(): void;
  function wantsChannel(type: string, channel: string): boolean;
  function parseMonthlyOf(str: string): { year: number; month: number } | null;
  const DAEMON_LOCK_FILE: string;
  const LOCK_FILE: string;
  function acquireLock(staleMs?: number): boolean;
  function releaseLock(): void;
  function acquireDaemonLock(): boolean;
  function releaseDaemonLock(): void;
  function daemonLockExists(): boolean;
  function suppressConsole(verbose?: boolean): void;
  function restoreConsole(): void;
  const outputLines: string[];
  function out(msg: string): void;
  function log(msg: string): void;
  function warn(msg: string): void;
  function errMsg(e: unknown): string;
  function formatAmount(cents: number, currency?: string): string;
  function isUSDAccount(name: string): boolean;
  function accountCurrency(name: string): string;
  function overdraftTier(balance: number, limit: number): { tier: string; pct: number | null };
  function todayStr(): string;
  function isTransferGroup(name: string): boolean;
  function request(url: string, options?: object, body?: any, _retries?: number): Promise<{ status: number; body: any }>;
  function getHttpRetryCount(): number;
  function classifyNegativeAccounts(
    onBudgetBalances: any,
    offBudgetBalances: any,
    financialProfiles?: Map<string, ResolvedFinancialProfile>,
  ): {
    negativeAccounts: ClassifiedAccount[];
    overdraftAccounts: ClassifiedAccount[];
    creditCardAccounts: ClassifiedAccount[];
    loanAccounts: ClassifiedAccount[];
  };
}

declare module './lib/utils.js' {
  const CACHE_DIR: string;
  const RUN_STATE_FILE: string;
  function loadState(): Record<string, any>;
  function saveState(updates: Record<string, any>): void;
  function buildSyncFingerprint(...args: any[]): any;
  function fingerprintChanged(prev: any, curr: any): boolean;
  function fingerprintBalanceOrTxnChanged(prev: any, curr: any): boolean;
  function fingerprintDiff(prev: any, curr: any): string | null;
  function buildMonthlyReport(onBudgetBalances: any, offBudgetBalances: any, extras?: any, _now?: Date, opts?: { ptax?: number | null }): { netWorthHistory: Record<string, number>; report: any };
  function buildWeeklyReport(weekly: any): any;
  function openFinanceMonthsToExtract(_state: object, now?: Date): string[];
  function openFinanceBackfillMonths(monthsBack?: number, now?: Date): string[];
  function isFirstRunOfDay(): boolean;
  function markDayRun(): void;
  function wasPluggyRecentlyRun(minutes?: number): boolean;
  function markPluggySyncStarted(): void;
  function markPluggySyncRun(): void;
  function markPluggySyncFailure(message: string): { backoffMin: number; count: number; nextRetry: Date };
  function markPluggyConnectionFailure(message: string): void;
  function markBudgetDownloadRun(): void;
  function markBudgetDownloadFailure(message: string): void;
  function markDaemonStart(): void;
  function isCrashStorm(_state?: object): boolean;
  function markDaemonSuccess(): void;
  function shouldSendFatalErrorAlert(_state?: object): boolean;
  function markFatalErrorAlerted(): void;
  function isLlmBackingOff(_state?: object, _now?: number): boolean;
  function markLlmFailure(): { backoffMin: number; count: number };
  function markLlmSuccess(): void;
  function isProviderBackingOff(provider: string, _state?: Record<string, any> | null, _now?: number | null): boolean;
  function markProviderFailure(provider: string): { backoffMin: number; count: number };
  function markProviderSuccess(provider: string): void;
  function isBankQuietHours(_now: Date | undefined, startH: number, endH: number): boolean;
  function isFirstBusinessDayOfMonth(_now?: Date): boolean;
  function isFirstCalendarDayOfMonth(_now?: Date): boolean;
  function isMondayMorning(): boolean;
  function shouldEmitWeeklyReport(): boolean;
  function markWeeklyReportSent(): void;
  function shouldSendMonthlyEmail(_now?: Date): boolean;
  function markMonthlyEmailSent(): void;
  function shouldSendBig4Email(_now?: Date): boolean;
  function markBig4EmailSent(): void;
  function shouldSendMonthlySpendingReport(_now?: Date): boolean;
  function markMonthlySpendingReportSent(_now?: Date): void;
  function shouldSendDailyEmail(): boolean;
  function markDailyEmailSent(): void;
  function shouldSendMorningBriefing(_now?: Date): boolean;
  function markMorningBriefingSent(): void;
  function shouldSendWeeklyEmailReport(): boolean;
  function markWeeklyEmailSent(): void;
  function wantsChannel(type: string, channel: string): boolean;
  function parseMonthlyOf(str: string): { year: number; month: number } | null;
  const DAEMON_LOCK_FILE: string;
  const LOCK_FILE: string;
  function acquireLock(staleMs?: number): boolean;
  function releaseLock(): void;
  function acquireDaemonLock(): boolean;
  function releaseDaemonLock(): void;
  function daemonLockExists(): boolean;
  function suppressConsole(verbose?: boolean): void;
  function restoreConsole(): void;
  const outputLines: string[];
  function out(msg: string): void;
  function log(msg: string): void;
  function warn(msg: string): void;
  function errMsg(e: unknown): string;
  function formatAmount(cents: number, currency?: string): string;
  function isUSDAccount(name: string): boolean;
  function accountCurrency(name: string): string;
  function overdraftTier(balance: number, limit: number): { tier: string; pct: number | null };
  function todayStr(): string;
  function isTransferGroup(name: string): boolean;
  function request(url: string, options?: object, body?: any, _retries?: number): Promise<{ status: number; body: any }>;
  function getHttpRetryCount(): number;
  function classifyNegativeAccounts(
    onBudgetBalances: any,
    offBudgetBalances: any,
    financialProfiles?: Map<string, ResolvedFinancialProfile>,
  ): {
    negativeAccounts: ClassifiedAccount[];
    overdraftAccounts: ClassifiedAccount[];
    creditCardAccounts: ClassifiedAccount[];
    loanAccounts: ClassifiedAccount[];
  };
}

declare module './utils.js' {
  const CACHE_DIR: string;
  const RUN_STATE_FILE: string;
  function loadState(): Record<string, any>;
  function saveState(updates: Record<string, any>): void;
  function buildSyncFingerprint(...args: any[]): any;
  function fingerprintChanged(prev: any, curr: any): boolean;
  function fingerprintBalanceOrTxnChanged(prev: any, curr: any): boolean;
  function fingerprintDiff(prev: any, curr: any): string | null;
  function buildMonthlyReport(onBudgetBalances: any, offBudgetBalances: any, extras?: any, _now?: Date, opts?: { ptax?: number | null }): { netWorthHistory: Record<string, number>; report: any };
  function buildWeeklyReport(weekly: any): any;
  function openFinanceMonthsToExtract(_state: object, now?: Date): string[];
  function openFinanceBackfillMonths(monthsBack?: number, now?: Date): string[];
  function isFirstRunOfDay(): boolean;
  function markDayRun(): void;
  function wasPluggyRecentlyRun(minutes?: number): boolean;
  function markPluggySyncStarted(): void;
  function markPluggySyncRun(): void;
  function markPluggySyncFailure(message: string): { backoffMin: number; count: number; nextRetry: Date };
  function markPluggyConnectionFailure(message: string): void;
  function markBudgetDownloadRun(): void;
  function markBudgetDownloadFailure(message: string): void;
  function markDaemonStart(): void;
  function isCrashStorm(_state?: object): boolean;
  function markDaemonSuccess(): void;
  function shouldSendFatalErrorAlert(_state?: object): boolean;
  function markFatalErrorAlerted(): void;
  function isLlmBackingOff(_state?: object, _now?: number): boolean;
  function markLlmFailure(): { backoffMin: number; count: number };
  function markLlmSuccess(): void;
  function isProviderBackingOff(provider: string, _state?: Record<string, any> | null, _now?: number | null): boolean;
  function markProviderFailure(provider: string): { backoffMin: number; count: number };
  function markProviderSuccess(provider: string): void;
  function isBankQuietHours(_now: Date | undefined, startH: number, endH: number): boolean;
  function isFirstBusinessDayOfMonth(_now?: Date): boolean;
  function isFirstCalendarDayOfMonth(_now?: Date): boolean;
  function isMondayMorning(): boolean;
  function shouldEmitWeeklyReport(): boolean;
  function markWeeklyReportSent(): void;
  function shouldSendMonthlyEmail(_now?: Date): boolean;
  function markMonthlyEmailSent(): void;
  function shouldSendBig4Email(_now?: Date): boolean;
  function markBig4EmailSent(): void;
  function shouldSendMonthlySpendingReport(_now?: Date): boolean;
  function markMonthlySpendingReportSent(_now?: Date): void;
  function shouldSendDailyEmail(): boolean;
  function markDailyEmailSent(): void;
  function shouldSendMorningBriefing(_now?: Date): boolean;
  function markMorningBriefingSent(): void;
  function shouldSendWeeklyEmailReport(): boolean;
  function markWeeklyEmailSent(): void;
  function wantsChannel(type: string, channel: string): boolean;
  function parseMonthlyOf(str: string): { year: number; month: number } | null;
  const DAEMON_LOCK_FILE: string;
  const LOCK_FILE: string;
  function acquireLock(staleMs?: number): boolean;
  function releaseLock(): void;
  function acquireDaemonLock(): boolean;
  function releaseDaemonLock(): void;
  function daemonLockExists(): boolean;
  function suppressConsole(verbose?: boolean): void;
  function restoreConsole(): void;
  const outputLines: string[];
  function out(msg: string): void;
  function log(msg: string): void;
  function warn(msg: string): void;
  function errMsg(e: unknown): string;
  function formatAmount(cents: number, currency?: string): string;
  function isUSDAccount(name: string): boolean;
  function accountCurrency(name: string): string;
  function overdraftTier(balance: number, limit: number): { tier: string; pct: number | null };
  function todayStr(): string;
  function isTransferGroup(name: string): boolean;
  function request(url: string, options?: object, body?: any, _retries?: number): Promise<{ status: number; body: any }>;
  function getHttpRetryCount(): number;
  function classifyNegativeAccounts(
    onBudgetBalances: any,
    offBudgetBalances: any,
    financialProfiles?: Map<string, ResolvedFinancialProfile>,
  ): {
    negativeAccounts: ClassifiedAccount[];
    overdraftAccounts: ClassifiedAccount[];
    creditCardAccounts: ClassifiedAccount[];
    loanAccounts: ClassifiedAccount[];
  };
}

declare module '../tests/_setup.js' {}

declare module './_setup.js' {}

// ─── MERCADO / BCB ───────────────────────────────────────────────────────────

/** Um ponto do histórico de um indicador (data de referência + valor). */
interface IndicadorPoint {
  refDate: string;
  value: number;
}

/** Série de um indicador com valor corrente, anterior e histórico do sparkline. */
interface IndicadorSerie {
  value: number | null;
  refDate: string | null;
  /** Taxa que só muda na decisão (Selic, CDI): primeiro dia do valor atual. */
  since?: string | null;
  /** Série mensal: dia em que o app leu a competência atual pela primeira vez. */
  firstSeen?: string | null;
  /** Dólar: nível do último aviso (referência da variação acumulada) e o dia da leitura que o fixou. */
  alertRef?: number | null;
  alertRefDate?: string | null;
  /** Dólar: referência anterior, enquanto o aviso da leitura de `alertRefDate` está valendo. */
  alertFrom?: number | null;
  /** Criptomoeda: instante da cotação na fonte (ISO). */
  readAt?: string | null;
  /** Criptomoeda: dia em que o histórico foi buscado (uma busca por mês). */
  historyAt?: string | null;
  prevValue: number | null;
  prevRefDate: string | null;
  history: IndicadorPoint[];
  available: boolean;
  /** Selic: dia da próxima decisão do Copom (o SGS 432 lista a meta até ele). */
  nextEvent?: string | null;
  /** A partir deste dia uma leitura nova pode existir; antes, a busca é pulada. */
  nextUpdate?: string | null;
  /** Até este dia a leitura guardada vale se a busca falhar. */
  staleAfter?: string | null;
}

interface IndicadoresDocument {
  schemaVersion: 1;
  updatedAt: string | null;
  lastAttemptAt: string | null;
  lastAttemptState: 'success' | 'partial' | 'unavailable' | null;
  series: Record<string, IndicadorSerie>;
}

interface IndicadoresStore {
  readonly filePath: string;
  read(): IndicadoresDocument;
  write(document: IndicadoresDocument): IndicadoresDocument;
}

/** Feriados nacionais oficiais (ANBIMA) por ano, `feriados.json`. */
interface FeriadosDocument {
  schemaVersion: 2;
  years: Record<string, { fetchedAt: string; dates: Array<{ date: string; name: string }> }>;
}

// ─── GLOBAIS DO FRONTEND (scripts clássicos) ─────────────────────────────────
// web/ não entra no `include` do jsconfig, mas os módulos UMD de web/ (page.js,
// components.js) são carregados por `require` nos testes e por isso caem no
// programa do tsc. Eles consomem helpers que web/app.js reexpõe ao escopo
// global — declarados aqui para o typecheck enxergar o contrato.
declare var cachedFetch: typeof import('./web/lib/cache.js').cachedFetch;
/** Garante a resposta no aparelho; o que já está guardado não gera pedido (web/lib/cache.js). */
declare function ensureCached(url: string): Promise<void>;
/** Apaga os parciais guardados de páginas fora de `keys`. */
declare function prunePageCache(keys: string[]): Promise<void>;
declare function mountErrorState(el: HTMLElement | null, msg: string, onRetry: () => void): void;
declare function offlineEmptyState(msg?: string, context?: import('./lib/i18n-shared.js').LocaleContext): string;
/** Estado de alcance do servidor (web/app.js): só uma resposta dele prova. */
declare function serverReachable(): boolean;
declare function probeServer(): Promise<string>;
declare const fmtSigned: typeof import('./lib/format-shared.js').fmtSigned;
declare function fitMoney(root: ParentNode): void;
declare function noteServerResponse(): void;
/** Telemetria do aparelho (web/lib/telemetry.js); ausente nos harnesses de Node. */
declare function telemetryNoteCache(url: string, hit: boolean): void;
declare function telemetryNotePaint(ms: number, fromCache: boolean): void;
/** Aquecimento do cache offline (web/lib/router.js). */
declare function warmCache(opts?: { force?: boolean }): Promise<unknown>;
/** Recorte de data do seletor de mês — opt-in, só a página de Transações passa. */
type MonthNavRange = {
  value: () => { de: string; ate: string } | null;
  onApply: (range: { de: string; ate: string }) => any;
  onClear: () => any;
};
declare function mountMonthNav(
  mountEl: HTMLElement | null,
  opts: {
    onMonth: (month: string) => void; month?: string; range?: MonthNavRange; page?: string;
    available?: () => string[]; currentMonth?: () => string;
  },
): {
  render: (month: string) => void; destroy: () => void; canNext: () => boolean;
  neighbor: (dir: 'prev' | 'next') => string | null;
  reloadRange: () => void;
};
declare function initMonthSwipe(
  scrollEl: HTMLElement | null, onPrev: () => void, onNext: () => void,
): void;
declare function initPullToRefresh(scrollEl: HTMLElement | null, onRefresh: () => Promise<any>): void;
declare function setViewMonth(month: string): void;
declare function todayMonth(): string;
declare function prevMonth(month: string): string;
declare function nextMonth(month: string): string;
declare function monthNavCeiling(
  range: { max?: string, maxByPage?: Record<string, string> } | null, page?: string,
  reference?: string,
): string;
/** Compra parcelada no cartão. Valores monetários em centavos. */
interface PurchaseInstallment {
  number: number | null;
  total: number | null;
  purchaseDate: string | null;
  totalAmount: number | null;
  /** Mês previsto da fatura (`YYYY-MM`), como o banco informa; só Open Finance. */
  billMonth: string | null;
  /** Vencimento da fatura em que a parcela foi lançada, quando já fechou. */
  billDueDate: string | null;
}

/** Leitura do payload antes de resolver o vencimento pelo id da fatura. */
interface ImportedInstallment extends Omit<PurchaseInstallment, 'billDueDate'> {
  billId: string | null;
  /** `false` quando `purchaseDate` vem de `originalDate`, que o banco pode ajustar por parcela. */
  purchaseDateReliable: boolean;
}

/** Parcelamento lido direto da Pluggy (`/v2/transactions?ids=`). */
interface InstallmentDetails {
  purchaseDate: string | null;
  billId: string | null;
  billForecastDate: string | null;
}

/** Fontes além do payload importado; funções para manter o índice puro. */
interface InstallmentContext {
  details(accountId: string, transactionId: string): InstallmentDetails | null;
  dueDate(accountId: string, billId: string | null): string | null;
  /** Mês da fatura revisado pelo banco para a transação, ou `null`. */
  billMonth(accountId: string, transactionId: string): string | null;
  /** Ids de transação do contexto cuja fatura revisada é `month`. */
  idsForMonth(accountId: string, month: string): string[];
}

interface InstallmentDetailsEntry {
  transactions: Record<string, InstallmentDetails>;
  lastAttemptAt: string | null;
  lastAttemptState: 'success' | 'unavailable' | 'invalid';
}

interface InstallmentDetailsDocument {
  schemaVersion: 1;
  accounts: Record<string, InstallmentDetailsEntry>;
}

interface LinkedPurchaseInstallment extends PurchaseInstallment {
  linkState: 'complete' | 'incomplete' | 'ambiguous' | 'unavailable';
  linkedCount: number;
  transactions: Array<{id: string; number: number; date: string; amount: number}>;
}
