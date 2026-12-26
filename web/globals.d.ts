// Globais do frontend. As páginas são scripts clássicos carregados em ordem
// (`buildScripts`, daemon/chrome.js): um arquivo usa o que o anterior pendurou em
// `window`. Declarar aqui é o que deixa o typecheck enxergar essa costura — um
// nome que some da fonte vira erro de tipo, e não ReferenceError no browser.
// O types.d.ts da raiz declara alguns destes para o typecheck do Node; ele não
// entra aqui porque redeclararia o que app.js define de verdade.

declare module 'chart.js' {
  // Chart.js é vendorizado (vendor/chart.umd.min.js), sem pacote de tipos.
  export type Chart = any;
  export type ChartConfiguration = any;
  export type ChartOptions = any;
  export type ChartDataset = any;
  export type TooltipItem<T = any> = any;
  export type Plugin = any;
  export type ScriptableContext<T = any> = any;
}

interface Window {
  PayeeDuplicates: { mount(root: HTMLElement): { refresh(): Promise<void>, teardown(): void } };
  Pages: Record<string, {
    init: (root: HTMLElement) => any, teardown?: () => void, prefetch?: (...args: any[]) => any, canLeave?: () => boolean | Promise<boolean>, refresh?: () => Promise<any>,
  }>;
  Chart: any;
  Fmt: any;
  TextFold: typeof import("../lib/text.js");
  Locale: BrowserLocaleContext;
  Charts: any;
  MesView: any;
  TransacoesModel: any;
  DashboardModel: any;
  MercadoLivreConfig: any;
  MercadoLivreConfigModel: any;
  AmazonConfig: any;
  ComprasConfig: any;
  AmazonConfigModel: any;
  CapturaConfig: any;
  CapturaConfigModel: any;
  McpConfig: any;
  McpConfigModel: any;
  ConfiguracaoModel: any;
  MercadoModel: any;
  ForecastModel: any;
  RelatoriosModel: any;
  TagsModel: any;
  LiquidezModel: typeof import('./liquidez-model.js');
  CenarioModel: typeof import('./cenario-model.js');
  CenarioAlternativas: typeof import('./cenario-alternativas.js');
  CenarioComparacaoModel: typeof import('./cenario-comparacao-model.js');
  CenarioComparacao: { render(slot: HTMLElement, input: any): void; clear(slot: HTMLElement): void;
    onClick(event: Event): void };
  CenarioExemplos: typeof import('./cenario-exemplos.js');
  ForecastTotaisModel: typeof import('./forecast-totais-model.js');
  SobreModel: any;
  __swUpdatePending?: boolean;
}

declare var DashboardModel: any;
type BrowserLocaleContext = ReturnType<typeof import('../lib/i18n.js').createLocaleContext> & {
  fmt: ReturnType<typeof import('../lib/format-shared.js').createForLocale>;
  remember(locale: string): void;
  pageHtml(page: { template?: string, locale?: string, html: string }): string;
};
declare var Locale: BrowserLocaleContext;
declare var MercadoModel: any;
declare var Dobras: typeof import("./dobras.js");
declare function createPageLoader(refs: any): any;
declare function revealContent(els: any): void;
declare function mountMonthChrome(o: any): any;
/** Telemetria do aparelho (web/lib/telemetry.js). */
declare function telemetryNoteCache(url: string, hit: boolean): void;
declare function telemetryNotePaint(ms: number, fromCache: boolean): void;
declare function invalidateFinancialCache(): Promise<void>;
declare function telemetryDevice(): string;
declare function prefetchMonths(
  urlsFor: (month: string) => string[], page?: string,
  currentMonth?: string | (() => string),
): Promise<unknown[]>;
declare function clearLocalData(opts?: { onBlocked?: () => void, afterClear?: () => Promise<void> }): Promise<void>;
declare function ensureCached(url: string): Promise<void>;
/** Apaga os parciais guardados de páginas fora de `keys`. */
declare function prunePageCache(keys: string[]): Promise<void>;
declare function confirmDialog(opts: {
  title: string, body?: string | Node, confirmLabel?: string, cancelLabel?: string, danger?: boolean,
}): Promise<boolean>;
declare function bindDialog(dlg: HTMLDialogElement, opts?: {
  opener?: Element | null, onClose?: () => void, closeOnBackdrop?: boolean,
  initialFocus?: HTMLElement | string | null, preventScroll?: boolean,
}): { show: () => void, close: (opts?: { refocus?: boolean }) => void };
declare function openStatementDialog(opts: {
  title: string, titleId?: string, subtitle?: string, bodyHtml: string,
  actions: { key: string, label: string, primary?: boolean, hidden?: boolean, attrs?: string }[],
  actionAttr?: string, opener?: Element | null, wire?: (dlg: HTMLDialogElement) => void,
}): HTMLDialogElement;
declare function statementErrorHtml(
  view: { title: string, message: string, lines: string[], json: string | null }, readJsonLabel: string,
): string;
declare function skipScheduleOccurrence(opts: {
  id: string, name: string, date: string, button?: HTMLButtonElement | null,
  inferred?: boolean, reload: () => Promise<any>,
}): Promise<boolean>;
declare function payScheduleOccurrence(opts: {
  id: string, date: string, receive: boolean, button: HTMLButtonElement, reload: () => Promise<any>,
}): Promise<boolean>;
declare function markScheduleOccurrencePaid(opts: {
  id: string, name: string, date: string, button?: HTMLButtonElement | null,
  reload: () => Promise<any>,
}): Promise<boolean>;
declare function linkScheduleOccurrence(opts: {
  id: string, name: string, date: string, button?: HTMLButtonElement | null,
  reload: () => Promise<any>,
}): Promise<boolean>;
declare function cachedFetch(
  url: string,
  opts?: { onUpdate?: (data: any) => void, usable?: (data: any) => boolean, background?: boolean,
    revalidate?: boolean },
): Promise<{ data: any, fromCache: boolean }>;
/** web/lib/http.js: `null` quando a sessão venceu (a página já vai ao login). */
declare function apiFetch(url: string, init?: RequestInit): Promise<Response | null>;
/** web/lib/http.js: recusa de sessão aguarda a limpeza compartilhada antes do login. */
declare function sessionExpired(): Promise<any>;
declare function apiJson(url: string, opts?: {
  method?: string, body?: any, signal?: AbortSignal, isCurrent?: () => boolean,
  requireOk?: boolean, allowUnauthorized?: boolean, headers?: Record<string, string>, cache?: RequestCache,
}): Promise<any>;
declare function apiPost(url: string, body?: any, opts?: Parameters<typeof apiJson>[1]): Promise<any>;
/** Recorte de data do seletor de mês — opt-in, só a página de Transações passa. */
type MonthNavRange = {
  value: () => { de: string; ate: string } | null;
  onApply: (range: { de: string; ate: string }) => any;
  onClear: () => any;
};
