// @ts-check
/* holerite-model.js — regras puras de apresentação da página HOLERITE.
 *
 * O diálogo de importação (PDF → prévia → aplicar) veio da seção que vivia em
 * CONTAS: os textos, os grupos de rubrica e os avisos são os mesmos, agora
 * montados neste modelo. O backend/API de importação não mudou. */
(function (factory) {
  const context = typeof module === 'object' && module.exports
    ? require('../lib/i18n.js').createLocaleContext('pt-BR')
    : /** @type {any} */ (globalThis).Locale;
  const api = factory(context.fmt, context);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (globalThis).HoleriteModel = api;
}(function factory(Fmt, context) {
  'use strict';
  const TooltipBlocks = typeof module === 'object' && module.exports
    ? require('../lib/tooltip-blocks.js')
    : /** @type {any} */ (globalThis).TooltipBlocks;
  const t = (key, params = {}) => context.t('holerite:' + key, params);

  /** Data no formato do idioma (a mesma do extrato da dívida). @param {string} iso */
  function statementDate(iso) {
    return Fmt.fmtDayMonth(iso);
  }

  const PAYSLIP_NATURES = ['provento', 'isento', 'imposto', 'contribuicao', 'previdencia', 'saude', 'consignado', 'compensacao', 'outro'];
  const PAYSLIP_TYPES = ['mensal', 'ferias', 'decimoTerceiro', 'adiantamento', 'plr', 'rescisao', 'outro'];

  /** @param {string} month AAAA-MM */
  const payslipMonth = month => Fmt.monthLabel(month, 'long');

  /** Texto da poupança na folha; a contrapartida da patrocinadora só aparece quando existe, para o
   * plano sem contrapartida continuar com o texto de antes.
   * @param {{total: number, previdencia: number, fgts: number, patrocinadora?: number}} savings */
  function savingsText(savings) {
    const values = {
      total: Fmt.fmtBRL(savings.total), pension: Fmt.fmtBRL(savings.previdencia), fgts: Fmt.fmtBRL(savings.fgts),
      employer: Fmt.fmtBRL(savings.patrocinadora ?? 0),
    };
    return (savings.patrocinadora ?? 0) > 0
      ? t('payslip.savingsValueWithEmployer', values)
      : t('payslip.savingsValue', values);
  }

  /** "Outubro 2026" — o mesmo rótulo do seletor de mês. @param {string} month AAAA-MM */
  const competenceLabel = month => Fmt.monthLabel(month);

  /** "Outro" não diz o que é: o nome vem do maior vencimento (sem vencimento, do maior item).
   * `null` sem item. @param {any} section */
  function otherName(section) {
    const items = section?.grossItems?.length ? section.grossItems : section?.rubricas ?? [];
    return [...items].sort(/** @param {any} a @param {any} b */ (a, b) => b.valor - a.valor)[0]?.descricao ?? null;
  }

  /** Rótulo do tipo de folha; a parcela do 13º desempata duas folhas do mesmo tipo e o tipo "Outro"
   * leva o nome tirado da seção do raio-x. @param {string} tipo @param {number|null} [parcela]
   * @param {any} [section] */
  function payslipTypeLabel(tipo, parcela, section) {
    const suffix = tipo === 'decimoTerceiro' && parcela ? t('payslip.installments.' + parcela)
      : tipo === 'outro' ? otherName(section) : null;
    return t('payslip.types.' + tipo) + (suffix ? ' · ' + suffix : '');
  }

  /** Chave de um holerite dentro da competência: tipo + parcela do 13º. @param {any} section */
  const sectionKey = section => section.tipo + (section.parcela ?? '');
  /** @param {any} section */
  const sectionTitle = section => payslipTypeLabel(section.tipo, section.parcela, section);

  /** Rótulo de um holerite citado só por competência, tipo e parcela (histórico e conferência).
   * @param {any} data @param {{month: string, tipo: string, parcela?: number|null}} ref */
  const typeLabelOf = (data, { month, tipo, parcela }) => payslipTypeLabel(tipo, parcela,
    monthSections(data, month).find(/** @param {any} s */ s => s.tipo === tipo && (s.parcela ?? null) === (parcela ?? null)));

  /** Holerites de uma competência no raio-x (todos os tipos). @param {any} data @param {string} month */
  const monthSections = (data, month) => data?.xray?.[month]?.sections ?? [];

  /** Competências navegáveis: só as que têm holerite, da mais recente para a mais antiga.
   * `month` escolhe uma delas; ausente ou desconhecida cai na inicial (a do holerite mais recente).
   * @param {{history?: any[]}|null|undefined} data @param {string|null} [month] */
  function competenceNav(data, month) {
    const months = [...new Set((data?.history ?? []).map(/** @param {any} h */ h => h.month))].sort().reverse();
    if (!months.length) return null;
    const selected = month && months.includes(month) ? month : months[0];
    const index = months.indexOf(selected);
    return {
      months: months.map(value => ({ value, label: Fmt.monthLabel(value) })),
      month: selected, label: Fmt.monthLabel(selected), index,
      canPrev: index < months.length - 1, canNext: index > 0,
      prev: index < months.length - 1 ? months[index + 1] : null,
      next: index > 0 ? months[index - 1] : null,
    };
  }

  /** Competência de abertura a partir do mês lembrado: a do próprio mês, quando ele tem holerite;
   * senão a disponível mais próxima anterior (ou a mais antiga, se todas forem posteriores).
   * `null` sem mês pedido ou sem holerite — a página mantém o comportamento de abrir na mais recente.
   * @param {{history?: any[]}|null|undefined} data @param {string|null|undefined} month */
  function initialMonth(data, month) {
    if (!month) return null;
    const months = [...new Set((data?.history ?? []).map(/** @param {any} h */ h => h.month))].sort().reverse();
    if (!months.length) return null;
    return months.find(/** @param {string} m */ m => m <= month) ?? months[months.length - 1];
  }

  /** Tipos de holerite da competência, na ordem do raio-x; `mensal` é o padrão quando existe,
   * senão o primeiro. A chave carrega a parcela do 13º (a mesma chave da cascata).
   * `null` sem holerite na competência.
   * @param {any} data @param {string} month @param {string|null} [type] */
  function competenceTypes(data, month, type) {
    const sections = monthSections(data, month);
    const types = sections.length
      ? sections.map(/** @param {any} s */ s => ({ key: sectionKey(s), label: sectionTitle(s), tab: s.tipo === 'outro' ? sectionTitle(s) : t('payslip.types.' + s.tipo) }))
      : (data?.history ?? []).filter(/** @param {any} h */ h => h.month === month)
        .map(/** @param {any} h */ h => ({ key: h.type, label: payslipTypeLabel(h.type, h.parcel), tab: t('payslip.types.' + h.type) }));
    if (!types.length) return null;
    const selected = (type && types.some(/** @param {any} x */ x => x.key === type)) ? type
      : (types.find(/** @param {any} x */ x => x.key === 'mensal')?.key ?? types[0].key);
    return {
      types: types.map(/** @param {any} x */ x => ({ ...x, selected: x.key === selected })),
      type: selected, label: types.find(/** @param {any} x */ x => x.key === selected)?.label ?? '',
    };
  }

  /** Holerite resolvido da seleção: o tipo (com a parcela), a seção do raio-x e a linha do histórico
   * (onde está a poupança exata daquele tipo). @param {any} data @param {string} month @param {string|null} type */
  function payslipOf(data, month, type) {
    const types = competenceTypes(data, month, type);
    if (!types) return null;
    if (type && !types.types.some(/** @param {any} x */ x => x.key === type)) return null;
    const section = monthSections(data, month).find(/** @param {any} s */ s => sectionKey(s) === types.type) ?? null;
    const tipo = section?.tipo ?? types.type;
    const parcela = section?.parcela ?? null;
    const row = (data?.history ?? []).find(/** @param {any} h */ h => h.month === month && h.type === tipo
      && (h.parcel ?? null) === parcela) ?? null;
    return { types, section, row, tipo, parcela };
  }

  /** Chave da linha do histórico dentro da competência (inclui a parcela do 13º). @param {any} data @param {any} row */
  function historyTypeKey(data, row) {
    const section = monthSections(data, row.month)
      .find(/** @param {any} s */ s => s.tipo === row.type && (s.parcela ?? null) === (row.parcel ?? null));
    return section ? sectionKey(section) : row.type;
  }

  /**
   * Selo de aumento do salário base de uma competência (regra em `actual/holerite-raio-x.js`): rótulos do
   * cabeçalho e do histórico e o tooltip com os valores; `null` sem aumento. A página não formata nada.
   * @param {{xray?: Record<string, any>}|null|undefined} data @param {string|null|undefined} month */
  function raiseView(data, month) {
    const raise = month ? data?.xray?.[month]?.raise : null;
    if (!raise) return null;
    const percent = '+' + Fmt.fmtDecimal(raise.ratio * 100, 1) + '%';
    const tooltip = t('raise.tooltip', {
      month: Fmt.monthLabel(month, 'long'), from: Fmt.fmtBRL(raise.from), to: Fmt.fmtBRL(raise.to),
      percent: Fmt.fmtDecimal(raise.ratio * 100, 2), diff: Fmt.fmtBRL(raise.diff),
    });
    return { month, label: t('raise.badge', { percent }), compact: t('raise.badgeCompact', { percent }), tooltip };
  }

  /**
   * Cabeçalho da página: manchete do líquido da competência e do tipo escolhidos e a linha de contexto
   * (variação contra o holerite anterior do MESMO tipo e o crédito conferido, com conta e data).
   * A poupança tem seção própria. `null` sem holerite para a seleção.
   * @param {{history?: any[], xray?: Record<string, any>, conference?: {items: any[]}|null,
   *          accounts?: {id: string, name: string}[]}|null|undefined} data
   * @param {string|null} [month] @param {string|null} [type] */
  function headView(data, month, type) {
    const resolved = month ? payslipOf(data, month, type) : payslipOf(data, competenceNav(data)?.month ?? '', type);
    if (!resolved) return null;
    const selectedMonth = month || resolved.row?.month || competenceNav(data)?.month;
    const net = resolved.section?.net ?? resolved.row?.net;
    if (net == null) return null;
    const previous = (data?.history ?? []).filter(/** @param {any} h */ h => h.month < selectedMonth && h.type === resolved.tipo)
      .sort(/** @param {any} a @param {any} b */ (a, b) => a.month.localeCompare(b.month)).at(-1) ?? null;
    const credit = (data?.conference?.items ?? []).find(/** @param {any} i */ i =>
      i.month === selectedMonth && i.tipo === resolved.tipo && (i.parcela ?? null) === resolved.parcela) ?? null;
    const account = credit?.credit
      ? (data?.accounts ?? []).find(/** @param {any} a */ a => a.id === credit.credit.accountId)?.name ?? null : null;
    // Com crédito confirmado, a data é a da transação (a conferência aceita janela em torno da
    // disponibilidade); sem crédito, a prevista continua sendo a referência do holerite.
    const creditDate = credit?.credit ? credit.credit.date : credit?.date;
    const detail = [account, creditDate ? Fmt.fmtDayMonth(creditDate) : null].filter(Boolean).join(', ');
    const parts = [
      previous ? { key: 'variation', value: Fmt.fmtSigned(net - previous.net, { plus: true }), money: true,
        suffix: t('head.previous', { month: shortMonth(previous.month) }) } : null,
      credit ? { key: 'conference', label: t('head.conference'), money: false,
        value: t('conference.status.' + credit.status) + (detail ? ` (${detail})` : '') } : null,
    ].filter(Boolean);
    const tooltip = TooltipBlocks.tooltipText({
      composition: [t('head.tip.period', {
        month: competenceLabel(selectedMonth),
        type: payslipTypeLabel(resolved.tipo, resolved.parcela, resolved.section),
      })],
      result: [t('head.tip.result', { amount: Fmt.fmtBRL(net) })],
      notes: [t('head.tip.basis'), t('head.tip.outside')],
    });
    return { label: t('head.label', { month: competenceLabel(selectedMonth) }), value: Fmt.fmtBRL(net), parts, tooltip };
  }

  /**
   * Poupança na folha do holerite escolhido: total, fatias com valor e participação (a contrapartida
   * da patrocinadora só entra quando > 0), a nota do FGTS acumulado e a ação de lançar depósitos.
   * Tipo sem poupança devolve a linha curta (`empty`), mas a ação continua disponível quando há
   * conta configurada: é por ela que se estorna um lançamento anterior. `null` sem o holerite na seleção.
   * @param {any} data @param {string} month @param {string|null} type */
  function savingsView(data, month, type) {
    const resolved = month ? payslipOf(data, month, type) : null;
    if (!resolved || !resolved.row) return null;
    const s = resolved.row.savings ?? {};
    const values = { previdencia: s.previdencia ?? 0, patrocinadora: s.patrocinadora ?? 0, fgts: s.fgts ?? 0 };
    const total = s.total ?? values.previdencia + values.patrocinadora + values.fgts;
    const segments = [
      { key: 'previdencia', label: t('savings.pension'), tone: 'previdencia', amount: values.previdencia },
      { key: 'patrocinadora', label: t('savings.employer'), tone: 'patrocinadora', amount: values.patrocinadora },
      { key: 'fgts', label: t('savings.fgts'), tone: 'fgts', amount: values.fgts },
    ].filter(/** @param {any} x */ x => x.amount > 0).map(/** @param {any} x */ x => ({
      key: x.key, label: x.label, tone: x.tone, value: Fmt.fmtBRL(x.amount),
      share: Fmt.fmtPercent(total > 0 ? x.amount / total : 0, 0), width: total > 0 ? (x.amount / total) * 100 : 0,
    }));
    return {
      month, total: Fmt.fmtBRL(total), segments,
      note: t('savings.note'), chart: t('savings.chart', { total: Fmt.fmtBRL(total) }),
      empty: total <= 0, emptyNote: t('savings.empty'),
      fgtsBalance: data?.latest?.fgtsBalance
        ? t('page.fgtsBalance', { month: payslipMonth(data.latest.fgtsBalance.month), value: Fmt.fmtBRL(data.latest.fgtsBalance.valor) })
        : null,
      fgtsBalanceTip: t('page.fgtsBalanceTip'),
      // Com conta FGTS/previdência configurada a ação fica disponível mesmo sem poupança: um
      // holerite corrigido para zero ainda precisa conciliar/estornar o que já foi lançado.
      canDeposit: Boolean(data?.depositTargets),
    };
  }

  /**
   * Histórico compacto (competência · tipo, líquido, poupança), com a linha da seleção destacada.
   * A chave de cada linha é a mesma da API; `typeKey` é a chave do cabeçalho (com a parcela do 13º).
   * `null` sem holerite.
   * @param {any} data @param {string} month @param {string|null} type */
  function historyView(data, month, type) {
    const resolved = competenceTypes(data, month, type);
    const list = data?.history ?? [];
    if (!resolved || !list.length) return null;
    return {
      rows: list.map(/** @param {any} row */ row => {
        const typeKey = historyTypeKey(data, row);
        const typeLabel = typeLabelOf(data, { month: row.month, tipo: row.type, parcela: row.parcel });
        const savings = row.savings?.total ?? 0;
        return {
          key: `${row.month}:${row.type}`, month: row.month, typeKey,
          monthLabel: Fmt.monthLabel(row.month), typeLabel, label: Fmt.monthLabel(row.month) + ' · ' + typeLabel,
          net: Fmt.fmtBRL(row.net), savings: savings > 0 ? Fmt.fmtBRL(savings) : '—',
          raise: row.type === 'mensal' ? raiseView(data, row.month) : null,
          selected: row.month === month && typeKey === resolved.type,
        };
      }),
    };
  }

  /**
   * Lançamentos do holerite nas contas FGTS e previdência (resposta de `depositos/previsualizar`):
   * uma linha por item (conta, data, valor, situação) e, por rubrica de previdência sem conta, a
   * escolha entre as contas com esse papel. Valor mostrado = o que será lançado agora.
   * @param {{ok?: boolean, canApply?: boolean, plan: any}} data
   */
  function depositsView(data) {
    const u = (/** @type {string} */ key, params = {}) => t('deposits.' + key, params);
    const plan = data.plan;
    const typeOf = (/** @type {string} */ tipo) => t('payslip.types.' + tipo);
    const rows = plan.items.map(/** @param {any} i */ i => {
      // alvo zero sobre uma marca já lançada é estorno (contribuição removida ou FGTS zerado),
      // não um ajuste de valor: a prévia precisa dizer o que acontece na conta.
      const reversal = i.action === 'adjust' && i.amount === 0 && i.delta < 0;
      const status = i.action === 'skip' ? 'done' : reversal ? 'reversal' : i.action === 'adjust' ? 'adjust' : 'new';
      const shown = status === 'done' ? i.amount : i.delta;
      return {
        key: i.importedId, account: i.rotulo, date: statementDate(i.date), status,
        label: i.kind === 'fgts' ? u('rowFgts', { type: typeOf(i.tipo) })
          : i.kind === 'contrapartida' ? u('rowEmployer', { description: i.descricao, type: typeOf(i.tipo) })
            : u('rowPension', { description: i.descricao, type: typeOf(i.tipo) }),
        amount: Fmt.fmtBRL(shown),
        // previdência ainda não lançada com várias contas: o vínculo da rubrica pode ser trocado na prévia
        relink: i.kind === 'previdencia' && status === 'new' && (plan.pensions || []).length > 1
          ? { codigo: i.codigo, aria: u('pendingAria', { description: i.descricao }), current: i.accountId,
            options: plan.pensions.map(/** @param {any} c */ c => ({ id: c.id, label: c.rotulo })) } : null,
        statusLabel: status === 'reversal' ? u('statusReverse', { value: Fmt.fmtBRL(i.delta) })
          : status === 'adjust' ? u('statusAdjust', { value: Fmt.fmtBRL(i.delta) })
            : u(status === 'done' ? 'statusDone' : 'statusNew'),
      };
    });
    const pending = plan.pending.map(/** @param {any} p */ p => ({
      codigo: p.codigo, label: u('pendingLabel', { description: p.descricao, code: p.codigo, value: Fmt.fmtBRL(p.valor) }),
      aria: u('pendingAria', { description: p.descricao }),
      options: p.options.map(/** @param {any} o */ o => ({ id: o.id, label: o.rotulo })),
    }));
    const todo = rows.some(/** @param {{status: string}} r */ r => r.status !== 'done');
    return {
      title: u('title') + ' · ' + payslipMonth(plan.month),
      rows, pending, canApply: Boolean(data.canApply), empty: rows.length === 0 && pending.length === 0,
      message: !plan.hasTargets ? u('noAccounts') : (!todo && !pending.length ? u('nothing') : null),
    };
  }

  /**
   * Pré-visualização do holerite (resposta de `previsualizar`/`recalcular`, campo `preview`):
   * totais, rubricas agrupadas por natureza (a sugestão ou a confirmada), o que muda e os avisos.
   * @param {any} p
   */
  function payslipPreviewView(p) {
    const u = (/** @type {string} */ key, params = {}) => t('payslip.' + key, params);
    const groups = PAYSLIP_NATURES.map(nature => {
      const items = p.rubricas.filter(/** @param {any} r */ r => r.natureza === nature);
      return {
        nature, label: u('natures.' + nature), items: items.map(/** @param {any} r */ r => ({
          codigo: r.codigo, descricao: r.descricao, referencia: r.referencia ?? null, kind: u(r.tipo === 'desconto' ? 'deduction' : 'earning'),
          value: Fmt.fmtBRL(r.valor), natureza: r.natureza, conta: r.conta ?? null, needsConfirmation: !!r.needsConfirmation,
          balance: r.saldoDevedor == null ? null : u('balanceLinked', { value: Fmt.fmtBRL(r.saldoDevedor) }),
          balanceOptions: (r.saldoOpcoes || []).map(/** @param {any} o */ o => ({ value: o.indice, label: `${o.descricao} · ${Fmt.fmtBRL(o.valor)}` })),
          balanceChoice: r.saldoEscolha ?? null,
        })),
        total: Fmt.fmtBRL(items.reduce(/** @param {number} s @param {any} r */ (s, r) => s + r.valor, 0)),
      };
    }).filter(g => g.items.length);
    const pairs = (p.pares || []).map(/** @param {any} x */ x => ({
      earning: u('pairLine', { description: x.vencimento.descricao, value: Fmt.fmtBRL(x.vencimento.valor) }),
      deduction: u('pairLine', { description: x.desconto.descricao, value: Fmt.fmtBRL(x.desconto.valor) }),
    }));
    const range = (/** @type {{inicio: string, fim: string}|null|undefined} */ r) =>
      (r ? u('periodRange', { range: Fmt.fmtDateRange(r.inicio, r.fim) }) : '—');
    const hasVacation = p.periodoAquisitivo || p.periodoFruicao || p.dataRetorno;
    const loanLinked = p.rubricas.some(/** @param {any} r */ r => r.natureza === 'consignado');
    const tipo = p.tipo || 'mensal';
    return {
      competence: payslipMonth(p.competencia),
      kind: { tipo, parcela: p.parcela ?? null, parcelas: tipo === 'decimoTerceiro'
        ? [1, 2].map(n => ({ value: n, label: u('installments.' + n) })) : [] },
      types: PAYSLIP_TYPES.map(value => ({ value, label: u('types.' + value) })),
      totals: [
        { label: u('totalEarnings'), value: Fmt.fmtBRL(p.totalVencimentos) },
        { label: u('totalDeductions'), value: Fmt.fmtBRL(p.totalDescontos) },
        { label: u('net'), value: Fmt.fmtBRL(p.liquido) },
        ...(p.fgtsRecolher == null ? [] : [{ label: u('fgtsDeposit'), value: Fmt.fmtBRL(p.fgtsRecolher) }]),
      ],
      savings: savingsText(p.savings),
      replacesNote: p.replaces ? u('replaces', { type: u('types.' + tipo), net: Fmt.fmtBRL(p.previous?.liquido ?? 0) }) : null,
      existingNote: (p.existentesNoAno || []).length ? u('existing', { list: p.existentesNoAno.map(/** @param {any} e */ e =>
        u('existingItem', { month: payslipMonth(e.competencia), type: u('types.' + e.tipo), net: Fmt.fmtBRL(e.liquido) })).join('; ') }) : null,
      changesNote: u('changes', { month: payslipMonth(p.competencia), loan: loanLinked ? u('changesLoan') : '' }),
      needsConfirmation: !!p.needsConfirmation,
      confirmNote: p.needsConfirmation ? u('confirmNeeded') : null,
      groups,
      pairs, pairsTitle: u('pairsTitle'), pairsNote: pairs.length ? u('pairsNote') : null,
      vacationNote: hasVacation ? u('vacationNote', { acquisition: range(p.periodoAquisitivo), enjoyment: range(p.periodoFruicao),
        returnDate: p.dataRetorno ? statementDate(p.dataRetorno) : '—', payment: p.disponibilidade ? statementDate(p.disponibilidade) : '—' }) : null,
      loans: (p.loans || []).map(/** @param {any} l */ l => ({ id: l.id, label: l.rotulo })),
      balanceNotes: (p.balanceWarnings || []).map(/** @param {any} w */ w => u('balanceWarning', {
        informed: Fmt.fmtBRL(w.informado), actual: Fmt.fmtBRL(w.actual), date: statementDate(w.data),
        difference: Fmt.fmtSigned(w.diferenca, { plus: true }),
      })),
      coverageNote: p.cobertura?.status === 'partial'
        ? u('coveragePartial', { codes: (p.cobertura.rubricas || []).join(', ') }) : null,
    };
  }


  // ─── Seções da página: raio-x, conferência do líquido, naturezas por código e bancos ───

  /** A cor de cada natureza é a mesma no raio-x e no gráfico por rubrica (`.hol-tone--*` no CSS). */
  const XRAY_TONES = { imposto: 'imposto', previdencia: 'previdencia', consignado: 'consignado', outro: 'outro', net: 'net' };

  /** Linha "descrição: valor" de um item ou de uma variação. @param {{descricao: string, valor: number}} item */
  const itemLine = (/** @type {{descricao: string, valor: number}} */ item) => `${item.descricao}: ${Fmt.fmtBRL(item.valor)}`;

  /** @param {any[]} changes @param {string|null} previousMonth */
  function changeNotes(changes, previousMonth) {
    if (!changes.length || !previousMonth) return [];
    return [t('xray.changesTitle', { month: Fmt.monthLabel(previousMonth, 'short') }),
      ...changes.map(c => t('xray.change', { description: c.descricao, previous: Fmt.fmtBRL(c.previous),
        current: Fmt.fmtBRL(c.current), difference: Fmt.fmtSigned(c.difference, { plus: true }) }))];
  }

  /** @param {any} block @param {string|null} previousMonth */
  function blockTooltip(block, previousMonth) {
    return TooltipBlocks.tooltipText({
      composition: block.items.map(itemLine),
      result: [t('xray.blockResult', { value: Fmt.fmtBRL(block.value), pct: Fmt.fmtPercent(block.pct, 1) })],
      notes: changeNotes(block.changes, previousMonth),
    });
  }

  /** @param {any} section @param {string|null} previousMonth */
  function xraySection(section, previousMonth) {
    const label = sectionTitle(section);
    const segments = section.blocks.map(/** @param {any} b */ b => ({
      key: b.key, label: t('xray.blocks.' + b.key), value: Fmt.fmtBRL(b.value), share: Fmt.fmtPercent(b.pct, 1),
      width: b.pct * 100, tone: XRAY_TONES[b.key], tooltip: blockTooltip(b, previousMonth),
    }));
    const netPct = section.gross > 0 ? section.net / section.gross : 0;
    segments.push({ key: 'net', label: t('xray.blocks.net'), value: Fmt.fmtBRL(section.net), share: Fmt.fmtPercent(netPct, 1),
      width: netPct * 100, tone: XRAY_TONES.net, tooltip: TooltipBlocks.tooltipText({
        result: [t('xray.blockResult', { value: Fmt.fmtBRL(section.net), pct: Fmt.fmtPercent(netPct, 1) })] }) });
    return {
      key: section.tipo + (section.parcela ?? ''), title: label, gross: Fmt.fmtBRL(section.gross), net: Fmt.fmtBRL(section.net), segments,
      grossTooltip: TooltipBlocks.tooltipText({
        composition: section.grossItems.map(itemLine),
        result: [t('xray.grossResult', { value: Fmt.fmtBRL(section.gross) })],
        notes: changeNotes(section.grossChanges, previousMonth),
      }),
    };
  }

  /**
   * Raio-x do salário de um mês: uma barra por holerite (mensal; férias, 13º e PLR separados), do bruto
   * ao líquido, com seletor de mês. `month` vazio escolhe o mais recente. `null` sem holerite.
   * Com `type`, só o holerite dessa chave (a mesma do gráfico por rubrica), para os dois usarem um seletor só.
   * @param {{months?: string[], xray?: Record<string, any>}|null|undefined} data @param {string|null} [month] @param {string|null} [type]
   */
  function xrayView(data, month, type) {
    const months = data?.months ?? [];
    if (!months.length) return null;
    const selected = month && months.includes(month) ? month : months[0];
    const xray = data?.xray?.[selected];
    const all = (xray?.sections ?? []).map(/** @param {any} s */ s => xraySection(s, xray.previousMonth));
    return {
      month: selected,
      months: months.map(value => ({ value, label: payslipMonth(value), selected: value === selected })),
      previousNote: xray?.previousMonth ? t('xray.comparedWith', { month: payslipMonth(xray.previousMonth) }) : null,
      sections: type ? all.filter(/** @param {any} s */ s => s.key === type) : all,
    };
  }

  // ─── Gráfico de cascata por rubrica (bruto → líquido, item por item) ───

  const DEDUCTION_ORDER = ['imposto', 'previdencia', 'consignado', 'outro'];
  const SMALL_SHARE_DIVISOR = 100;

  /** Valor assinado da rubrica na folha: vencimento soma, desconto subtrai. @param {any} r */
  const signedValue = r => (r.tipo === 'desconto' ? -r.valor : r.valor);

  /** Lado dos itens pequenos: menos de 1% do bruto, só agrupados se houver 2 ou mais.
   * @param {any[]} list @param {number} gross */
  function splitSmall(list, gross) {
    const small = list.filter(r => r.valor * SMALL_SHARE_DIVISOR < gross);
    return small.length >= 2 ? { big: list.filter(r => !small.includes(r)), small } : { big: list, small: [] };
  }

  /** Linhas numéricas da cascata (centavos); o acumulado desce dos proventos até o líquido.
   * @param {any} section */
  function waterfallSteps(section) {
    const all = section.rubricas ?? [];
    const earnings = all.filter(/** @param {any} r */ r => r.block === 'provento');
    const deductions = all.filter(/** @param {any} r */ r => r.tipo === 'desconto' && r.block !== 'compensacao');
    const offsets = all.filter(/** @param {any} r */ r => r.block === 'compensacao');
    const gross = earnings.reduce(/** @param {number} sum @param {any} r */ (sum, r) => sum + r.valor, 0);
    const up = splitSmall(earnings, gross);
    const down = splitSmall(deductions, gross);
    down.big.sort(/** @param {any} a @param {any} b */ (a, b) => DEDUCTION_ORDER.indexOf(a.block) - DEDUCTION_ORDER.indexOf(b.block));
    /** @type {any[]} */ const steps = [];
    let running = 0;
    const push = (/** @type {any} */ step) => {
      const end = running + step.delta;
      steps.push({ ...step, start: running, end });
      running = end;
    };
    for (const r of up.big) push({ kind: 'item', section: 'earnings', tone: 'provento', items: [r], delta: r.valor });
    if (up.small.length) push({ kind: 'group', section: 'earnings', side: 'earning', tone: 'provento', items: up.small,
      delta: up.small.reduce(/** @param {number} sum @param {any} r */ (sum, r) => sum + r.valor, 0) });
    steps.push({ kind: 'gross', section: 'earnings', tone: 'provento', items: [], start: 0, end: gross });
    for (const r of down.big) push({ kind: 'item', section: 'deductions', tone: r.block, items: [r], delta: -r.valor });
    if (down.small.length) push({ kind: 'group', section: 'deductions', side: 'deduction', tone: 'outro', items: down.small,
      delta: -down.small.reduce(/** @param {number} sum @param {any} r */ (sum, r) => sum + r.valor, 0) });
    // subtotal dos descontos: a barra cobre, de fim a início, o que as barras acima descontaram do bruto
    if (deductions.length) steps.push({ kind: 'deductions', section: 'deductions', tone: 'descontos', items: [], start: gross, end: running });
    if (offsets.length) {
      const balance = offsets.reduce(/** @param {number} sum @param {any} r */ (sum, r) => sum + signedValue(r), 0);
      push({ kind: balance === 0 ? 'zero' : 'item', section: 'deductions', tone: 'compensacao', offsets: true, items: offsets, delta: balance });
    }
    const closes = running === section.net;
    steps.push({ kind: 'net', section: 'net', tone: 'net', items: [], start: 0, end: section.net });
    return { steps, gross, closes, deductionsTotal: deductions.reduce(/** @param {number} sum @param {any} r */ (sum, r) => sum + r.valor, 0) };
  }

  /** @param {string} tone */
  const toneLabel = tone => (tone === 'provento' || tone === 'compensacao' ? t('rubrics.natures.' + tone) : t('xray.blocks.' + tone));

  /** Linha "código descrição: valor (% do bruto)" dos itens agrupados. @param {any} r @param {number} gross */
  const detailLine = (r, gross) => `${r.codigo} ${r.descricao}: ${Fmt.fmtSigned(signedValue(r))}`
    + (gross > 0 && r.block !== 'compensacao' ? ` (${Fmt.fmtPercent(r.valor / gross, 1)})` : '');

  /** @param {any} step */
  function stepLabels(step) {
    if (step.kind === 'gross') return { label: t('rubrics.gross'), code: null };
    if (step.kind === 'net') return { label: t('rubrics.net'), code: null };
    if (step.kind === 'deductions') return { label: t('rubrics.deductionsTotal'), code: null };
    if (step.offsets) return { label: t(step.kind === 'zero' ? 'rubrics.compensationsZero' : 'rubrics.compensations'), code: null };
    if (step.kind === 'group') {
      return { label: t(step.side === 'earning' ? 'rubrics.othersEarning' : 'rubrics.othersDeduction', { count: step.items.length }), code: null };
    }
    return { label: step.items[0].descricao, code: step.items[0].codigo };
  }

  /** @param {any} step @param {{label: string, code: string|null}} names @param {number} gross @param {string} value @param {string} pct */
  function stepTooltip(step, names, gross, value, pct) {
    const result = [t('xray.blockResult', { value, pct })];
    if (step.kind === 'net' || step.kind === 'gross' || step.kind === 'deductions') return TooltipBlocks.tooltipText({ result });
    if (step.kind === 'group' || step.offsets) {
      return TooltipBlocks.tooltipText({
        composition: step.items.map(/** @param {any} r */ r => detailLine(r, gross)),
        result: step.kind === 'zero' ? [value] : result,
      });
    }
    const r = step.items[0];
    return TooltipBlocks.tooltipText({
      composition: [`${r.codigo} · ${r.descricao}`, r.referencia ? `${t('rubrics.reference')}: ${r.referencia}` : null],
      result,
      notes: [`${t('rubrics.nature')}: ${toneLabel(step.tone)}`],
    });
  }

  /** @param {any} step @param {number} gross @param {number} low @param {number} span */
  function stepRow(step, gross, low, span) {
    const amount = step.end - step.start;
    const names = stepLabels(step);
    const shown = step.kind === 'gross' || step.kind === 'net' ? step.end : amount;
    const spoken = names.code ? `${names.label} (${t('rubrics.code')} ${names.code})` : names.label;
    const value = step.kind === 'zero' ? Fmt.fmtBRL(0)
      : (step.kind === 'net' || step.kind === 'gross' ? Fmt.fmtBRL(shown) : Fmt.fmtSigned(shown, { plus: step.offsets }));
    const pct = Fmt.fmtPercent(gross > 0 ? Math.abs(shown) / gross : 0, 1);
    const left = ((Math.min(step.start, step.end) - low) / span) * 100;
    return {
      key: step.kind === 'item' && !step.offsets ? step.items[0].codigo
        : (step.kind === 'group' ? 'others-' + step.side : (step.offsets ? 'compensation' : step.kind)),
      kind: step.kind, section: step.section, tone: step.tone, label: names.label, code: names.code, codeSuffix: null, heading: null,
      value, pct, negative: shown < 0,
      start: step.start, end: step.end, left, width: (Math.abs(step.end - step.start) / span) * 100,
      items: step.items.map(/** @param {any} r */ r => ({ codigo: r.codigo, descricao: r.descricao, valor: r.valor })),
      tooltip: stepTooltip(step, names, gross, value, pct),
      srText: step.kind === 'zero' ? t('rubrics.srZero', { label: names.label, value })
        : t('rubrics.srLine', { label: spoken, value, pct }),
    };
  }

  /** Rubricas exibidas com a mesma descrição no holerite ganham o código como sufixo; o título de cada bloco
   * (Proventos, Descontos) vai na primeira linha dele, desde que o bloco tenha algo além do subtotal.
   * @param {any[]} rows */
  function _decorateRows(rows) {
    const same = (/** @type {string} */ label) => label.trim().toLowerCase();
    /** @type {Map<string, number>} */ const count = new Map();
    for (const row of rows) if (row.code) count.set(same(row.label), (count.get(same(row.label)) ?? 0) + 1);
    const titles = { earnings: t('rubrics.blocks.earnings'), deductions: t('rubrics.blocks.deductions') };
    /** @type {Set<string>} */ const titled = new Set();
    return rows.map(row => {
      const body = row.kind === 'item' || row.kind === 'group' || row.kind === 'zero';
      const heading = body && titles[row.section] && !titled.has(row.section) ? titles[row.section] : null;
      if (heading) titled.add(row.section);
      return { ...row, heading, codeSuffix: row.code && (count.get(same(row.label)) ?? 0) > 1 ? row.code : null };
    });
  }

  /**
   * Gráfico de cascata de um holerite: uma barra por rubrica (proventos até o bruto, descontos por
   * natureza até o líquido). Compensações viram uma só linha; itens abaixo de 1% do bruto, "Outros".
   * `month` vazio escolhe o mais recente; `type` vazio ou desconhecido, o primeiro holerite do mês.
   * @param {{months?: string[], xray?: Record<string, any>}|null|undefined} data
   * @param {string|null} [month] @param {string|null} [type]
   */
  function rubricsView(data, month, type) {
    const months = data?.months ?? [];
    if (!months.length) return null;
    const selected = month && months.includes(month) ? month : months[0];
    const sections = data?.xray?.[selected]?.sections ?? [];
    const section = sections.find(/** @param {any} s */ s => sectionKey(s) === type) ?? sections[0] ?? null;
    const base = {
      month: selected, months: months.map(value => ({ value, label: payslipMonth(value), selected: value === selected })),
      types: sections.map(/** @param {any} s */ s => ({ key: sectionKey(s), label: sectionTitle(s), selected: s === section })),
      type: section ? sectionKey(section) : null,
    };
    if (!section) return { ...base, rows: [], legend: [], summary: '', closes: true, zeroLeft: null };
    const { steps, gross, closes, deductionsTotal } = waterfallSteps(section);
    const low = Math.min(0, ...steps.map(step => Math.min(step.start, step.end)));
    const high = Math.max(gross, ...steps.map(step => Math.max(step.start, step.end)));
    const span = high - low || 1;
    const rows = _decorateRows(steps.map(step => stepRow(step, gross, low, span)));
    const tones = ['provento', 'imposto', 'previdencia', 'consignado', 'outro', 'compensacao', 'net'];
    return {
      ...base, rows, closes, zeroLeft: low < 0 ? (-low / span) * 100 : null,
      legend: tones.filter(tone => rows.some(row => row.tone === tone)).map(tone => ({ tone, label: tone === 'net' ? t('rubrics.net') : toneLabel(tone) })),
      summary: t('rubrics.summary', { gross: Fmt.fmtBRL(gross), deductions: Fmt.fmtBRL(deductionsTotal), net: Fmt.fmtBRL(section.net) }),
    };
  }

  const CONFERENCE_TONES = { ok: 'good', divergent: 'bad', missing: 'bad', pending: 'warn', upcoming: 'muted', noDate: 'muted' };

  /** Conferência do líquido: uma linha por holerite, do mais recente. `null` sem leitura do extrato.
   * `autoOpen`: o mais recente diverge ou não tem crédito. Cada linha com crédito traz o nome da conta do Actual.
   * @param {{conference?: {items: any[]}|null, accounts?: {id: string, name: string}[], xray?: Record<string, any>}|null|undefined} data */
  function conferenceView(data) {
    if (!data?.conference) return null;
    const accountName = (/** @type {string|null|undefined} */ id) => (data.accounts ?? []).find(a => a.id === id)?.name ?? null;
    return {
      autoOpen: ['divergent', 'missing'].includes(data.conference.items[0]?.status),
      rows: data.conference.items.map(/** @param {any} i */ i => ({
        key: i.key, status: i.status, tone: CONFERENCE_TONES[i.status], statusLabel: t('conference.status.' + i.status),
        title: t('conference.title', { month: payslipMonth(i.month), type: typeLabelOf(data, i) }),
        expected: Fmt.fmtBRL(i.expected), date: i.date ? statementDate(i.date) : '—',
        credited: i.credit ? Fmt.fmtBRL(i.credit.amount) : '—',
        creditedLabel: accountName(i.credit?.accountId)
          ? t('conference.creditedIn', { account: accountName(i.credit.accountId) }) : t('conference.credited'),
        difference: i.difference == null ? '—' : Fmt.fmtSigned(i.difference, { plus: true }),
      })),
    };
  }

  /** Lista editável de naturezas confirmadas por código, com o par de compensação lado a lado.
   * @param {{natures?: any[], loans?: {id: string, rotulo: string}[]}|null|undefined} data */
  function naturesView(data) {
    const loans = (data?.loans ?? []).map(l => ({ id: l.id, label: l.rotulo }));
    return {
      natures: PAYSLIP_NATURES.map(value => ({ value, label: t('payslip.natures.' + value) })),
      loans,
      rows: (data?.natures ?? []).map(/** @param {any} n */ n => ({
        codigo: n.codigo, descricao: n.descricao, natureza: n.natureza, natureLabel: t('payslip.natures.' + n.natureza),
        conta: n.conta ?? '', loanLabel: loans.find(l => l.id === n.conta)?.label ?? null, holerites: n.holerites ?? 0,
        pair: n.par ? `${n.par.descricao} (${n.par.codigo})` : null,
      })),
    };
  }

  /** Confirmação da troca de natureza: vale para o código em TODOS os holerites gravados.
   * @param {{codigo: string, descricao: string, natureLabel: string, holerites: number}} p */
  const natureConfirm = p => t('natures.confirm', { code: p.codigo, description: p.descricao, nature: p.natureLabel, count: p.holerites });

  /** Mapeamento banco → conta do Actual, um por banco impresso nos holerites. `null` sem banco.
   * @param {{banks?: {banco: string, conta: string|null}[], accounts?: {id: string, name: string}[]}|null|undefined} data */
  function banksView(data) {
    if (!data?.banks?.length) return null;
    return {
      rows: data.banks.map(b => ({ banco: b.banco, conta: b.conta ?? '' })),
      accounts: [{ value: '', label: t('banks.none') }, ...(data.accounts ?? []).map(a => ({ value: a.id, label: a.name }))],
    };
  }

  /**
   * Erro de `previsualizar`/`recalcular`/`aplicar`: mensagem do servidor, linhas do
   * validador e o JSON lido, para conferir contra o PDF. Nada foi gravado.
   * @param {{error?: string, errors?: string[], payslip?: unknown}} data
   */
  function payslipErrorView(data) {
    return {
      title: t('payslip.errorsTitle'),
      message: data.error || '',
      lines: Array.isArray(data.errors) ? data.errors : [],
      json: data.payslip === undefined ? null : JSON.stringify(data.payslip, null, 2),
    };
  }

  const IRPF_FIELDS = ['outrasRendas', 'irrfOutrasRendas', 'despesasMedicas'];
  const EDUCATION_FIELD = 'educacaoTitular';
  /** Instrução por pessoa; dado antigo (número) é o total do titular. @param {any} manual */
  const educationValues = manual => (Array.isArray(manual?.educacao) ? manual.educacao : [manual?.educacao ?? 0]);
  /** Instrução com uma posição por beneficiário (ausente = 0). @param {any} manual @param {number} dependents */
  const educationSlots = (manual, dependents) => {
    const values = educationValues(manual);
    return Array.from({ length: 1 + dependents }, (_, i) => values[i] ?? 0);
  };

  /** Texto digitado em reais ("1.234,56" ou "1,234.56") → centavos; vazio = 0; inválido = null. @param {string} text */
  function parseMoney(text) {
    const clean = String(text ?? '').replace(/[R$\s]/g, '');
    if (!clean) return 0;
    if (!/^\d[\d.,]*$/.test(clean)) return null;
    const last = Math.max(clean.lastIndexOf(','), clean.lastIndexOf('.'));
    const tail = last < 0 ? '' : clean.slice(last + 1);
    const seps = clean.match(/[.,]/g) ?? [];
    const decimal = tail.length > 0 && tail.length <= 2 && (new Set(seps).size === 2 || seps.length === 1);
    const whole = (decimal ? clean.slice(0, last) : clean).replace(/[.,]/g, '');
    const cents = decimal ? tail.padEnd(2, '0') : '00';
    return Number(whole) * 100 + Number(cents);
  }

  /** Centavos → texto editável em reais, sem milhar ("1234,56" / "1234.56"); zero = vazio. @param {number} cents */
  function editableMoney(cents) {
    if (!cents) return '';
    const text = (cents / 100).toFixed(2);
    return context.locale === 'pt-BR' ? text.replace('.', ',') : text;
  }

  /** Corpo do PUT dos campos manuais a partir do que foi digitado; `null` se algum valor é inválido.
   * @param {Record<string, string>} typed */
  function irpfFormBody(typed) {
    /** @type {Record<string, any>} */ const campos = {};
    for (const f of IRPF_FIELDS) {
      const cents = parseMoney(typed[f] ?? '');
      if (cents === null) return null;
      campos[f] = cents;
    }
    /** @type {number[]} */ const educacao = [];
    const names = [EDUCATION_FIELD, ...Array.from({ length: 20 }, (_, i) => `educacaoDependente${i + 1}`)];
    let informados = 1;
    for (const [i, name] of names.entries()) {
      if (!(name in typed)) continue;
      const cents = parseMoney(typed[name] ?? '');
      if (cents === null) return null;
      educacao[i] = cents;
      informados = i + 1;
    }
    const deps = String(typed.dependentes ?? '').trim();
    if (deps && !/^\d{1,2}$/.test(deps)) return null;
    const dependentes = deps ? Number(deps) : null;
    // Uma posição por beneficiário; campo ausente no envio conta como zero. Com dependentes
    // informados o tamanho manda o número atual, descartando posições de quem deixou de ser dependente.
    const pessoas = Math.max(1 + (dependentes ?? 0), dependentes === null ? informados : 1);
    campos.educacao = Array.from({ length: pessoas }, (_, i) => educacao[i] ?? 0);
    campos.dependentes = dependentes;
    return campos;
  }

  /**
   * Seção "Imposto de renda do ano": estimativa do ajuste anual, sempre marcada como estimativa.
   * O resultado (saldo e meses) vem primeiro; o cálculo vai em blocos, com os subtotais da cascata.
   * `null` sem holerite no ano.
   * @param {{year: number, manual: any, adjustment: any}|null|undefined} irpf
   */
  function irpfView(irpf) {
    const a = irpf?.adjustment;
    if (!irpf || !a) return null;
    const u = (/** @type {string} */ key, params = {}) => t('irpf.' + key, params);
    const money = Fmt.fmtBRL;
    const pension = a.deductions.pension;
    const owes = a.balance > 0;
    const rows = [
      { key: 'income', label: u('income'), value: money(a.income) },
      { key: 'inss', label: u('inss'), value: money(a.deductions.inss), sub: true },
      { key: 'pension', label: u('pension'), value: money(pension.deductible), sub: true,
        note: pension.excess > 0 ? u('pensionExcess', { excess: money(pension.excess), limit: money(pension.limit) }) : null },
      { key: 'dependents', label: u('dependents', { count: a.dependents }), value: money(a.deductions.dependents), sub: true },
      { key: 'medical', label: u('medical'), value: money(a.deductions.medical), sub: true },
      { key: 'education', label: u('education'), value: money(a.deductions.education), sub: true },
      { key: 'deductions', label: u('deductions'), value: money(a.deductions.total) },
      { key: 'base', label: u('base'), value: money(a.base) },
      { key: 'tax', label: u('tax'), value: money(a.tax) },
      ...(a.reducer > 0 ? [{ key: 'reducer', label: u('reducer'), value: money(a.reducer), sub: true }] : []),
      { key: 'due', label: u('due'), value: money(a.due) },
      { key: 'withheld', label: u('withheld'), value: money(a.withheld) },
    ];
    const row = (/** @type {string} */ key) => /** @type {any} */ (rows.find(r => r.key === key));
    /** @param {any} r @param {'subtotal'|'net'} kind */
    const withKind = (r, kind) => ({ ...r, kind });
    const income = withKind({ ...row('income'), label: u('subtotal') }, 'subtotal');
    const balanceRow = withKind({ key: 'balance', label: u(owes ? 'balanceOwe' : 'balanceRefund'), value: money(a.balance) }, 'net');
    const blocks = [
      { key: 'income', title: u('blocks.income'), rows: [], subtotal: income },
      { key: 'deductions', title: u('blocks.deductions'), rows: ['inss', 'pension', 'dependents', 'medical', 'education'].map(row),
        subtotal: withKind(row('deductions'), 'subtotal') },
      { key: 'tax', title: u('blocks.tax'), rows: ['base', 'tax', ...(a.reducer > 0 ? ['reducer'] : [])].map(row),
        subtotal: withKind(row('due'), 'subtotal') },
      { key: 'withheld', title: u('blocks.withheld'), rows: [row('withheld')], subtotal: null },
      { key: 'balance', title: u('blocks.balance'), rows: [balanceRow], subtotal: null },
    ];
    const projected = a.months.list.filter(/** @param {any} m */ m => m.projected).map(/** @param {any} m */ m => payslipMonth(m.month));
    const exclusive = (/** @type {'thirteenth'|'plr'} */ kind) => {
      const x = a.exclusive[kind];
      if (!x || (kind === 'plr' && !x.gross)) return null;
      return { key: kind, label: u(kind), text: u(x.projected ? 'exclusiveProjected' : 'exclusiveLine', { gross: money(x.gross), withheld: money(x.withheld) }) };
    };
    const observations = [
      projected.length ? u('projectedNote', { months: projected.join(', ') }) : null,
      a.approximateTable ? u('approximateTable', { year: a.tableYear }) : null,
      a.ignoredTypes.length ? u('ignored', { types: a.ignoredTypes.map(/** @param {string} k */ k => t('payslip.types.' + k)).join(', ') }) : null,
      ...(a.ignored ?? []).filter(/** @param {any} i */ i => i.reason === 'restituicaoIrrf')
        .map(/** @param {any} i */ i => u('irrfRefund', { month: payslipMonth(i.month), value: money(i.value) })),
    ].filter(Boolean);
    const fields = [
      ...IRPF_FIELDS.map(name => ({ name, label: u('manual.' + name), value: editableMoney(irpf.manual?.[name] ?? 0), money: true })),
      ...educationSlots(irpf.manual, a.dependents).map((cents, i) => ({
        name: i === 0 ? EDUCATION_FIELD : `educacaoDependente${i}`,
        label: i === 0 ? u('manual.educacaoTitular') : u('manual.educacaoDependente', { n: i }),
        value: editableMoney(cents), money: true,
      })),
      { name: 'dependentes', label: u('manual.dependentes'), value: irpf.manual?.dependentes == null ? '' : String(irpf.manual.dependentes), money: false },
    ];
    const filled = fields.filter(/** @param {{value: string}} f */ f => String(f.value ?? '').trim() !== '').length;
    const tooltip = TooltipBlocks.tooltipText({
      composition: [u('tip.income'), u('tip.deductions'), u('tip.table', { year: a.tableYear })],
      result: [u('tip.result', { tax: money(a.due), withheld: money(a.withheld) })],
      notes: [u('tip.exclusive'), a.reducer > 0 ? u('tip.reducer') : null],
    });
    return {
      year: irpf.year,
      title: u('title', { year: irpf.year }),
      disclaimer: u('disclaimer'),
      rows, blocks, calcTitle: u('calcTitle'),
      balance: { label: u(owes ? 'balanceOwe' : 'balanceRefund'), value: money(a.balance), kind: a.balance === 0 ? 'zero' : owes ? 'owe' : 'refund', tooltip },
      months: u('months', { real: a.months.real, projected: a.months.projected }),
      exclusive: [exclusive('thirteenth'), exclusive('plr')].filter(Boolean),
      exclusiveTitle: u('exclusiveTitle'),
      observationsTitle: u('observations'),
      divergences: [
        ...a.divergences.map(/** @param {any} d */ d => u('divergence', { month: payslipMonth(d.month), printed: money(d.printed), computed: money(d.computed) })),
        ...(a.ambiguities ?? []).map(/** @param {any} d */ d => u('ambiguousBase', { month: payslipMonth(d.month),
          printed: money(d.printed), own: money(d.computedOwn), all: money(d.computedAll) })),
      ],
      observations,
      form: {
        title: u('manual.title'), hint: u('manual.hint'), save: u('manual.save'),
        button: u('manual.open') + (filled ? ' ' + u('manual.filled', { count: filled }) : ''),
        filled, fields,
        invalid: u('manual.invalid'), saved: u('manual.saved'),
      },
    };
  }

  // ─── Seções recolhíveis: resumo de uma linha no <summary> e abertura automática ───

  /** "Out/2026" (o curto do idioma com o ano inteiro). @param {string} month AAAA-MM */
  const shortMonth = month => Fmt.monthLabel(month, 'short');

  /** Fecho da conferência: todos os holerites da competência mais recente; qualquer um que diverge
   * ou não tem crédito abre a seção. `null` sem item. @param {any} data */
  function conferenceFold(data) {
    const items = data?.conference?.items ?? [];
    if (!items.length) return null;
    const latest = items.filter(/** @param {any} i */ i => i.month === items[0].month);
    const flagged = latest.filter(/** @param {any} i */ i => ['divergent', 'missing'].includes(i.status));
    const month = shortMonth(latest[0].month);
    const describe = (/** @type {any} */ i) => ({ type: typeLabelOf(data, i), status: t('conference.status.' + i.status) });
    const [only] = latest;
    const summary = latest.length > 1
      ? t('fold.conferenceMonth', { month, items: latest.map(/** @param {any} i */ i => t('fold.conferenceItem', describe(i))).join(' · ') })
      : t(only.tipo === 'mensal' ? 'fold.conference' : 'fold.conferenceType', { month, ...describe(only) });
    return {
      autoOpen: flagged.length > 0,
      autoKey: flagged.length ? flagged.map(/** @param {any} i */ i => `${i.key}:${i.status}`).join('|') : null,
      summary,
    };
  }

  /**
   * Resumo de uma linha de cada seção recolhível e se a conferência abre sozinha (`autoOpen`, que prevalece sobre
   * o estado salvo). Seção sem dado devolve `null`.
   * @param {any} data
   */
  function foldsView(data) {
    const irpf = irpfView(data?.irpf);
    const history = data?.history ?? [];
    const codes = data?.natures?.length ?? 0;
    const banks = data?.banks?.length ?? 0;
    return {
      conference: conferenceFold(data),
      irpf: irpf ? { summary: t('fold.irpf', { label: irpf.balance.label, value: irpf.balance.value }) } : null,
      history: history.length ? { summary: t('fold.history', { count: history.length, range: Fmt.monthRange(history.map(/** @param {any} h */ h => h.month)) }) } : null,
      adjust: codes || banks ? { summary: [codes ? t('fold.codes', { count: codes }) : null, banks ? t('fold.banks', { count: banks }) : null]
        .filter(Boolean).join(' · ') } : null,
    };
  }

  /** @param {any} data */
  function responseError(data) {
    if (data?.code === 'dataFailed') return t('http.dataFailed');
    return data?.error ? t('http.technical', { detail: data.error }) : t('http.unknown');
  }

  return {
    createForLocale: locale => factory(locale.fmt, locale),
    PAYSLIP_NATURES, PAYSLIP_TYPES,
    payslipMonthLabel: payslipMonth,
    competenceNav, competenceTypes, initialMonth, savingsView, historyView, raiseView,
    headView, depositsView, payslipPreviewView, payslipErrorView, responseError, irpfView, parseMoney, irpfFormBody,
    xrayView, rubricsView, conferenceView, naturesView, natureConfirm, banksView, foldsView,
  };
}));
