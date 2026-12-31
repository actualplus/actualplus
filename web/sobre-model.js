// @ts-check
'use strict';

/* UMD — regras puras da página Sobre (Node e browser). Sem DOM. Os semáforos,
   a leitura das janelas de sincronização e a faixa de estado moram aqui para
   a página só montar o DOM e para os limiares serem testáveis em Node. */
(function (root, factory) {
  const context = typeof module === 'object' && module.exports
    ? require('../lib/i18n.js').createLocaleContext('pt-BR')
    : /** @type {any} */ (root).Locale;
  const baseFmt = typeof module === 'object' && module.exports
    ? require('../lib/format-shared.js') : /** @type {any} */ (root).Fmt;
  const api = factory(baseFmt, context);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (root).SobreModel = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function factory(baseFmt, context) {
  const TZ = 'America/Sao_Paulo';
  const H = 3600000;
  const D = 86400000;
  const formatters = baseFmt.createForLocale ? baseFmt.createForLocale(context) : baseFmt;
  const t = (key, params = {}) => context.t('sobre:' + key, params);

  /** @typedef {'ok'|'warn'|'bad'|'wait'} Level */

  // Limiares de cada carimbo: verde abaixo de `okMs`, âmbar abaixo de `ambMs`,
  // vermelho dali para cima. O mensal sai no dia 1: o intervalo chega a 31 dias.
  const PLUGGY = { field: 'lastPluggyImport', okMs: 12 * H, ambMs: 36 * H };

  // Os rótulos são os nomes que os próprios e-mails carregam no assunto
  // (`reportName`) — a página não inventa um segundo nome.
  const EMAIL_DEFS = [
    { id: 'morning',  field: 'lastMorningBriefing',     labelKey: 'email.morning',  okMs: 30 * H, ambMs: 50 * H },
    { id: 'daily',    field: 'lastDailyEmail',          labelKey: 'email.daily',    okMs: 36 * H, ambMs: 60 * H },
    { id: 'weekly',   field: 'lastWeeklyEmail',         labelKey: 'email.weekly',   okMs: 8 * D,  ambMs: 14 * D },
    { id: 'monthly',  field: 'lastMonthlyEmail',        labelKey: 'email.monthly',  okMs: 33 * D, ambMs: 36 * D },
    { id: 'big4',     field: 'lastBig4Email',           labelKey: 'email.big4',     okMs: 33 * D, ambMs: 36 * D },
    { id: 'spending', field: 'lastMonthlySpending',     labelKey: 'email.spending', okMs: 33 * D, ambMs: 36 * D },
    { id: 'budget',   field: 'lastBudgetForecastEmail', labelKey: 'email.budget',   okMs: 33 * D, ambMs: 36 * D },
    { id: 'annual',   field: 'lastAnnualReviewEmail',   labelKey: 'email.annual',   okMs: 369 * D, ambMs: 376 * D },
  ];

  function emailsFor() {
    return EMAIL_DEFS.map(entry => ({ ...entry, label: t(entry.labelKey) }));
  }

  const EMAILS = emailsFor();

  /** @type {Record<string, string>} */
  const BUDGET_MODE_KEY = { tracking: 'budget.tracking', envelope: 'budget.envelope' };

  /** @param {number|null|undefined} s @returns {string} */
  function fmtUptime(s) {
    if (s == null) return '—';
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return d + 'd ' + h + 'h';
    if (h > 0) return h + 'h ' + m + 'min';
    return m + 'min';
  }

  /** @param {Date} d @returns {string} */
  const _dayBRT = d => d.toLocaleDateString(context.formatLocale, { timeZone: TZ });

  /** @param {Date} d @returns {number} */
  const _hourBRT = d => parseInt(d.toLocaleString(context.formatLocale, {
    hour: 'numeric', hourCycle: 'h23', timeZone: TZ,
  }), 10);

  /**
   * Quanto tempo faz, em texto curto; a data (ou hora) exata que o texto
   * sozinho não diz vai em `title`, para o tooltip, nunca entre parênteses.
   * @param {string|null|undefined} iso @param {Date} [now]
   * @returns {{text: string, dim: string, title?: string}}
   */
  function fmtRel(iso, now = new Date()) {
    if (!iso) return { text: '—', dim: '' };
    const then = new Date(iso);
    const diffMs = now.getTime() - then.getTime();
    const mins = Math.floor(diffMs / 60000);
    const days = Math.floor(diffMs / D);
    /** @param {Intl.DateTimeFormatOptions} opts */
    const loc = opts => then.toLocaleString(context.formatLocale, { timeZone: TZ, ...opts });
    const timeStr = loc({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

    if (mins < 1) return { text: t('rel.justNow'), dim: '' };
    if (mins < 60) return { text: t('rel.minutes', { count: mins }), dim: '', title: timeStr };
    if (_dayBRT(then) === _dayBRT(now)) return { text: t('rel.today', { time: timeStr }), dim: '' };
    if (_dayBRT(then) === _dayBRT(new Date(now.getTime() - D))) {
      return { text: t('rel.yesterday', { time: timeStr }), dim: '' };
    }
    const day = then.toLocaleDateString('en-CA', { timeZone: TZ });
    return { text: t('rel.days', { count: days }), dim: '', title: formatters.fmtDayMonth(day) + ' ' + timeStr };
  }

  /**
   * Semáforo de um carimbo. Sem carimbo não há veredito (`wait`): o daemon
   * pode nunca ter chegado àquele gatilho, e vermelho ali seria acusação.
   * @param {string|null|undefined} iso @param {number} okMs @param {number} ambMs @param {Date} [now]
   * @returns {Level}
   */
  function level(iso, okMs, ambMs, now = new Date()) {
    if (!iso) return 'wait';
    const diff = now.getTime() - new Date(iso).getTime();
    if (diff < okMs) return 'ok';
    if (diff < ambMs) return 'warn';
    return 'bad';
  }

  /**
   * @param {string|null|undefined} iso @param {{okMs: number, ambMs: number}} lim @param {Date} [now]
   * @returns {{text: string, dim: string, level: Level}}
   */
  function stampStatus(iso, lim, now = new Date()) {
    return { ...fmtRel(iso, now), level: level(iso, lim.okMs, lim.ambMs, now) };
  }

  /**
   * Mês da última extração Open Finance (`YYYY-MM`).
   * @param {string|null|undefined} monthStr @param {Date} [now]
   * @returns {{text: string, dim: string, title?: string, level: Level}|null}
   */
  function fmtOpenFinance(monthStr, now = new Date()) {
    if (!monthStr) return null;
    const parts = monthStr.split('-').map(Number);
    const y = parts[0], m = parts[1];
    if (!Number.isFinite(y) || !Number.isFinite(m)) return null;
    // Dia 15 em UTC: o dia 1 local, formatado em BRT, cairia no mês anterior
    // para qualquer browser a leste de São Paulo (fuso +14: 01/ago 00:00 local
    // é 31/jul 07:00 BRT). O 15 ao meio-dia UTC não cruza mês em fuso nenhum.
    const d = new Date(Date.UTC(y, m - 1, 15));
    const mAgo = (now.getFullYear() * 12 + now.getMonth()) - (y * 12 + (m - 1));
    const title = new Intl.DateTimeFormat(context.formatLocale, {
      month: 'long', year: 'numeric', timeZone: TZ,
    }).format(d);
    if (mAgo === 0) return { text: t('openfinance.thisMonth'), dim: '', title, level: 'ok' };
    if (mAgo === 1) return { text: t('openfinance.previousMonth'), dim: '', title, level: 'warn' };
    return { text: t('openfinance.monthsAgo', { count: mAgo }), dim: '', title, level: 'bad' };
  }

  /**
   * @param {{llmFailureCount?: number, llmNextRetry?: string|null}} d
   * @returns {{text: string, dim: string, level: Level}}
   */
  function llmStatus(d) {
    const fc = d.llmFailureCount ?? 0;
    const dim = fc === 0 ? '' : '(' + t('llm.failures', { count: fc }) + ')';
    if (fc === 0) return { text: t('llm.ok'), dim: '', level: 'ok' };
    if (d.llmNextRetry) return { text: t('llm.backoff'), dim, level: 'bad' };
    return { text: t('llm.degraded'), dim, level: 'warn' };
  }

  // As janelas completas importam o extrato do Actual Budget; a primeira e a
  // última têm o rótulo próprio. Derivar de `idx`, como o daemon faz, mantém a
  // página correta se as janelas mudarem.
  /** @param {number} idx @param {number} total @returns {{short: string, long: string}} */
  function _windowText(idx, total) {
    if (idx === 0) return { short: t('window.daily.short'), long: t('window.daily.long') };
    if (idx === total - 1) return { short: t('window.last.short'), long: t('window.last.long') };
    return { short: t('window.middle.short'), long: t('window.middle.long') };
  }

  /**
   * As janelas do dia com o estado de cada uma: feita, próxima ou depois. A
   * próxima é a janela em que o daemon vai acordar; se o próximo despertar não
   * cai numa janela (tick leve, retry), vale a hora de agora.
   * @param {number[]|undefined} windows @param {string|null|undefined} nextWake @param {Date} [now]
   * @returns {Array<{hour: number, state: 'done'|'next'|'fut', short: string, long: string, inText: string}>}
   */
  function windowPlan(windows, nextWake, now = new Date()) {
    if (!Array.isArray(windows) || windows.length === 0) return [];
    const sorted = [...windows].sort((a, b) => a - b);
    let nextH = -1;
    let inText = '';
    if (nextWake) {
      const nw = new Date(nextWake);
      // Depois da última janela o próximo despertar já é o de amanhã. Comparar
      // só a hora faria a primeira janela de hoje voltar a "próxima" e as
      // demais virarem futuras; o dia em São Paulo separa os dois dias.
      if (_dayBRT(nw) === _dayBRT(now)) {
        nextH = _hourBRT(nw);
        const diffMs = nw.getTime() - now.getTime();
        const dh = Math.floor(diffMs / H);
        const dm = Math.floor((diffMs % H) / 60000);
        inText = diffMs <= 0 ? '' : dh > 0
          ? t('window.inHours', { hours: dh, minutes: dm })
          : t('window.inMinutes', { minutes: dm });
      }
    }
    const nowH = _hourBRT(now);
    const nextIdx = sorted.indexOf(nextH);
    return sorted.map((hour, idx) => {
      /** @type {'done'|'next'|'fut'} */
      let state;
      if (nextIdx !== -1) state = idx < nextIdx ? 'done' : idx === nextIdx ? 'next' : 'fut';
      else state = hour <= nowH ? 'done' : 'fut';
      return { hour, state, ..._windowText(idx, sorted.length), inText: state === 'next' ? inText : '' };
    });
  }

  // A sincronização leve não vira janela: são até 11 horários, e enfileirá-los
  // afogaria as que de fato produzem e-mail e resumo. Mas precisa aparecer,
  // senão a página afirma "4 sincronizações por dia" enquanto o daemon faz 15.
  /** @param {number[]|undefined} horas @returns {{short: string, long: string}|null} */
  function lightSyncNote(horas) {
    if (!Array.isArray(horas) || horas.length === 0) return null;
    const sorted = [...horas].sort((a, b) => a - b);
    // Contíguo vira faixa ("8h–18h"); esparso vira lista.
    const contiguo = sorted.every((h, i) => i === 0 || h === sorted[i - 1] + 1);
    const quando = contiguo && sorted.length > 1
      ? sorted[0] + 'h–' + sorted[sorted.length - 1] + 'h'
      : sorted.map(h => h + 'h').join(', ');
    return {
      short: t('light.short', { when: quando }),
      long: t('light.long', { when: quando }),
    };
  }

  /** @param {Level[]} levels @returns {Level} */
  function _worst(levels) {
    if (levels.includes('bad')) return 'bad';
    if (levels.includes('warn')) return 'warn';
    if (levels.includes('ok')) return 'ok';
    return 'wait';
  }

  /**
   * Tempo de resposta: abaixo de 1 s em milissegundos inteiros, acima em
   * segundos com uma casa.
   * @param {number|null|undefined} ms @returns {string}
   */
  function fmtLatency(ms) {
    if (ms == null) return '—';
    if (Math.round(ms) < 1000) return context.number(Math.round(ms)) + ' ms';
    return context.number(ms / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' s';
  }

  /**
   * Mediana de algumas medidas — uma chamada lenta isolada não vira o número.
   * @param {number[]} values @returns {number|null}
   */
  function medianMs(values) {
    if (!values.length) return null;
    const v = [...values].sort((a, b) => a - b);
    const mid = Math.floor(v.length / 2);
    return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
  }

  /** Nome da máquina que respondeu a página. @param {{host?: string|null}} d */
  function hostLine(d) {
    return d.host || '—';
  }

  /**
   * Conexão com o servidor do Actual, pelo probe que o daemon faz a cada ciclo:
   * o tempo, ou que não respondeu. Sem URL é vermelho; antes do primeiro ciclo
   * não há medida, e a página não supõe "conectado". Fonte única da linha e do
   * chip. O endereço mora em `actualHostLine` (a linha curta cabe no telefone).
   * @param {any} d  payload de /api/diagnostics
   * @returns {{text: string, dim: string, level: Level}}
   */
  function actualStatus(d) {
    if (!d.abServerUrl) return { text: t('actual.notConfigured'), dim: '', level: 'bad' };
    const probe = d.actualProbe;
    if (!probe) return { text: t('actual.waiting'), dim: '', level: 'wait' };
    const quando = t('actual.at', {
      time: new Date(probe.at).toLocaleTimeString(context.formatLocale, {
        timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }),
    });
    return probe.ok
      ? { text: fmtLatency(probe.ms), dim: quando, level: 'ok' }
      : { text: t('actual.noResponse'), dim: quando, level: 'bad' };
  }

  /** Endereço do servidor do Actual, sem protocolo nem barra final. @param {any} d */
  function actualHostLine(d) {
    if (!d.abServerUrl) return t('actual.notConfigured');
    return String(d.abServerUrl).replace(/^https?:\/\//, '').replace(/\/$/, '');
  }

  /**
   * A faixa de estado: um serviço por chip e o que pede atenção. `target` é a
   * linha da página que detalha o serviço.
   * @param {any} d  payload de /api/diagnostics
   * @param {Date} [now]
   */
  function systemState(d, now = new Date()) {
    // Erro de sincronização só conta quando é mais novo que o último sucesso:
    // a sincronização seguinte que funciona apaga o alerta sozinha.
    const pluggyError = (() => {
      if (!d.pluggyLastErrorAt) return null;
      const failedAt = new Date(d.pluggyLastErrorAt);
      if (Number.isNaN(failedAt.getTime())) return null;
      const success = d.lastPluggyImport ? new Date(d.lastPluggyImport) : null;
      if (success && !Number.isNaN(success.getTime())
        && failedAt.getTime() < success.getTime()) return null;
      return fmtRel(d.pluggyLastErrorAt, now);
    })();
    const pluggy = pluggyError
      ? { ...pluggyError, level: /** @type {Level} */ ('bad') }
      : stampStatus(d.lastPluggyImport, PLUGGY, now);
    const emails = EMAILS.map(e => ({ ...e, ...stampStatus(d[e.field], e, now) }));
    const late = emails.filter(e => e.level === 'warn' || e.level === 'bad');
    const of = fmtOpenFinance(d.lastOpenFinanceExtract, now);
    const ia = llmStatus(d);
    const actual = actualStatus(d);
    const services = [
      { id: 'actual', label: t('system.actual'), target: 'sb-server', state: actual.level,
        text: !d.abServerUrl ? t('actual.notConfigured')
          : !d.actualProbe ? t('actual.waiting')
            : d.actualProbe.ok ? t('actual.connected', { latency: fmtLatency(d.actualProbe.ms) })
              : t('actual.lastCycleNoResponse') },
      { id: 'pluggy', label: t('system.pluggy'), target: 'sb-pluggy', state: pluggy.level,
        text: pluggyError ? t('system.pluggyFailed', { text: pluggy.text })
          : pluggy.level === 'wait' ? t('system.pluggyNever') : t('system.pluggyLast', { text: pluggy.text }) },
      { id: 'emails', label: t('system.emails'), target: 'sb-emails', state: _worst(emails.map(e => e.level)),
        text: late.length
          ? late.map(e => e.label + ' ' + e.text).join(', ')
          : t('system.emailsUpToDate', {
            ok: emails.filter(e => e.level === 'ok').length, total: emails.length,
          }) },
      { id: 'ia', label: t('system.ai'), target: 'sb-llm', state: ia.level, text: ia.text },
      { id: 'openfinance', label: t('system.openFinance'), target: 'sb-openfinance',
        state: of ? of.level : /** @type {Level} */ ('wait'),
        text: of ? t('system.statement', { text: of.text }) : t('system.noExtraction') },
    ];
    const attention = services.filter(s => s.state === 'warn' || s.state === 'bad');
    // Serviço ainda sem resultado não é problema, mas também não é "em dia":
    // a faixa precisa dizer que a verificação está em curso.
    const pending = !attention.length && services.some(s => s.state === 'wait');
    return {
      level: attention.length ? _worst(attention.map(s => s.state)) : pending ? 'wait' : 'ok',
      services, attention, pending,
    };
  }

  /** @param {{budgetName?: string|null, budgetMode?: string|null}} d @returns {string} */
  function budgetLine(d) {
    let mode = null;
    if (d.budgetMode) {
      try { mode = BUDGET_MODE_KEY[d.budgetMode] ? t(BUDGET_MODE_KEY[d.budgetMode]) : d.budgetMode; }
      catch { mode = d.budgetMode; }
    }
    return [d.budgetName, mode].filter(Boolean).join(' · ') || '—';
  }

  /** @param {{version?: string, build?: string}} d @returns {string} */
  function appVersionLine(d) {
    if (!d.version) return '—';
    const prefix = d.version + '-';
    const hash = d.build && d.build.startsWith(prefix) ? d.build.slice(prefix.length) : '';
    return 'v' + d.version + (hash ? t('version.build', { hash }) : '');
  }

  /**
   * Estado da consulta de versão nova (`update` de GET /api/diagnostics).
   * `available: null` é "não sabemos", nunca "atualizado". `null` quando o
   * servidor não manda o dado.
   * @param {{enabled: boolean, current?: string, latest: string|null, url: string|null,
   *   checkedAt: string|null, available: boolean|null}|undefined} update @param {Date} [now]
   * @returns {{text: string, detail: string, notesUrl: string|null, howTo: boolean}|null}
   */
  function updateView(update, now = new Date()) {
    if (!update) return null;
    const quiet = { detail: '', notesUrl: null, howTo: false };
    if (!update.enabled) return { ...quiet, text: t('update.disabled') };
    if (!update.latest) return { ...quiet, text: t('update.pending') };
    const version = update.latest;
    if (update.available) {
      return { ...quiet, text: t('update.available', { version }), notesUrl: update.url, howTo: true };
    }
    if (update.available == null) {
      return { ...quiet, text: t('update.published', { version }),
        detail: t('update.notCompared'), notesUrl: update.url };
    }
    const checked = update.checkedAt
      ? t('update.checked', { when: fmtRel(update.checkedAt, now).text }) : '';
    return { ...quiet, text: t('update.current'), detail: checked };
  }

  /**
   * @param {{abApiVersion?: string|null, abServerVersion?: string|null, sdkCompat?: boolean|null}} d
   * @returns {{text: string, level: Level}}
   */
  function sdkLine(d) {
    if (!d.abApiVersion && !d.abServerVersion) return { text: '—', level: 'wait' };
    const pair = (d.abApiVersion || '?') + ' × ' + (d.abServerVersion || '?');
    if (d.sdkCompat == null) return { text: pair, level: 'wait' };
    return d.sdkCompat
      ? { text: t('sdk.compatible', { pair }), level: 'ok' }
      : { text: t('sdk.incompatible', { pair }), level: 'bad' };
  }

  // ── Desempenho (telemetria, daemon/telemetry.js) ──────────────────────────

  /** Nome da tela que cada rota serve; rota sem nome aparece como caminho. */
  /** @type {Record<string, string>} */
  const ROUTE_KEYS = {
    '/api/dashboard': 'route.dashboard',
    '/api/mes': 'route.mes',
    '/api/horizonte': 'route.horizonte',
    '/api/horizonte?recorte=evolucao': 'route.horizonteEvolution',
    '/api/horizonte?recorte=seguranca': 'route.horizonteSafety',
    '/api/seguranca': 'route.horizonte',
    '/api/transacoes': 'route.transactions',
    '/api/contas': 'route.accounts',
    '/api/plano': 'route.plan',
    '/api/relatorios/historico': 'route.reports',
    '/api/forecast': 'route.forecast',
    '/api/mercado': 'route.market',
    '/api/month-range': 'route.monthRange',
    '/api/diagnostics': 'route.about',
    '/api/insights/finais-de-semana': 'route.insightsWeekends',
    '/api/insights/custo-do-dinheiro': 'route.insightsMoney',
    '/api/insights/fora-do-padrao': 'route.insightsOutliers',
    '/api/insights/dias-sem-gasto': 'route.insightsSpendFree',
    '/api/insights/divida-ou-reserva': 'route.insightsDebt',
    '/api/insights/recorrencias': 'route.insightsRecurring',
  };
  const OUTRO_MES = ' · outro mês';
  /** @type {Record<string, string>} */
  const DEVICE_KEYS = { iphone: 'device.iphone', desktop: 'device.desktop', outro: 'device.other' };

  /** @param {string} route */
  function routeLabel(route) {
    const outro = route.endsWith(OUTRO_MES);
    const base = outro ? route.slice(0, -OUTRO_MES.length) : route;
    const page = /^\/api\/page\/([a-z-]+)$/.exec(base);
    /** @type {string} */
    const nome = page ? t('route.pageStructure', { page: page[1] })
      : ROUTE_KEYS[base] ? t(ROUTE_KEYS[base]) : base;
    return outro ? t('route.otherMonth', { name: nome }) : nome;
  }

  /** @param {number} ms */
  function fmtDuration(ms) {
    const min = Math.round(ms / 60000);
    if (min < 1) return context.number(Math.max(1, Math.round(ms / 1000))) + ' s';
    if (min < 60) return context.number(min) + ' min';
    return context.number(min / 60, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' h';
  }

  /** @param {{outages: number, outageMs: number, maxOutageMs: number}} r */
  function reachLine(r) {
    if (!r.outages) return t('reach.never');
    return t('reach.summary', {
      times: t('reach.times', { count: r.outages }),
      total: fmtDuration(r.outageMs),
      longest: fmtDuration(r.maxOutageMs),
    });
  }

  /** @param {Record<string, number>} protocols */
  function protocolLine(protocols) {
    const total = Object.values(protocols).reduce((a, n) => a + n, 0);
    if (!total) return '—';
    return Object.entries(protocols).sort((a, b) => b[1] - a[1])
      .map(([p, n]) => p + ' ' + Math.round((n / total) * 100) + '%').join(' · ');
  }

  /**
   * Quantas sondas de alcance abriram conexão nova e quanto o TCP + TLS custou.
   * @param {{n: number, newConnPct: number|null, connect: {p50Ms: number|null}}|undefined} p
   */
  function probeLine(p) {
    if (!p || !p.n) return '—';
    const base = t('probe.share', { percent: p.newConnPct, count: p.n });
    return p.connect.p50Ms == null ? base : base + ' · ' + t('probe.tcpTls', { value: fmtLatency(p.connect.p50Ms) });
  }

  /** @param {number|null} p50 @param {number|null} p95 */
  function latencyPair(p50, p95) {
    if (p50 == null) return '—';
    return fmtLatency(p50) + (p95 == null ? '' : ' · p95 ' + fmtLatency(p95));
  }

  /**
   * Uma linha por rota: tempo do servidor e deste tipo de aparelho (medianas)
   * e quanto o cache serviu; as mais usadas no aparelho primeiro.
   * @param {any[]} server @param {any} dev
   */
  function performanceRows(server, dev) {
    /**
     * @typedef {{label: string, server: string, device: string, cache: string, n: number}} Linha
     * @type {Map<string, Linha>}
     */
    const linhas = new Map();
    /** @param {string} route */
    function linha(route) {
      let l = linhas.get(route);
      if (!l) {
        l = { label: routeLabel(route), server: '—', device: '—', cache: '—', n: 0 };
        linhas.set(route, l);
      }
      return l;
    }
    for (const r of server) linha(r.route).server = fmtLatency(r.p50Ms);
    for (const r of (dev ? dev.routes : [])) {
      const l = linha(r.route);
      l.device = fmtLatency(r.p50Ms);
      l.cache = r.cacheHitPct == null ? '—' : r.cacheHitPct + '%';
      l.n = r.n;
    }
    return [...linhas.values()]
      .sort((a, b) => b.n - a.n || context.compare(a.label, b.label));
  }

  /**
   * O cartão Desempenho para o tipo de aparelho que está vendo a página: os
   * fatos do aparelho (rede, conexão, protocolo, sonda, tela, alcance) e as linhas por tela.
   * @param {any} telemetry payload de GET /api/telemetry
   * @param {string} device 'iphone' | 'desktop' | 'outro'
   */
  function performanceView(telemetry, device) {
    const dev = telemetry.devices && telemetry.devices[device];
    const server = telemetry.server || [];
    const dias = (telemetry.days || []).length;
    const paint = dev && dev.paint;
    return {
      hasData: server.length > 0 || Boolean(dev),
      period: dias === 1 ? t('performance.today') : t('performance.lastDays', { count: dias }),
      deviceLabel: DEVICE_KEYS[device] ? t(DEVICE_KEYS[device]) : device,
      facts: dev ? [
        { label: t('performance.network'), value: latencyPair(dev.net.p50Ms, dev.net.p95Ms) },
        { label: t('performance.newConnection'),
          value: dev.newConnPct == null ? '—' : dev.newConnPct + '%' },
        { label: t('performance.protocol'), value: protocolLine(dev.protocols) },
        { label: t('performance.probe'), value: probeLine(dev.probe) },
        { label: t('performance.paintCache'),
          value: latencyPair(paint.cache.p50Ms, paint.cache.p95Ms) },
        { label: t('performance.paintNetwork'), value: latencyPair(paint.net.p50Ms, paint.net.p95Ms) },
        { label: t('performance.reach'), value: reachLine(dev.reach) },
      ] : [],
      rows: performanceRows(server, dev),
    };
  }

  return {
    TZ, PLUGGY, EMAILS,
    routeLabel, reachLine, protocolLine, probeLine, performanceView,
    fmtUptime, fmtRel, level, stampStatus, fmtOpenFinance, llmStatus,
    windowPlan, lightSyncNote, systemState, budgetLine, appVersionLine, updateView, sdkLine,
    fmtLatency, fmtDuration, medianMs, hostLine, actualStatus, actualHostLine,
    createForLocale: localeContext => factory(localeContext.fmt || baseFmt.createForLocale(localeContext), localeContext),
  };
}));
