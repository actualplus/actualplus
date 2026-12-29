// @ts-check
/* contas-model.js — regras financeiras puras de apresentação da CONTAS. */
(function (factory) {
  const context = typeof module === 'object' && module.exports
    ? require('../lib/i18n.js').createLocaleContext('pt-BR')
    : /** @type {any} */ (globalThis).Locale;
  const TooltipBlocks = typeof module === 'object' && module.exports
    ? require('../lib/tooltip-blocks.js')
    : /** @type {any} */ (globalThis).TooltipBlocks;
  const CreditTiers = typeof module === 'object' && module.exports
    ? require('../lib/credit-tiers.js')
    : /** @type {any} */ (globalThis).CreditTiers;
  const api = factory(context.fmt, context, TooltipBlocks, CreditTiers);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (globalThis).ContasModel = api;
}(function factory(Fmt, context, TooltipBlocks, CreditTiers) {
  'use strict';
  const t = (key, params = {}) => context.t('contas:' + key, params);

  // ─── TOOLTIPS EM BLOCOS ───────────────────────────────────────────────────
  // Composição (o que forma o valor), resultado (o valor e o efeito) e notas
  // (exclusões, indisponibilidade, método e orientação). O helper descarta só
  // linha ausente: zero é dado e continua; indisponível é texto, nunca zero.

  /** @param {{composition?: any[], result?: any[], notes?: any[]}} o @returns {string} */
  function tip(o) {
    return TooltipBlocks.tooltipText(o);
  }

  /** @param {unknown} value @returns {number|null} */
  function _amountOrNull(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  /**
   * Tooltip do patrimônio: explica o que entra e o que fica de fora, sem repetir
   * o número nem listar ativos, dívidas e ilíquidos com valor. Das contas
   * ilíquidas fica só a data do último lançamento de cada uma, sem saldo.
   * Conta sem saldo sincronizado e conta em USD sem cotação ficam declaradas
   * nas notas, e o holerite entra só como referência (nunca na soma).
   * @param {{period?: string, current: boolean, accounts?: any, netWorth?: number|null,
   *   asOf?: string|null, payrollReference?: any, ptax?: {value: number, refDate: string|null}|null}} o @returns {string} */
  function netWorthTip(o) {
    const brl = [...(o.accounts?.onBudget || []), ...(o.accounts?.offBudget || [])]
      .filter(account => !Fmt.isUSDAccount(account.name));
    const missing = brl.some(account => _amountOrNull(account.balance) == null);
    const parts = Fmt.netWorthParts(o.accounts, o.ptax?.value);
    const usdWithoutRate = parts.usdCount > 0 && parts.usdBRL == null;
    return tip({
      composition: [
        Fmt.NET_WORTH_SCOPE,
        t('head.tip.notEveryday'),
        ..._illiquidLines(o.accounts?.illiquid),
      ],
      notes: [
        t(o.current ? 'head.tip.snapshotCurrent' : 'head.tip.snapshotClosed'),
        o.asOf ? t('head.tip.asOf', { date: Fmt.fmtDateFull(o.asOf) }) : null,
        missing ? t('head.tip.excludedMissing') : null,
        usdWithoutRate ? t('head.tip.exteriorUnavailable') : null,
        ..._illiquidNotes(o.accounts?.illiquid, o.payrollReference),
        context.t('common:netWorthUsdSince'),
      ],
    });
  }

  /** Uma linha por conta ilíquida, só com a data do último lançamento — sem
   * papel, saldo ou total.
   * @param {any[]|undefined} illiquid @returns {string[]} */
  function _illiquidLines(illiquid) {
    if (!illiquid || !illiquid.length) return [];
    return illiquid.map(a => t(
      a.lastEntry ? 'head.tip.illiquidAccount' : 'head.tip.illiquidAccountNoEntry',
      { name: a.name, date: a.lastEntry ? Fmt.fmtDateFull(a.lastEntry) : '' }));
  }

  /** `AAAA-MM` → "Ago/26", o mesmo mês curto dos eixos. @param {string} month */
  const _monthLabel = month => Fmt.monthLabel(month, 'short');

  /** Defasagem do saldo (FGTS e previdência) e as referências do holerite, só informativas.
   * @param {any[]|undefined} illiquid @param {any} reference @returns {Array<string|null>} */
  function _illiquidNotes(illiquid, reference) {
    const lines = [];
    for (const a of (illiquid || []).filter(x => x.papel === 'fgts' || x.papel === 'previdencia')) {
      if (a.stale === undefined || a.stale === null) continue; // razão ilegível: sem afirmar nada
      lines.push(a.lastStatement
        ? t('head.tip.statementAsOf', { name: a.name, date: Fmt.fmtDateFull(a.lastStatement) })
        : t('head.tip.statementNone', { name: a.name }));
      if (a.stale) lines.push(t('head.tip.statementStale', { name: a.name }));
      if (a.papel === 'fgts' && reference?.fgtsAccumulated) {
        lines.push(t('head.tip.fgtsAccumulated', { month: _monthLabel(reference.fgtsAccumulated.month), amount: Fmt.fmtBRL(reference.fgtsAccumulated.valor) }));
      }
    }
    if (reference?.insuredCapital) {
      lines.push(t('head.tip.insuredCapital', { month: _monthLabel(reference.insuredCapital.month), amount: Fmt.fmtBRL(reference.insuredCapital.valor) }));
    }
    return lines;
  }

  /** Escapa atributo HTML. O chip do indexador carrega competência e fonte no
   * `data-tooltip`; a fonte vem do payload de indicadores (BCB), nunca do
   * usuário, mas ainda assim não é interpolada crua.
   * @param {*} s @returns {string} */
  function _escAttr(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function plural(count, singular, pluralForm) {
    return count === 1 ? singular : (pluralForm || `${singular}s`);
  }

  function transactionCountText(total, shown) {
    const monthlyTotal = Math.max(0, Number(total) || 0);
    const previewCount = Math.max(0, Number(shown) || 0);
    if (monthlyTotal > previewCount) {
      return t('transactions.preview', { shown: previewCount, count: monthlyTotal });
    }
    return t('transactions.count', { count: monthlyTotal });
  }

  /**
   * Estado do "Carregar mais" do extrato: quantas linhas já estão na tela e
   * quantas faltam. `hasMore:false` é o sinal para o painel não desenhar — e
   * nem manter — o controle: um botão que continua "Carregar mais" depois de
   * revelar o mês inteiro mentiria sobre o que falta. Os rótulos saem daqui
   * para o texto do botão e do anúncio (`aria-live`) não divergirem do número
   * que o título mostra.
   * @param {number} total total do mês (linhas do payload)
   * @param {number} shown linhas já reveladas no painel
   */
  function transactionPager(total, shown) {
    const monthlyTotal = Math.max(0, Math.trunc(Number(total) || 0));
    const loaded = Math.min(monthlyTotal, Math.max(0, Math.trunc(Number(shown) || 0)));
    const remaining = monthlyTotal - loaded;
    return {
      total: monthlyTotal,
      shown: loaded,
      remaining,
      hasMore: remaining > 0,
      label: t('transactions.loadMore'),
      doneLabel: t('transactions.loadedAll'),
    };
  }

  /**
   * Separa as contas marcadas como favoritas, na ORDEM NATURAL da lista (o
   * sort_order que o Actual define e o payload preserva) — e não na ordem em
   * que foram marcadas, que seria um segundo conceito de ordem competindo com
   * o primeiro. Favorita ausente no mês navegado simplesmente não aparece.
   *
   * @param {{onBudget?: any[], offBudget?: any[]}|null} accounts
   * @param {string[]|null} favoriteIds
   */
  function splitFavorites(accounts, favoriteIds) {
    const ids = new Set(Array.isArray(favoriteIds) ? favoriteIds : []);
    const all = [...(accounts?.onBudget || []), ...(accounts?.offBudget || [])];
    const favorites = ids.size ? all.filter(account => ids.has(account.id)) : [];
    return { favorites, hasFavorites: favorites.length > 0 };
  }

  // ─── PERFIL FINANCEIRO (Open Finance: cheque especial / cartão) ────────────

  const ORIGIN_LABELS = {
    'manual-override': t('origins.manual'),
    'pluggy-current': t('origins.bank'),
    'pluggy-stale': t('origins.bank'),
    'legacy-fallback': t('origins.legacy'),
  };

  /** @param {string|undefined|null} origin */
  function originLabel(origin) {
    return ORIGIN_LABELS[origin] || t('origins.unknown');
  }

  /** @param {'BRL'|'USD'|null|undefined} currency @param {number} cents */
  function moneyFor(currency, cents) {
    return (currency === 'USD' ? Fmt.fmtUSD : Fmt.fmtBRL)(cents);
  }

  /** @param {number} value */
  function clampMeterPct(value) {
    return Math.min(100, Math.max(0, value));
  }

  /**
   * Recência da última coleta, em pt-BR — "atualizado agora" / "atualizado há
   * N min/h/dias". Nunca lançada além do texto: um timestamp inválido só
   * devolve string vazia, e quem chama decide se omite a linha inteira.
   * @param {string|null|undefined} iso @param {Date} now
   */
  function relativeUpdatedAtLabel(iso, now) {
    const then = typeof iso === 'string' ? Date.parse(iso) : NaN;
    if (!Number.isFinite(then)) return '';
    const diffMs = Math.max(0, now.getTime() - then);
    if (diffMs < 60 * 1000) return t('updated.now');
    const minutes = Math.floor(diffMs / (60 * 1000));
    if (minutes < 60) return t('updated.minutes', { count: minutes });
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return t('updated.hours', { count: hours });
    const days = Math.floor(hours / 24);
    return t(days === 1 ? 'updated.day' : 'updated.days', { count: days });
  }

  function emptyFinancialSummary() {
    return {
      kind: 'none', badge: '', badgeTooltip: '', tier: null, meterPct: null,
      details: { limit: null, used: null, available: null },
      unarranged: null, lines: [], usageLast30d: null, credit: null,
      symbolic: false, stale: false, originLabel: '', sourceUpdatedAt: null, relativeUpdatedAt: '',
    };
  }

  /** @param {any} od */
  function overdraftBadge(od) {
    // Sem o valor: o R$ do excesso já é uma linha própria do painel "Condições
    // da conta", e no selo ele custava ~60px na linha mais estreita do app —
    // largura que sai do nome da conta, o único identificador da linha.
    if (od.unarranged > 0) return t('limits.unarranged');
    if (od.contracted === 0) return t('limits.noneContracted');
    if (od.pct != null) {
      const usage = od.usageLast30d;
      if (usage && typeof usage.daysNegative === 'number' && od.tier !== 'unknown') {
        const today = od.pct > 0 ? Fmt.fmtPercent(od.pct, 0) : null;
        if (today != null) {
          return t('limits.overdraftBadge30', { today, days: usage.daysNegative });
        }
        if (usage.daysNegative > 0) {
          return t('limits.overdraftDaysBadge30', { days: usage.daysNegative });
        }
      }
      return t('limits.percentOverdraft', { value: Fmt.fmtPercent(od.pct) });
    }
    return t('limits.noUsage');
  }

  /** @param {any} card @param {'BRL'|'USD'|null} currency */
  function cardBadge(card, currency) {
    if (card.flexible) return t('limits.flexible');
    if (card.symbolic || card.tier === 'simbolico') return t('limits.symbolic');
    const noLimit = card.totalLimit == null && card.pct == null;
    if (noLimit) return t('limits.limitNotInformed');
    if (card.pct != null) {
      const peak = card.usageLast30d && typeof card.usageLast30d.maxPct === 'number' ? card.usageLast30d.maxPct : null;
      if (peak != null && peak > card.pct) {
        return t('limits.cardBadge30', { today: Fmt.fmtPercent(card.pct, 0), peak: Fmt.fmtPercent(peak, 0) });
      }
      return t('limits.percentCard', { value: Fmt.fmtPercent(card.pct) });
    }
    if (card.availableLimit != null) return t('limits.availableBadge', { value: moneyFor(currency, card.availableLimit) });
    return t('limits.noData');
  }

  /**
   * Tooltip do selo de limite: mostra o usado e o limite do tipo certo (cheque
   * especial ou cartão), que não aparecem no card, e em linguagem comum qual é
   * a base do percentual visível. Não repete a fórmula nem o percentual.
   * Sem os dois números não inventa um tooltip pela metade.
   * @param {'overdraft'|'credit-card'} kind
   * @param {{limit: number|null, used: number|null}} details
   * @param {'BRL'|'USD'} currency
   * @param {{usageLast30d?: any, symbolic?: boolean}|null} [extra]
   */
  function limitBadgeTooltip(kind, details, currency, extra = null) {
    const used = _amountOrNull(details.used);
    const limit = _amountOrNull(details.limit);
    if (used == null || limit == null) return '';
    const overdraft = kind === 'overdraft';
    const base = overdraft
      ? t(extra?.usageLast30d ? 'limits.tip.overdraftBase30' : 'limits.tip.overdraftBase')
      : t('limits.tip.cardBase');
    return tip({
      composition: [
        t('limits.tip.used', { amount: moneyFor(currency, used) }),
        t(overdraft ? 'limits.tip.overdraftLimit' : 'limits.tip.cardLimit', { amount: moneyFor(currency, limit) }),
      ],
      notes: [base, extra?.symbolic ? t('limits.tip.symbolicNote') : null],
    });
  }

  /**
   * Resumo de apresentação (rótulos, valores, classes) do perfil financeiro
   * Open Finance de uma conta — cheque especial (`kind:'overdraft'`) ou limite
   * de cartão (`kind:'credit-card'`). Usa o tier já resolvido pelo backend
   * (`actual/financial-profile.js`); não recalcula precedência nem percentual.
   * Sem DOM — quem transforma em markup é `web/contas.js`.
   * @param {any} account @param {Date} [now]
   */
  function accountFinancialSummary(account, now = new Date()) {
    const profile = account?.financialProfile;
    if (!profile) return emptyFinancialSummary();

    const common = {
      stale: profile.sourceState === 'stale',
      sourceUpdatedAt: profile.sourceUpdatedAt,
      relativeUpdatedAt: relativeUpdatedAtLabel(profile.sourceUpdatedAt, now),
    };

    if (profile.kind === 'bank') {
      const od = profile.overdraft;
      // `overdraft` nulo já significa "esta conta não tem cheque especial" —
      // quem decide isso é `actual/financial-profile.js`, olhando as FONTES de
      // limite. A página não repete o julgamento com os valores derivados.
      if (!od) return emptyFinancialSummary();
      const details = { limit: od.contracted, used: od.used, available: od.available };
      const tier = od.tier ?? CreditTiers.overdraftTierFromHistory({
        contracted: od.contracted, used: od.used, unarranged: od.unarranged,
        daysNegative: od.usageLast30d?.daysNegative ?? (od.used == null ? null : Number(od.used > 0)),
        maxPct: od.usageLast30d?.maxPct ?? od.pct,
      }).tier;
      return {
        ...common,
        kind: 'overdraft',
        badge: overdraftBadge({ ...od, tier }),
        badgeTooltip: limitBadgeTooltip('overdraft', details,
          profile.currency || Fmt.accountCurrency(account.name || ''), { usageLast30d: !!od.usageLast30d }),
        tier,
        meterPct: od.pct != null ? clampMeterPct(od.pct * 100) : null,
        details,
        unarranged: od.unarranged,
        lines: [],
        usageLast30d: od.usageLast30d || null,
        credit: account?.creditMonth || null,
        symbolic: false,
        originLabel: originLabel(od.origin),
      };
    }

    if (profile.kind === 'credit-card') {
      const card = profile.creditCard || {};
      const derived = CreditTiers.cardTier({
        used: card.usedLimit, total: card.totalLimit, available: card.availableLimit,
        flexible: card.flexible === true, peakPct: card.usageLast30d?.maxPct ?? null,
      });
      const tier = card.tier !== undefined ? card.tier : derived.tier;
      const symbolic = card.symbolic === true || derived.symbolic || card.totalLimit != null && card.totalLimit <= CreditTiers.SYMBOLIC_LIMIT_CENTS;
      const readyCard = { ...card, tier, symbolic };
      const details = { limit: card.totalLimit ?? null, used: card.usedLimit ?? null, available: card.availableLimit ?? null };
      return {
        ...common,
        kind: 'credit-card',
        badge: cardBadge(readyCard, profile.currency),
        badgeTooltip: limitBadgeTooltip('credit-card', details,
          profile.currency || Fmt.accountCurrency(account.name || ''), { symbolic }),
        tier,
        meterPct: (!card.flexible && !symbolic && card.pct != null) ? clampMeterPct(card.pct * 100) : null,
        details,
        unarranged: null,
        lines: card.lines || [],
        usageLast30d: card.usageLast30d || null,
        credit: account?.creditMonth || null,
        symbolic,
        originLabel: originLabel(card.origin),
      };
    }

    return emptyFinancialSummary();
  }

  /**
   * Os três números do cartão (fatura atual, limite usado, limite disponível)
   * e o aviso de conciliação, com rótulo e tooltip fixos. `rowValue` é o que a
   * linha da conta mostra no lugar do saldo com corte de hoje: a fatura atual,
   * negativa como dívida; `null` sem fatura. `null` quando a conta não é
   * cartão (`cardNumbers` ausente). Os números chegam prontos do servidor
   * (`actual/card-numbers.js`); aqui só rótulo, formato e texto.
   * @param {any} account
   */
  function cardNumbersView(account) {
    const n = account?.cardNumbers;
    if (!n) return null;
    // Mesma moeda que a linha e os números visíveis usam em `contas.js`
    // (`isUSD` ⇒ `Fmt.accountCurrency`): o detalhe não pode trocar R$ por US$.
    const currency = Fmt.accountCurrency(account.name);
    const money = cents => moneyFor(currency, cents);
    const bill = n.currentBill;
    const estimated = bill?.source === 'estimated';
    const billLabel = bill ? t(estimated ? 'card.billEstimated' : 'card.billDue',
      { date: bill.due ? Fmt.fmtDayMonth(bill.due) : '--' }) : null;
    const billView = bill ? {
      label: billLabel, amount: bill.amount,
      tooltip: tip({
        composition: [bill.closing ? t('card.tip.billClosing', { date: Fmt.fmtDateFull(bill.closing) }) : null],
        result: [t('card.tip.billResult', { amount: money(bill.amount) })],
        notes: [t('card.tip.billBank'), t('card.tip.billNoFuture'),
          estimated ? t('card.tip.billEstimated') : null],
      }),
    } : null;
    const usedView = n.used ? {
      label: t('card.used'), amount: n.used.amount,
      tooltip: tip({
        composition: [t('card.tip.usedIncludes')],
        result: [t('card.tip.usedResult', { amount: money(n.used.amount) })],
        notes: [t('card.tip.usedSource')],
      }),
    } : null;
    const av = n.available;
    const availableView = av ? {
      label: t('card.available'), amount: av.amount,
      note: av.stale ? t('card.collected', { time: Fmt.fmtCollected(av.collectedAt, true) }) : '',
      tooltip: tip({
        composition: [t('card.tip.availableFormula')],
        result: [t('card.tip.availableResult', { amount: money(av.amount) })],
        notes: [av.stale ? t('card.tip.availableStale', { time: Fmt.fmtCollected(av.collectedAt, true) }) : null],
      }),
    } : null;
    const rec = n.reconciliation;
    return {
      rowValue: billView ? { amount: -billView.amount, label: billView.label, tooltip: billView.tooltip } : null,
      bill: billView, used: usedView, available: availableView,
      empty: !billView && !usedView && !availableView,
      warning: rec ? t('card.reconcile', {
        ledger: money(rec.ledger), bank: money(rec.bank), time: Fmt.fmtCollected(rec.collectedAt, false),
      }) : null,
    };
  }

  /**
   * Resumo de apresentação da fatura fechada mais recente de um cartão.
   * `null` sem fatura — a página não desenha um card vazio para conta que não
   * tem nenhuma fatura coletada.
   * @param {any} account
   */
  function billSummary(account) {
    const bills = account?.bills;
    if (!bills?.latest) return null;
    const b = bills.latest;
    return {
      kind: 'bill', total: b.totalAmount, paid: b.paidAmount, remaining: b.remainingAmount,
      dueDate: b.dueDate, minimumPaymentAmount: b.minimumPaymentAmount, reconciled: bills.reconciled,
    };
  }

  /**
   * Fatura ABERTA do ciclo corrente: compras desde o último fechamento mais o
   * saldo da fatura fechada mais recente — "a pagar" antes do vencimento,
   * rotativo depois dele —, com o intervalo e o vencimento. `null` sem
   * estimativa — a página não desenha um card vazio.
   * @param {any} account
   */
  function openBillSummary(account) {
    const est = account?.bills?.openEstimate;
    if (!est || typeof est.total !== 'number') return null;
    return {
      total: est.total, cycle: est.cycle, toPay: est.toPay, revolving: est.revolving,
      from: est.from, to: est.to, due: est.due,
      toPayEstimated: !!est.toPayEstimated, toPayDue: est.toPayDue || null,
      toPayClosing: est.toPayClosing || null, toPayDueDate: est.toPayDueDate || null,
    };
  }

  /**
   * Selo da dívida sem Pluggy cujo razão passou de um ciclo sem lançamento
   * (`actual/dividas-desatualizadas.js` decide o estado; aqui só o texto).
   * O tooltip separa o dado (data e dias), o saldo exibido com a consequência
   * e a orientação de atualização. `null` quando a conta não é dívida manual
   * ou está em dia.
   * @param {any} account
   * @returns {{badge: string, detail: string}|null}
   */
  function debtFreshnessBadge(account) {
    const f = account?.debtFreshness;
    if (!f || !f.stale) return null;
    const balance = _amountOrNull(account?.balance);
    const date = f.lastEntryDate ? Fmt.fmtDateFull(f.lastEntryDate) : null;
    return {
      badge: t('stale'),
      detail: tip({
        composition: [
          date ? t('debt.tip.when', { date }) : t('debt.tip.noEntries'),
          date && Number.isFinite(f.daysSince) ? t('debt.tip.days', { count: f.daysSince }) : null,
        ],
        result: [
          balance == null ? t('debt.tip.balanceUnavailable')
            : date ? t('debt.tip.balance', { amount: Fmt.fmtSigned(balance), date })
              : t('debt.tip.balanceNoDate', { amount: Fmt.fmtSigned(balance) }),
        ],
        notes: [date ? t('debt.tip.updateSince', { date }) : t('debt.tip.update')],
      }),
    };
  }

  /**
   * Ícone discreto na linha do cartão cujo razão tem abertura de fatura ou cópia
   * de pagamento importadas (`actual/import-reconciliation.js` decide e dá o nome,
   * `label`; aqui só a frase). O tooltip lista o artefato e as linhas afetadas,
   * mostra o efeito líquido no saldo e ensina a corrigir; `summary` é o texto
   * curto da faixa de atenção, que não comporta blocos. `null` quando não há nada.
   * @param {any} account
   * @returns {{detail: string, label: string, summary: string}|null}
   */
  function importArtifactFlag(account) {
    const list = account?.importArtifacts;
    if (!Array.isArray(list) || !list.length) return null;
    const money = Fmt.accountCurrency(account.name) === 'USD' ? Fmt.fmtUSD : Fmt.fmtBRL;
    // A descrição é o que separa as linhas de mesmo valor e dia no Actual.
    const items = list.map(a =>
      t('import.entry', { kind: importKind(a), date: Fmt.fmtDayMonth(a.date),
        value: _amountOrNull(a.amount) == null ? t('import.tip.noValue')
          : Fmt.fmtSigned(a.amount, { fmt: money }),
        description: a.description ? ` "${a.description}"` : '' }));
    const amounts = list.map(a => _amountOrNull(a.amount));
    const known = amounts.every(amount => amount != null);
    const net = known ? /** @type {number[]} */ (amounts).reduce((sum, amount) => sum + amount, 0) : null;
    const summary = t('import.summary', { count: list.length });
    return {
      summary,
      detail: tip({
        composition: [
          t('import.tip.lines', { count: list.length }),
          ...items,
        ],
        result: [
          net == null ? t('import.tip.effectUnavailable')
            : t('import.tip.effect', { amount: Fmt.fmtSigned(net, { fmt: money }) }),
        ],
        notes: [
          t('import.tip.fix'),
          list.some(a => a.reimportDeleted) ? t('import.tip.reimport') : null,
        ],
      }),
      label: t('import.problem', { detail: summary }),
    };
  }

  const ATTENTION_KIND_TEXT = { revolving: t('attention.revolving'), import: t('attention.import') };

  /**
   * Faixa do topo de Contas: todo cartão em rotativo ou com linhas a apagar no
   * razão, em qualquer vista — a linha do cartão fica fora de Favoritas se ele
   * não for favorito, e dentro de grupo recolhido em Todas, e é para Contas que o
   * Dashboard e o push levam. O rotativo usa a frase do servidor (a mesma do
   * Dashboard); as linhas a apagar, o detalhe do ícone da linha. Vermelho quando
   * há rotativo (crítico, como no Dashboard); accent quando só há revisão.
   * `null` quando não há nada.
   * @param {any} accounts  `{onBudget, offBudget}` do payload
   * @param {Record<string, {amount: number, dueDate?: string, text?: string}>|null|undefined} revolving
   * @returns {{title: string, summary: string, tone: 'bad'|'action',
   *   cards: {id: string, name: string, revolving: boolean, reasons: {kind: string, text: string}[]}[]}|null}
   */
  function cardAttentionBanner(accounts, revolving) {
    const all = [...(accounts?.onBudget || []), ...(accounts?.offBudget || [])];
    const cards = [];
    for (const account of all) {
      const reasons = [];
      const r = revolving?.[account.id];
      if (r && r.amount > 0) reasons.push({ kind: 'revolving', text: context.locale === 'pt-BR' && !r.dueDate ? r.text
        : t('attention.revolvingDetail', { value: moneyFor(Fmt.accountCurrency(account.name), r.amount), date: Fmt.fmtDayMonth(r.dueDate) }) });
      const flag = importArtifactFlag(account);
      if (flag) reasons.push({ kind: 'import', text: flag.summary });
      if (!reasons.length) continue;
      cards.push({ id: account.id, name: account.name, revolving: reasons[0].kind === 'revolving', reasons });
    }
    if (!cards.length) return null;
    const title = cards.length === 1
      ? t('attention.named', { name: cards[0].name })
      : t('attention.count', { count: cards.length });
    const kinds = new Set(cards.flatMap(c => c.reasons.map(reason => reason.kind)));
    const summary = Object.keys(ATTENTION_KIND_TEXT)
      .filter(kind => kinds.has(kind)).map(kind => ATTENTION_KIND_TEXT[kind]).join(' · ');
    return { title, summary, tone: kinds.has('revolving') ? 'bad' : 'action', cards };
  }

  // ─── SEÇÃO DÍVIDAS ─────────────────────────────────────────────────────────

  const AMORTIZATION_LABELS = { SAC: 'SAC', PRICE: 'Price', 'percentual-fixo': t('debt.fixedPercent') };
  const DISCOUNT_LABELS = { folha: t('debt.payroll'), conta: t('debt.accountDebit') };

  /** Dívida é saldo negativo no razão; o cartão lê "quanto se deve", positivo. Saldo
   * credor (raro) sai com sinal, nunca como dívida. @param {number} balance */
  function debtAmountLabel(balance) {
    return balance <= 0 ? Fmt.fmtBRL(-balance) : Fmt.fmtSigned(-balance);
  }

  /** @param {any} c contrato público */
  function contractMetrics(c) {
    const metrics = [];
    if (c.juros) {
      const period = t(c.juros.periodo === 'mensal' ? 'period.monthly' : 'period.annual');
      const rate = `${Fmt.fmtPercent(c.juros.taxa, 2)} ${period}`;
      metrics.push({
        label: t('debt.interest'),
        value: c.indexador ? `${rate} + ${c.indexador}` : rate,
        tooltip: t('debt.interestTip', {
          rate: Fmt.fmtPercent(c.juros.taxa, 2), period,
          indexer: c.indexador ? ` + ${c.indexador}` : '',
        }),
      });
    }
    if (c.prestacao != null) metrics.push({ label: t('debt.installment'), value: Fmt.fmtBRL(c.prestacao), tooltip: t('debt.installmentTip') });
    if (c.prazoRemanescente != null) {
      metrics.push({ label: t('debt.remainingTerm'), value: t('debt.months', { count: c.prazoRemanescente }), tooltip: t('debt.remainingTermTip') });
    }
    if (c.amortizacao) metrics.push({ label: t('debt.amortization'), value: AMORTIZATION_LABELS[c.amortizacao] || c.amortizacao, tooltip: t('debt.amortizationTip') });
    metrics.push({ label: t('debt.payment'), value: DISCOUNT_LABELS[c.desconto] || c.desconto, tooltip: t('debt.paymentTip') });
    return metrics;
  }

  /** @param {any} bank */
  function bankMetrics(bank) {
    const metrics = [];
    if (bank.cet != null) metrics.push({ label: t('debt.cet'), value: `${Fmt.fmtPercent(bank.cet, 2)} ${t('period.annual')}`, tooltip: t('debt.cetTip') });
    if (bank.installmentsPaid != null || bank.termMonths != null) {
      metrics.push({ label: t('debt.installments'), value: `${bank.installmentsPaid ?? '—'}/${bank.termMonths ?? '—'}`, tooltip: t('debt.installmentsTip') });
    }
    if (bank.outstandingBalance != null) {
      metrics.push({ label: t('debt.payoff'), value: Fmt.fmtBRL(bank.outstandingBalance), tooltip: t('debt.payoffTip') });
    }
    return metrics;
  }

  /** @param {any} card */
  function debtFlags(card) {
    const flags = [];
    const fresh = debtFreshnessBadge({ debtFreshness: card.freshness, balance: card.balance });
    if (fresh) flags.push({ kind: 'warn', text: fresh.badge, tooltip: fresh.detail });
    const overdue = card.bank?.installmentsOverdue;
    if (overdue > 0) {
      flags.push({ kind: 'warn', text: t('debt.overdue', { count: overdue }), tooltip: '' });
    }
    return flags;
  }

  /** Taxa em % legível: 2 → "2,00%", 1,6676 → "1,6676%". @param {number} ratio */
  function conditionRate(ratio) {
    const wide = Math.abs(ratio * 10000 - Math.round(ratio * 10000)) > 1e-9;
    return Fmt.fmtPercent(ratio, wide ? 4 : 2);
  }

  /** @param {{chave: string, percentualCdi: number|null}} index */
  function conditionIndexName(index) {
    return index.chave === 'cdi' && index.percentualCdi !== 100 && index.percentualCdi != null
      ? t('debt.conditions.indexCdi', { percent: index.percentualCdi })
      : t('debt.conditions.indexNames.' + index.chave);
  }

  /** Resumo das condições: "Sem correção", "2,00% a.m.", "INPC" ou "INPC + 2,00% a.m.". @param {any} terms */
  function conditionSummary(terms) {
    const rate = terms.taxa ? conditionRate(terms.taxa.valor) : '';
    const period = terms.taxa ? t(terms.taxa.periodo === 'mensal' ? 'period.monthly' : 'period.annual') : '';
    if (terms.tipo === 'prefixado') return t('debt.conditions.summaryFixed', { rate, period });
    if (terms.tipo === 'indice') return t('debt.conditions.summaryIndex', { index: conditionIndexName(terms.indice) });
    if (terms.tipo === 'indice-taxa') {
      return t('debt.conditions.summaryIndexRate', { index: conditionIndexName(terms.indice), rate, period });
    }
    return t('debt.conditions.summaryNone');
  }

  /** Condições cadastradas, custo anual estimado e próxima correção (estimativa).
   * `money` é o trecho que o modo privacidade mascara. @param {any} card */
  function conditionMetrics(card) {
    const cond = card.conditions;
    if (!cond) return [];
    const metrics = [{
      label: t('debt.conditions.label'), value: conditionSummary(cond.terms),
      tooltip: t('debt.conditions.summaryTip', { since: Fmt.fmtDayMonth(cond.activatedOn), day: cond.terms.diaBase }),
    }];
    if (cond.annualCost != null) {
      metrics.push({ label: t('debt.conditions.annualCost'), value: `${Fmt.fmtPercent(cond.annualCost, 2)} ${t('period.annual')}`,
        tooltip: t('debt.conditions.annualCostTip') });
    }
    const date = Fmt.fmtDayMonth(cond.next.date);
    metrics.push(cond.next.estimate == null
      ? { label: t('debt.conditions.next'), value: t('debt.conditions.nextDateOnly', { date }), tooltip: t('debt.conditions.nextTipNoIndex') }
      : { label: t('debt.conditions.next'), value: t('debt.conditions.nextPrefix', { date }),
        money: Fmt.fmtBRL(cond.next.estimate), tooltip: t('debt.conditions.nextTip') });
    return metrics;
  }

  /**
   * Cartão de uma conta de dívida (`actual/dividas-cartoes.js` escolhe a fonte e
   * deriva os números; aqui só o texto). Sem DOM.
   * @param {any} card
   */
  function debtCardView(card, indicators) {
    const c = card.contract;
    const metrics = [{ label: t('debt.balance'), value: debtAmountLabel(card.balance), tooltip: t('debt.balanceTip') }];
    if (c) metrics.push(...contractMetrics(c));
    if (card.effectiveAnnualCost != null) {
      metrics.push({ label: t('debt.annualCost'), value: `${Fmt.fmtPercent(card.effectiveAnnualCost, 2)} ${t('period.annual')}`, tooltip: t('debt.annualCostTip') });
    }
    metrics.push(...conditionMetrics(card));
    if (card.bank) metrics.push(...bankMetrics(card.source === 'extrato' ? { ...card.bank, outstandingBalance: null } : card.bank));
    const r = card.reconciliation;
    const installmentsFull = (card.installments || []).map(p => ({
      monthLabel: Fmt.monthLabel(p.dueDate.slice(0, 7), 'short'),
      dueDate: p.dueDate,
      paidDate: p.paidDate,
      charges: p.charges == null ? '—' : Fmt.fmtBRL(p.charges),
      amount: Fmt.fmtBRL(p.amount),
      amortization: p.amortization == null ? '—' : Fmt.fmtSigned(p.amortization),
      previousContract: p.previousContract ?? null,
      breakdown: installmentBreakdownView(p),
    }));
    // O selo e a composição são da última prestação do contrato ATUAL: a de um contrato
    // encerrado na renovação não diz o que acontece com a dívida de hoje.
    const latestFull = installmentsFull.find(p => !p.previousContract) ?? null;
    const latest = latestFull?.breakdown ?? null;
    const effectBadge = latest?.effect
      ? {
        kind: latest.effect.direction === 'up' ? 'warn' : 'ok',
        text: t('debt.effectBadge', {
          arrow: latest.effect.direction === 'up' ? '↑' : '↓',
          value: latest.effect.value,
          month: latestFull?.monthLabel ?? '',
        }),
      }
      : null;
    return {
      title: card.name,
      conditionsEditable: card.conditionsEditable === true,
      conditionsHint: card.conditionsEditable === true && !card.conditions ? t('debt.conditions.hint') : null,
      subtitle: [card.institution && institutionName(card.institution), c?.numero ? t('debt.contract', { number: c.numero }) : null].filter(Boolean).join(' · '),
      sourceLabel: card.source === 'extrato'
        ? t('debt.statement', { date: Fmt.fmtDayMonth(c.extratoEm) })
        : card.source === 'pluggy' ? 'Open Finance' : t('debt.noStatement'),
      flags: debtFlags(card),
      metrics,
      reconciliationNote: r && r.difference !== 0
        ? t('debt.reconciliation', { value: Fmt.fmtSigned(r.difference, { plus: true }), date: Fmt.fmtDayMonth(r.date) })
        : null,
      installments: installmentsFull.map(p => ({
        monthLabel: p.monthLabel, charges: p.charges, amount: p.amount, amortization: p.amortization,
      })),
      latestInstallment: latest,
      installmentDetails: installmentsFull.map(p => p.breakdown),
      annualCalculation: annualCalculationView(card.annualCostDetails),
      costMethodNote: t('debt.costMethod'),
      contractRateNote: c?.juros ? t('debt.contractRateNote', {
        rate: Fmt.fmtPercent(c.juros.taxa, 2),
        period: t(c.juros.periodo === 'mensal' ? 'period.monthly' : 'period.annual'),
      }) : null,
      effectBadge,
      indicator: debtIndicatorContext(card, indicators),
      installmentsNote: previousInstallmentsNote(installmentsFull),
      annualCostNote: c && card.effectiveAnnualCost == null && installmentsFull[0]?.breakdown
        ? t('debt.insufficientHistory') : null,
    };
  }

  /** Grafia de exibição: a lista do BCB vem sem acento e é também identidade gravada, então
   * só a tela corrige. @param {string} name */
  function institutionName(name) {
    return String(name).replace(/\bCaixa Economica\b/gi, 'Caixa Econômica');
  }

  /** @param {Array<number|null>} values centavos; `null` = valor desconhecido */
  function _knownTotal(values) {
    const known = values.filter(v => typeof v === 'number');
    return known.length ? Fmt.fmtSigned(known.reduce((sum, v) => sum + /** @type {number} */ (v), 0)) : null;
  }

  /** Resumo do título de uma seção recolhível. Sem nenhum valor conhecido não há total; o que
   * fica fora é declarado em `partial`.
   * @param {Array<number|null>} values um por conta @param {string} missingKey */
  function _sectionSummary(values, missingKey) {
    const missing = values.filter(v => typeof v !== 'number').length;
    return {
      count: t('sections.accounts', { count: values.length }),
      total: _knownTotal(values),
      partial: missing ? t(missingKey, { count: missing }) : null,
    };
  }

  /** @param {string} name @param {unknown} value @returns {number|null} */
  function _brlCents(name, value) {
    return typeof value === 'number' && Fmt.accountCurrency(name) !== 'USD' ? value : null;
  }

  /** @param {any[]} contas contas `papel: fgts` */
  function fgtsSectionSummary(contas) {
    return _sectionSummary(contas.map(a => _brlCents(a.name, a.balance)), 'sections.noBalance');
  }

  /** Total devido: saldo credor não abate. Contrato sem conta não tem saldo no razão.
   * @param {any[]} cards @param {any[]} unlinked */
  function debtSectionSummary(cards, unlinked) {
    const values = cards.map(c => {
      const cents = _brlCents(c.name, c.balance);
      return cents === null ? null : Math.max(0, -cents);
    });
    return _sectionSummary([...values, ...unlinked.map(() => null)], 'sections.noBalance');
  }

  /** Soma das posições coletadas. Coleta parcial entra no total e marca o total como parcial.
   * @param {any[]} views */
  function investmentSectionSummary(views) {
    const values = views.map(v => (typeof v.subtotalCents === 'number' ? v.subtotalCents : null));
    const incomplete = views.filter((v, i) => values[i] === null || v.collectionComplete !== true).length;
    return {
      ..._sectionSummary(values, 'sections.noPositions'),
      partial: incomplete ? t('sections.noPositions', { count: incomplete }) : null,
    };
  }

  /** Data do extrato no formato do idioma (a mesma do rótulo da fonte do cartão).
   * @param {string} iso */
  function statementDate(iso) {
    return Fmt.fmtDayMonth(iso);
  }

  /**
   * Pré-visualização do extrato lido (resposta de `previsualizar`, campo `plan`): texto
   * pronto para o diálogo. O que sai daqui é o resumo do dry-run, nada é recalculado.
   * @param {{contract: {institution: string, number: string}, installments: {total: number, paid: number},
   *   action: string, date: string|null, target: number|null, ledger: number|null, amount: number,
   *   notes: string|null, discarded?: string[]}} plan
   */
  function statementPreviewView(plan) {
    const u = (/** @type {string} */ key, params = {}) => t('debt.upload.' + key, params);
    /** @type {Array<{label: string, value: string}>} */
    const rows = [];
    let message = null;
    if (plan.action === 'no-target' || plan.target === null || plan.date === null) {
      message = u('noTarget');
    } else {
      rows.push({ label: u('target', { date: statementDate(plan.date) }), value: Fmt.fmtSigned(plan.target) });
      rows.push({ label: u('ledger'), value: Fmt.fmtSigned(plan.ledger ?? 0) });
      rows.push({
        label: u('entry'),
        value: plan.action === 'none' ? u('noEntry')
          : u('entryValue', { amount: Fmt.fmtSigned(plan.amount), date: statementDate(plan.date) }),
      });
    }
    const dates = (plan.discarded ?? []).map(statementDate);
    return {
      warning: dates.length
        ? u('discardedProjection', { count: dates.length, dates: dates.join(', ') }) : null,
      contract: `${plan.contract.institution} · ${plan.contract.number}`,
      installments: u('installments', plan.installments),
      rows,
      notes: plan.action === 'post' ? plan.notes : null,
      message,
    };
  }

  /** @param {string} month AAAA-MM */
  const payslipMonth = month => Fmt.monthLabel(month, 'long');

  /** Aviso de saldo do empréstimo: o holerite diz uma coisa, a conta no Actual outra.
   * O holerite agora vive na página própria; Contas mantém o aviso e o link.
   * @param {{month: string, informed: number, actual: number, difference: number, date: string}|null} w */
  function payslipBalanceNote(w) {
    if (!w) return null;
    return t('debt.payslipBalance', { month: payslipMonth(w.month), informed: Fmt.fmtBRL(w.informed),
      actual: Fmt.fmtBRL(w.actual), date: statementDate(w.date), difference: Fmt.fmtSigned(w.difference, { plus: true }) });
  }

  /**
   * Erro de `previsualizar`/`aplicar`: a mensagem do servidor, as linhas do validador e o
   * JSON lido, para o usuário conferir contra o PDF. Nada foi gravado.
   * @param {{error?: string, errors?: string[], statement?: unknown}} data
   */
  function statementErrorView(data) {
    return {
      title: t('debt.upload.errorsTitle'),
      message: data.error || '',
      lines: Array.isArray(data.errors) ? data.errors : [],
      json: data.statement === undefined ? null : JSON.stringify(data.statement, null, 2),
    };
  }

  /** Cartão da conta FGTS: saldo, último ajuste pelo extrato e a defasagem. @param {any} a conta ilíquida do payload */
  function fgtsCardView(a) {
    return {
      title: a.name,
      balance: Fmt.fmtBRL(a.balance ?? 0),
      statement: a.lastStatement ? t('fgts.lastStatement', { date: Fmt.fmtDayMonth(a.lastStatement) }) : t('fgts.noStatement'),
      lastEntry: a.lastEntry ? t('fgts.lastEntry', { date: Fmt.fmtDayMonth(a.lastEntry) }) : t('fgts.noEntry'),
      stale: a.stale === true ? t('fgts.stale') : null,
      action: t('fgts.upload.action'),
    };
  }

  /** Prévia do extrato do FGTS (resposta de `previsualizar`/`recalcular`): só formata o plano.
   * `transferConfirmed` null = ainda não escolhido; a caixa nasce marcada. @param {any} plan */
  function fgtsPreviewView(plan) {
    const u = (/** @type {string} */ key, params = {}) => t('fgts.upload.' + key, params);
    const date = (/** @type {string} */ iso) => statementDate(iso);
    const balances = [
      { label: u('statementBalance'), value: Fmt.fmtBRL(plan.statementBalance) },
      { label: u('accountBalance'), value: Fmt.fmtBRL(plan.accountBalance) },
      { label: u('projectedBalance'), value: Fmt.fmtBRL(plan.projectedBalance) },
      { label: u('pendingBalance'), value: Fmt.fmtBRL(plan.pendingBalance) },
      { label: u('expectedBalance'), value: Fmt.fmtBRL(plan.expectedBalance) },
      { label: u('difference'), value: Fmt.fmtSigned(plan.difference, { plus: true }) },
    ];
    if (plan.appBalance != null) {
      balances.push({ label: u('appBalance'), value: Fmt.fmtBRL(plan.appBalance) });
      balances.push({ label: u('appAdjustment', { amount: Fmt.fmtSigned(plan.appDifference ?? 0, { plus: true }) }),
        value: Fmt.fmtSigned(plan.appDifference ?? 0, { plus: true }) });
    }
    return {
      emission: plan.emission ? u('emission', { date: date(plan.emission) }) : '',
      balances,
      opening: plan.opening ? {
        date: plan.opening.date,
        rows: [
          { label: u('openingTarget'), value: Fmt.fmtBRL(plan.opening.target) },
          { label: u('openingLedger'), value: Fmt.fmtBRL(plan.opening.ledger) },
          { label: u('openingAmount'), value: Fmt.fmtSigned(plan.opening.amount) },
        ],
      } : null,
      pending: (plan.pending || []).map((/** @type {any} */ p) => u('pendingItem', {
        competence: _monthLabel(p.competence), amount: Fmt.fmtBRL(p.amount), date: p.date ? date(p.date) : '—',
      })),
      entries: (plan.entries || []).map((/** @type {any} */ e) => u('entry', {
        kind: u('kind.' + e.kind), date: date(e.date), amount: Fmt.fmtSigned(e.amount),
      })),
      transfers: (plan.transfers || []).map((/** @type {any} */ x) => ({
        key: x.key, checked: x.transferConfirmed === true,
        label: u('transfer', { date: date(x.date), account: x.accountName }),
      })),
      appBalanceText: plan.appBalance == null ? '' : _editableMoney(plan.appBalance),
      appAdjustment: plan.appAdjustment ? u('appAdjustment', { amount: Fmt.fmtSigned(plan.appAdjustment.amount) }) : null,
      unreconciled: plan.unreconciled
        ? u('unreconciled', { amount: Fmt.fmtSigned(plan.unreconciled.difference, { plus: true }) }) : null,
      canApply: plan.canApply === true,
    };
  }

  /** Erro do extrato do FGTS: a mensagem, as linhas do validador e o JSON lido. @param {any} data */
  function fgtsErrorView(data) {
    return {
      title: t('fgts.upload.errorsTitle'),
      message: data.error || '',
      lines: Array.isArray(data.errors) ? data.errors : [],
      json: data.statement === undefined ? null : JSON.stringify(data.statement, null, 2),
    };
  }

  /** Centavos → texto editável em reais; vazio para null. @param {number|null} cents */
  function _editableMoney(cents) {
    if (cents == null) return '';
    const text = (cents / 100).toFixed(2);
    return context.locale === 'pt-BR' ? text.replace('.', ',') : text;
  }

  /** Texto em reais ("1.234,56" ou "1,234.56") → centavos; vazio = null; inválido = ok:false.
   * @param {string} text @returns {{ok: true, cents: number|null}|{ok: false}} */
  function parseMoneyInput(text) {
    const clean = String(text ?? '').replace(/[R$\s]/g, '');
    if (!clean) return { ok: true, cents: null };
    if (!/^\d[\d.,]*$/.test(clean)) return { ok: false };
    // Inteiro válido: só dígitos, ou 1–3 dígitos e grupos de exatamente 3 separados pelo mesmo caractere.
    const grouped = (/** @type {string} */ part) => (/^\d+$/.test(part) || /^\d{1,3}([.,]\d{3})+$/.test(part))
      && new Set(part.match(/[.,]/g) ?? []).size <= 1;
    const last = Math.max(clean.lastIndexOf(','), clean.lastIndexOf('.'));
    let whole = clean;
    let cents = '00';
    if (last >= 0) {
      const tail = clean.slice(last + 1);
      const head = clean.slice(0, last);
      const seps = new Set(clean.match(/[.,]/g));
      const countSeps = (clean.match(/[.,]/g) ?? []).length;
      // Parte decimal: 1–2 dígitos, e o separador não pode ser o mesmo do agrupamento já usado antes dele.
      const decimal = tail.length >= 1 && tail.length <= 2 && (seps.size === 2 || countSeps === 1);
      if (decimal) {
        if (head && !grouped(head)) return { ok: false };
        if (head.includes(clean[last])) return { ok: false };
        whole = head;
        cents = tail.padEnd(2, '0');
      } else if (!grouped(clean)) return { ok: false };
    }
    whole = whole.replace(/[.,]/g, '');
    return { ok: true, cents: Number(whole) * 100 + Number(cents) };
  }

  /**
   * "Inclui N prestações do contrato anterior nº X" — a lista cobre o mesmo período do
   * custo anual, que soma o contrato encerrado na renovação.
   * @param {Array<{previousContract: string|null}>} installments
   */
  function previousInstallmentsNote(installments) {
    const previous = installments.filter(p => p.previousContract);
    if (!previous.length) return null;
    const numbers = [...new Set(previous.map(p => p.previousContract))];
    return t(numbers.length === 1 ? 'debt.previousSingle' : 'debt.previousMultiple',
      { count: previous.length, numbers: numbers.join(t('debt.numberJoin')) });
  }

  /** @param {any} annual */
  function annualCalculationView(annual) {
    if (!annual) return null;
    return {
      sample: t('debt.annualSample', { count: annual.count,
        from: Fmt.fmtDateRange(annual.firstDate, annual.lastDate) }),
      average: t('debt.annualAverage', { rate: Fmt.fmtPercent(annual.monthlyRate, 6) }),
      formula: t('debt.annualFormula', { rate: Fmt.fmtPercent(annual.monthlyRate, 6).replace('%', ''),
        annual: Fmt.fmtPercent(annual.annualRate, 2) }),
    };
  }

  /** @param {any} b @param {string} component @param {string} label */
  function installmentRateNote(b, component, label) {
    const missing = [];
    if (!(typeof b.balanceBefore === 'number' && b.balanceBefore > 0)) missing.push(t('debt.missingBase'));
    if (b[component] == null) missing.push(label);
    if (missing.length) return t('debt.missingRateInputs', { inputs: missing.join(t('debt.numberJoin')) });
    return t('debt.rateFormula', { amount: Fmt.fmtBRL(b[component]), base: Fmt.fmtBRL(b.balanceBefore) });
  }

  /** @param {any} p prestação pública */
  function installmentBreakdownView(p) {
    const b = p?.breakdown;
    if (!b) return null;
    const moneyRows = [
      [t('debt.interest'), b.interest], [t('debt.correction'), b.correction], ['IOF', b.iof],
      [t('debt.insurance'), b.insurance], [t('debt.fees'), b.fees], [t('debt.lateFees'), b.lateFees],
    ].filter(([, value]) => value != null).map(([label, value]) => ({
      label, value: Fmt.fmtBRL(/** @type {number} */ (value)),
    }));
    const effect = b.amortization == null ? null : {
      direction: b.amortization < 0 ? 'up' : 'down',
      label: b.amortization < 0 ? t('debt.balanceUp') : t('debt.balanceDown'),
      value: Fmt.fmtBRL(Math.abs(b.amortization)),
    };
    const rate = value => value == null ? '—' : Fmt.fmtPercent(value, 2);
    return {
      title: t('debt.latestPaid', { month: Fmt.monthLabel(p.dueDate.slice(0, 7), 'short') }),
      parcelTitle: t('debt.paidInstallment', { month: Fmt.monthLabel(p.dueDate.slice(0, 7), 'short') }),
      rateNotes: {
        correction: installmentRateNote(b, 'correction', t('debt.missingCorrection')),
        interest: installmentRateNote(b, 'interest', t('debt.missingInterest')),
        cost: installmentRateNote(b, 'charges', t('debt.missingCharges')),
      },
      dueDate: p.dueDate,
      balanceBefore: b.balanceBefore == null ? '—' : Fmt.fmtBRL(b.balanceBefore),
      rows: moneyRows,
      charges: b.charges == null ? '—' : Fmt.fmtBRL(b.charges),
      amount: Fmt.fmtBRL(p.amount),
      rates: {
        correction: rate(b.correctionRate), interest: rate(b.interestRate), cost: rate(b.costRate),
      },
      rateAvailable: {
        correction: b.correctionRate != null, interest: b.interestRate != null, cost: b.costRate != null,
      },
      effect,
    };
  }

  function _series(indicators, key) {
    return indicators?.series?.[key] ?? null;
  }

  /** Unidade do catálogo do servidor (`a.a.`, `a.m.`, `no mês`) no vocabulário
   * do idioma do shell. @param {string} unit */
  function _indicatorUnitLabel(unit) {
    if (unit === 'a.a.') return t('period.annual');
    if (unit === 'a.m.') return t('period.monthly');
    if (unit === 'no mês') return t('indicator.unitMonth');
    return unit || '';
  }

  /** Dias corridos entre a leitura e `now`. @param {string|null} refDate @param {Date} now */
  function _indicatorLag(refDate, now) {
    const then = typeof refDate === 'string' ? Date.parse(refDate.slice(0, 10) + 'T12:00:00') : NaN;
    if (!Number.isFinite(then)) return null;
    return Math.max(0, Math.round((now.getTime() - then) / 86400e3));
  }

  /** Tooltip comum aos indicadores oficiais: nome e referência na composição,
   * valor com a fonte no resultado, defasagem/método nas notas. O valor preservado
   * de uma série indisponível continua visível, com a ressalva escrita.
   * @param {{name: string, value: number, unit?: string, refDate?: string|null,
   *   source?: string, monthly?: boolean, available?: boolean,
   *   contract?: {rate: string, period: string}|null, reserve?: boolean,
   *   now?: Date}} o @returns {string} */
  function _indicatorTip(o) {
    const now = o.now || new Date();
    const unit = _indicatorUnitLabel(o.unit || '');
    const value = Fmt.fmtPercent(o.value / 100, 2) + (unit ? ' ' + unit : '');
    const refDate = o.refDate || null;
    const lag = _indicatorLag(refDate, now);
    return tip({
      composition: [
        t('indicator.name', { name: o.name }),
        refDate ? (o.monthly
          ? t('indicator.period', { month: Fmt.monthLabel(refDate.slice(0, 7), 'short') })
          : t('indicator.reference', { date: Fmt.fmtDateFull(refDate) })) : null,
      ],
      result: [
        t('indicator.value', { value, source: o.source ? t('indicator.source', { source: o.source }) : '' }),
      ],
      notes: [
        lag == null ? null : lag === 0 ? t('indicator.lagToday')
          : lag === 1 ? t('indicator.lagOne') : t('indicator.lagMany', { count: lag }),
        o.available === false ? t('indicator.stale') : null,
        o.contract ? t('indicator.contract', {
          rate: o.contract.rate, period: o.contract.period, name: o.name,
        }) : null,
        o.reserve ? t('indicator.reserve') : null,
      ],
    });
  }

  /** Indicador oficial que contextualiza o contrato; nunca é tratado como a
   * taxa que o banco aplicou na prestação. @param {any} card @param {any} indicators */
  function debtIndicatorContext(card, indicators) {
    const indexador = card?.contract?.indexador;
    const key = indexador === 'TR' ? 'tr' : indexador === 'INPC' ? 'inpc' : null;
    if (!key) return null;
    const serie = _series(indicators, key);
    if (!serie || serie.value == null) return null;
    const juros = card?.contract?.juros;
    return {
      key, name: key === 'tr' ? 'TR' : 'INPC', value: serie.value,
      valueLabel: Fmt.fmtPercent(serie.value / 100, 2), refDate: serie.refDate,
      refLabel: serie.refDate ? Fmt.monthLabel(serie.refDate.slice(0, 7), 'short') : '',
      unit: serie.unit || 'no mês', monthly: true,
      available: serie.available !== false, source: serie.source || '', href: `/mercado#indicador-${key}`,
      contract: juros ? {
        rate: Fmt.fmtPercent(juros.taxa, 2),
        period: juros.periodo === 'mensal' ? t('period.monthly') : t('period.annual'),
      } : null,
    };
  }

  /**
   * Chip do indexador ao vivo no cartão de dívida (linka para /mercado). Só
   * aparece quando o contrato TEM indexador conhecido (`TR`/`INPC`) e o valor
   * está no payload — sem número, o chip mentiria com "—".
   * @param {any} card @param {any} ind @param {Date} [now]
   * @returns {string}
   */
  function debtIndicatorChip(card, ind, now = new Date()) {
    const ctx = debtIndicatorContext(card, ind);
    if (!ctx) return '';
    const text = _indicatorTip({ ...ctx, now });
    return `<a class="chip chip--link mkt-chip" href="${ctx.href}" data-tooltip="${_escAttr(text)}">${ctx.name} ${ctx.valueLabel}</a>`;
  }

  /**
   * Chip do CDI no card da Reserva. O CDI é referência de mercado, não taxa
   * contratada; a nota deixa isso explícito. Sem valor, o chip não aparece.
   * @param {any} indicators @param {Date} [now] @returns {string}
   */
  function cdiIndicatorChip(indicators, now = new Date()) {
    const serie = _series(indicators, 'cdi');
    if (!serie || serie.value == null) return '';
    const name = serie.label || 'CDI';
    const text = _indicatorTip({
      name, value: serie.value, unit: serie.unit || 'a.a.', refDate: serie.refDate,
      source: serie.source || '', monthly: false, available: serie.available !== false,
      reserve: true, now,
    });
    return `<a class="chip chip--link mkt-chip" href="/mercado#indicador-cdi" data-tooltip="${_escAttr(text)}">`
      + `${name} ${Fmt.fmtPercent(serie.value / 100, 2)}</a>`;
  }

  function importKind(artifact) {
    const keys = { 'invoice-carryover': 'import.opening', 'payment-copy': 'import.payment' };
    return keys[artifact.type] ? t(keys[artifact.type]) : (artifact.label || artifact.type);
  }

  const HTTP_CODES = ['dataFailed', 'operationFailed', 'invalidFavoriteBody', 'unknownAccount',
    'syncBusy', 'invalidDebtBody', 'unknownDebt', 'invalidInvestmentBody', 'unknownItem',
    'itemVerificationFailed', 'noActiveInvestment', 'invalidSyncBody', 'accountNotPluggy'];

  function responseError(data, status) {
    if (data?.code && HTTP_CODES.includes(data.code)) return t('http.' + data.code, data.params);
    const validation = data?.errors?.[0];
    if (validation?.code?.startsWith('config.validation.')) return validation.message;
    const detail = validation?.message || data?.error || (status ? `HTTP ${status}` : '');
    return detail ? t('http.technical', { detail }) : t('http.unknown');
  }

  return {
    createForLocale: locale => factory(locale.fmt, locale, TooltipBlocks, CreditTiers),
    responseError,
    netWorthTip,
    institutionName, fgtsSectionSummary, debtSectionSummary, investmentSectionSummary,
    debtCardView,
    conditionRate,
    statementPreviewView,
    statementErrorView,
    fgtsCardView,
    fgtsPreviewView,
    fgtsErrorView,
    parseMoneyInput,
    payslipBalanceNote,
    debtIndicatorChip,
    cdiIndicatorChip,
    debtIndicatorContext,
    installmentBreakdownView,
    debtFreshnessBadge,
    importArtifactFlag,
    cardAttentionBanner,
    transactionCountText,
    transactionPager,
    plural,
    splitFavorites,
    accountFinancialSummary,
    billSummary,
    openBillSummary,
    cardNumbersView,
  };
}));
