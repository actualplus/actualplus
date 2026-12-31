// Globais do frontend. As páginas são scripts clássicos carregados em ordem
// (`buildScripts`, daemon/chrome.js): um arquivo usa o que o anterior pendurou em
// `window`. Declarar aqui é o que deixa o typecheck enxergar essa costura — um
// nome que some da fonte vira erro de tipo, e não ReferenceError no browser.
// O types.d.ts da raiz também fornece as declarações usadas pelos módulos UMD.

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
  AppActions: {
    accountSync(id: string, name: string, button: HTMLElement | null): Promise<void>;
    emailResend(id: string, label: string, button: HTMLElement | null): Promise<void>;
  };
  PayeeDuplicates: { mount(root: HTMLElement): { refresh(): Promise<void>, teardown(): void } };
  Pages: Record<string, {
    init: (root: HTMLElement) => unknown, teardown?: () => void, prefetch?: () => unknown,
    canLeave?: () => boolean | Promise<boolean>, refresh?: () => Promise<unknown>,
  }>;
  Chart: any;
  Fmt: typeof import('../lib/format-shared.js');
  TextFold: typeof import("../lib/text.js");
  Locale: BrowserLocaleContext;
  Charts: typeof import('./charts.js');
  MesView: typeof import('./mes.js');
  TransacoesModel: typeof import('./transacoes-model.js');
  DashboardModel: typeof import('./dashboard-model.js');
  MercadoLivreConfig: typeof import('./mercado-livre-config.js');
  MercadoLivreConfigModel: typeof import('./mercado-livre-config-model.js');
  AmazonConfig: typeof import('./amazon-config.js');
  ComprasConfig: typeof import('./compras-config.js');
  AmazonConfigModel: typeof import('./amazon-config-model.js');
  CapturaConfig: typeof import('./captura-config.js');
  CapturaConfigModel: typeof import('./captura-config-model.js');
  McpConfig: typeof import('./mcp-config.js');
  McpConfigModel: typeof import('./mcp-config-model.js');
  ConfiguracaoModel: typeof import('./configuracao-model.js');
  MercadoModel: typeof import('./mercado-model.js');
  ForecastModel: typeof import('./forecast-model.js');
  ForecastAnoModel: typeof import('./forecast-ano-model.js');
  ForecastAno: {
    init(root: HTMLElement,
      view: { load: () => Promise<unknown>; cancel: () => void }): void;
    load(): Promise<unknown>;
    offer(year: number | null | undefined): void;
    teardown(): void;
  };
  RelatoriosModel: typeof import('./relatorios-model.js');
  TagsModel: typeof import('./tags-model.js');
  ContasModel: typeof import('./contas-model.js');
  HoleriteModel: typeof import('./holerite-model.js');
  SetupModel: typeof import('./setup-model.js');
  PlanoModel: typeof import('./plano-model.js');
  AgendamentosModel: typeof import('./agendamentos-model.js');
  ImportRulesModel: typeof import('./import-rules-model.js');
  PergunteModel: typeof import('./pergunte-model.js');
  InsightsModel: typeof import('./insights-model.js');
  LiquidezModel: typeof import('./liquidez-model.js');
  CenarioModel: typeof import('./cenario-model.js');
  CenarioAlternativas: typeof import('./cenario-alternativas.js');
  CenarioComparacaoModel: typeof import('./cenario-comparacao-model.js');
  CenarioComparacao: typeof import('./cenario-comparacao.js');
  CenarioExemplos: typeof import('./cenario-exemplos.js');
  ForecastTotaisModel: typeof import('./forecast-totais-model.js');
  SobreModel: typeof import('./sobre-model.js');
  __swUpdatePending?: boolean;
}

declare var ContasModel: Window['ContasModel'];
declare var HoleriteModel: Window['HoleriteModel'];
declare var TransacoesModel: Window['TransacoesModel'];
declare var DashboardModel: Window['DashboardModel'];
type BrowserLocaleContext = ReturnType<typeof import('../lib/i18n.js').createLocaleContext> & {
  fmt: ReturnType<typeof import('../lib/format-shared.js').createForLocale>;
  remember(locale: string): void;
  pageHtml(page: { template?: string, locale?: string, html?: string }): string;
};
declare var Locale: BrowserLocaleContext;
declare var MercadoModel: Window['MercadoModel'];
declare var Dobras: typeof import("./dobras.js");
declare var createPageLoader: typeof import('./lib/page.js').createPageLoader;
declare var revealContent: typeof import('./lib/page.js').revealContent;
declare var keepViewState: typeof import('./lib/page.js').keepViewState;
declare var mountMonthChrome: typeof import('./lib/page.js').mountMonthChrome;
/** Telemetria do aparelho (web/lib/telemetry.js). */
declare function telemetryNoteCache(url: string, hit: boolean): void;
declare function telemetryNotePaint(ms: number, fromCache: boolean): void;
declare function invalidateFinancialCache(): Promise<void>;
declare function telemetryDevice(): string;
declare function prefetchMonths(
  urlsFor: (month: string) => import('./data-contract').CacheUrl[], page?: string,
  currentMonth?: string | (() => string),
): Promise<unknown[]>;
declare function clearLocalData(opts?: { onBlocked?: () => void, afterClear?: () => Promise<void> }): Promise<void>;
declare function ensureCached(url: import('./data-contract').CacheUrl): Promise<void>;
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
/** web/lib/http.js: `null` quando a sessão venceu (a página já vai ao login). */
declare function apiFetch(url: string, init?: RequestInit & { timeoutMs?: number }): Promise<Response | null>;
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
