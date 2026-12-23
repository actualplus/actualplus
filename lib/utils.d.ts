// TypeScript type shim for lib/utils.js — the JS file uses Object.assign on module.exports,
// which tsc can't analyze. This .d.ts takes priority and provides full type info for the re-exports.
export function errMsg(e: unknown): string;
export function isJournalFd(fd: number, env: NodeJS.ProcessEnv, fstat: (fd: number) => {dev: number | bigint, ino: number | bigint}): boolean;
export function withJournalPrefix(msg: string, prefix: string): string;
export const CACHE_DIR: string;
export const RUN_STATE_FILE: string;
export function loadState(): Record<string, any>;
export function saveState(updates: Record<string, any>): void;
export function buildSyncFingerprint(...args: any[]): any;
export function fingerprintChanged(prev: any, curr: any): boolean;
export function fingerprintBalanceOrTxnChanged(prev: any, curr: any): boolean;
export function fingerprintDiff(prev: any, curr: any): string | null;
export function buildMonthlyReport(onBudgetBalances: any, offBudgetBalances: any, extras?: any, _now?: Date, opts?: { ptax?: number | null }): { netWorthHistory: Record<string, number | { balances: Record<string, number>; usd?: { balance: number; ptax: number; byId?: Record<string, number> } }>; report: any };
export function buildWeeklyReport(weekly: any): any;
export function openFinanceMonthsToExtract(_state: object, now?: Date): string[];
export function openFinanceBackfillMonths(monthsBack?: number, now?: Date): string[];
export function buildAlertFingerprint(ctx: any): {
  overdueIds: string[];
  overdraftCritical: string[];
  negativeNames: string[];
  atypicalIds: string[];
  revolvingBills: string[];
  closedBills?: string[];
  billPaidOverdraft: string[];
  staleDebts: string[];
  payslipCredits: string[];
  macroAlerts: string[];
};
export function alertTypesChanged(prev: any, curr: any): string[];
export function alertFingerprintAfterDelivery(prev: any, curr: any, deliveredTypes: string[]): any;
export const ALERT_TYPE_KEYS: Readonly<Record<string, string>>;
export function isFirstRunOfDay(): boolean;
export function markDayRun(): void;
export function markPluggySyncSuccess(): void;
export function markPluggyConnectionFailure(message: string): void;
export function markBudgetDownloadRun(): void;
export function markBudgetDownloadFailure(message: string): void;
export function markDaemonStart(): void;
export function isCrashStorm(_state?: object): boolean;
export function markDaemonSuccess(): void;
export function shouldSendFatalErrorAlert(_state?: object): boolean;
export function markFatalErrorAlerted(): void;
export function shouldSendVersionMismatchAlert(pair: string): boolean;
export function markVersionMismatchAlerted(pair: string): void;
export function shouldSendAccountConfigAlert(fingerprint: string): boolean;
export function markAccountConfigAlerted(fingerprint: string | null): void;
export function shouldSendBalanceDriftAlert(fingerprint: string): boolean;
export function markBalanceDriftSeen(fingerprint: string | null): void;
export function markBalanceDriftAlerted(fingerprint: string | null): void;
export function shouldSendInvestmentDriftAlert(fingerprint: string): boolean;
export function markInvestmentDriftSeen(fingerprint: string | null): void;
export function markInvestmentDriftAlerted(fingerprint: string | null): void;
export function shouldSendCapturaSemParAlert(fingerprint: string): boolean;
export function markCapturaSemParAlerted(fingerprint: string): void;
export function shouldAutoRepairSdk(pair: string): boolean;
export function markSdkAutoRepairAttempted(pair: string): void;
export function shouldNotifyServerVersionUpdate(version: string, build?: string): boolean;
export function markServerVersionNotified(version: string, build?: string): void;
export function isLlmBackingOff(_state?: object, _now?: number): boolean;
export function isProviderBackingOff(provider: string, _state?: Record<string, any> | null, _now?: number | null): boolean;
export function markProviderFailure(provider: string): { backoffMin: number; count: number };
export function markProviderSuccess(provider: string): void;
export function markLlmFailure(): { backoffMin: number; count: number };
export function markLlmSuccess(): void;
export function isBankQuietHours(_now: Date | undefined, startH: number, endH: number): boolean;
export function isFirstBusinessDayOfMonth(_now?: Date): boolean;
export function isFirstCalendarDayOfMonth(_now?: Date): boolean;
export function isLateSend(windowHour: number, _now?: Date): boolean;
export function isReportLate(report: 'morning' | 'night', _now?: Date): boolean;
export type MissedReport = {
  key: string;
  label: string;
  hour: number;
  lastSent: string | null;
  missedDays: number;
};
export type MissedReportSig = { key: string; missedDays: number };
export function computeMissedReports(st: Record<string, any>, _now?: Date): MissedReport[];
export function shouldNotifyMissedReports(missed: MissedReportSig[], _now?: Date): boolean;
export function markMissedReportsNotified(missed: MissedReportSig[], _now?: Date): void;
export function shouldEmitWeeklyReport(_now?: Date): boolean;
export function markWeeklyReportSent(): void;
export function shouldSendMonthlyEmail(_now?: Date): boolean;
export function markMonthlyEmailSent(): void;
export function shouldSendBig4Email(_now?: Date): boolean;
export function markBig4EmailSent(): void;
export function shouldSendMonthlySpendingReport(_now?: Date): boolean;
export function markMonthlySpendingReportSent(_now?: Date): void;
export function shouldSendBudgetForecastEmail(_now?: Date): boolean;
export function markBudgetForecastEmailSent(_now?: Date): void;
export function shouldSendDailyEmail(): boolean;
export function markDailyEmailSent(): void;
export function newImportIntegrityKeys(keys: string[], fingerprint: string | null): string[];
export function markImportIntegrityKeys(keys: string[]): void;
export function shouldSendMorningBriefing(_now?: Date): boolean;
export function markMorningBriefingSent(): void;
export function shouldSendPredictiveAlerts(sig: string): boolean;
export function markPredictiveAlertsSent(sig: string): void;
export function shouldSendWeeklyEmailReport(_now?: Date): boolean;
export function markWeeklyEmailSent(_now?: Date): void;
export function wantsChannel(type: string, channel: string): boolean;
export function parseMonthlyOf(str: string): { year: number; month: number } | null;
export const DAEMON_LOCK_FILE: string;
export const LOCK_FILE: string;
export function acquireLock(staleMs?: number): boolean;
export function releaseLock(): void;
export function acquireDaemonLock(): boolean;
export function releaseDaemonLock(): void;
export function daemonLockExists(): boolean;
export function suppressConsole(verbose?: boolean): void;
export function restoreConsole(): void;
export const outputLines: string[];
export function out(msg: string): void;
export function log(msg: string): void;
export function warn(msg: string): void;
export function formatAmount(cents: number, currency?: string): string;
export function toCents(value: unknown, options?: { negative?: boolean; strict?: boolean | string }): number | null;
export function isUSDAccount(name: string): boolean;
export function totalNetWorthBRL(balancesByName: Record<string, number | null | undefined>, ptax?: number | null): number;
export function historicalTotalNetWorth(entry: number | { balances: Record<string, number>; usd?: { balance: number; ptax: number; byId?: Record<string, number> } } | null | undefined): number | null;
export function accountCurrency(name: string): string;
export function overdraftTier(balance: number, limit: number): { tier: string; pct: number | null };
export function overdraftChanges(
  current: Array<{ name: string; balance: number; tier: string }>,
  atStart: Array<{ name: string; balance: number; tier: string }>,
): Array<{ name: string; kind: 'entrou' | 'saiu' | 'piorou' | 'melhorou'; balance: number; from: string | null; to: string | null }>;
export function todayStr(): string;
export function isTransferGroup(name: string): boolean;
export function transferGroupConfigStatus(
  groupNames: string[],
  patterns?: string[],
): { configured: string[]; disabled: boolean; matched: boolean; issue: 'disabled' | 'unmatched' | null };
export function scheduleDisplayCategory(
  row: { category?: string | null; group?: string | null },
  contributionNames: Set<string>,
): string | null;
export function request(url: string, options?: object, body?: any, _retries?: number): Promise<{ status: number; body: any }>;
export function getHttpRetryCount(): number;
export function isTransientNetworkError(e: unknown): boolean;
export {
  probeConnectivity, formatProbes, PROBE_TIMEOUT_MS, INTERNET_TARGETS,
} from './netcheck.js';
export {
  PREFERENCES_FILE, loadPreferences, setFavoriteAccount, setNextStepDismissed,
} from './preferences.js';
export function classifyNegativeAccounts(
  onBudgetBalances: any,
  offBudgetBalances: any,
  financialProfiles?: Map<string, ResolvedFinancialProfile>,
): {
  negativeAccounts: ClassifiedAccount[];
  overdraftAccounts: ClassifiedAccount[];
  creditCardAccounts: ClassifiedAccount[];
  loanAccounts: ClassifiedAccount[];
};
