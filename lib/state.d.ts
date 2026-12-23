export function loadState(): Record<string, any>;
export function saveState(updates: Record<string, any>): void;
export function buildSyncFingerprint(...args: any[]): any;
export function fingerprintChanged(prev: any, curr: any): boolean;
export function fingerprintBalanceOrTxnChanged(prev: any, curr: any): boolean;
export function fingerprintDiff(prev: any, curr: any): string | null;
export function buildMonthlyReport(
  onBudgetBalances: any,
  offBudgetBalances: any,
  extras?: any,
  _now?: Date,
  opts?: { ptax?: number | null }
): { netWorthHistory: Record<string, number | { balances: Record<string, number>; usd?: { balance: number; ptax: number; byId?: Record<string, number> } }>; report: any };
export function buildWeeklyReport(weekly: any): any;
export function openFinanceMonthsToExtract(_state: object, now?: Date): string[];
export function openFinanceBackfillMonths(monthsBack?: number, now?: Date): string[];
export function loadPredictiveAlertState(): { date: string; sig: string } | null;
export function savePredictiveAlertState(date: string, sig: string): void;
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
export const CACHE_DIR: string;
export const RUN_STATE_FILE: string;
export const STATE_DOCUMENT: {
  nome: string;
  versao: number;
  padrao: () => Record<string, any>;
  migrar: (doc: any) => Record<string, any>;
};
export function purgeLegacyPluggySession(): void;
