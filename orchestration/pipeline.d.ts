import type { Phase, SyncCtx } from '../types';

export function setFlags(flags: Record<string, boolean | string[] | undefined>): void;
export const PHASES: Phase[];
/** Subconjunto do tick horário: bank sync do Actual + vínculo + Web Push. */
export const LIGHT_PHASES: Phase[];
export function runPhases(
  phases: Phase[],
  ctx: SyncCtx,
  phaseTimes: Record<string, string>
): Promise<void>;
export function doStructuredOutput(ctx: SyncCtx): void;
export function doLightStructuredOutput(ctx: SyncCtx): void;
export function doIndicadores(ctx: SyncCtx): Promise<void>;
export function doErrorNotifications(ctx: SyncCtx): Promise<void>;
export function doConsentHealthCheck(ctx: SyncCtx): Promise<void>;
export function doOpenFinanceExtract(ctx: SyncCtx): Promise<void>;
export function doNotifications(ctx: SyncCtx): Promise<void>;
export function sendBig4ReportEmail(): Promise<void>;
export function sendMonthlySpendingReportEmail(): Promise<void>;
export function runMonthlySpendingReport(): Promise<void>;
export function runBig4Report(): Promise<void>;
export function runAnnualReview(): Promise<void>;
export function runBackupOnly(): Promise<void>;
export function _registrarImportacaoManual(transacoes: any[], gatilho: string): void;
export function runPluggyImportOnly(): Promise<void>;
export function runAccountImportOnly(accountId: string): Promise<void>;
export function runOpenFinanceExtractOnly(): Promise<void>;
export function runOpenFinanceBackfillOnly(monthsBack: number): Promise<void>;
export function runActualSyncOnly(): Promise<void>;
export function runCategorizeOnly(): Promise<void>;
export function runMonthlyRetroactive(year: number, month: number): Promise<void>;
/** Contexto dos alertas operacionais; exportado para testar a troca de idioma. */
export function _alertContext(): { locale: 'en' | 'pt-BR'; t: (key: string, values?: Record<string, any>) => string };
/** Carimbo e linhas de falha localizados; exportados para testar os detalhes do alerta. */
export function _alertTimestamp(context: { formatLocale: string }): string;
export function _recordReportEmail(id: string, opts?: { date?: string; href?: string }): void;
/** Reconcilia os alertas de push; exportado para testar a fonte conferida. */
export function _reconcileAlertHistory(ctx: any): void;
export function _localizedFailureLines(
  failures: Array<{ name: string; error?: string | null }>,
  context: { t: (key: string, values?: Record<string, any>) => string }
): string[];
export function _localizedMissedReportLines(
  missed: Array<{ key: string; missedDays: number; lastSent: string | null }>,
  context: { t: (key: string, values?: Record<string, any>) => string; fmt: { fmtDayMonth: (value: string) => string } }
): string[];
