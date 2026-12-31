type GradeLine = {
  origin: 'payroll' | 'transaction'; labelKey?: string; values: Array<number | null>;
};
export type GradeCats = GradeLine & { cat: string };
export type GradeGroup = GradeLine & { key: string; grp: string; cats: GradeCats[] };
export type GradeBucket = GradeLine & { key: string; groups: GradeGroup[]; cats?: GradeCats[] };
export type GradeMonth = {
  month: string; label: string;
  receita: number | null; despesa: number | null; aportes: number | null;
  destinado: number | null; saldo: number | null; saldoOrcado: number | null;
  transferencias: number | null;
  fundingAllocated?: number | null; fundingCarryIn?: number | null;
  fundingCapacity?: number | null; fundingBalance?: number | null;
};
export type Grade = {
  label: string;
  months: GradeMonth[];
  incomeSources: GradeCats[];
  buckets: GradeBucket[];
  /** `noAverage`: algum mês tem total sem as partes, e a média delas não fecharia. */
  transfers?: Array<GradeCats & { noAverage?: boolean }>;
  budgetMode?: 'tracking' | 'envelope';
};
export function buildHistoricalGrade(
  monthReports: Array<{ month: string; label: string; report: any; cashChange?: number | null }>,
): Grade;
export const BUCKET_ORDER: string[];
export function temDadoReport(report: any, cashChange?: number | null): boolean;
