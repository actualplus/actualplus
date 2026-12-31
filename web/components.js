/* components.js — markup compartilhado entre páginas.
 *
 * Módulo UMD (require no Node, `globalThis.ActualUI` no browser), como
 * lib/format-shared.js. Mora aqui tudo que MAIS DE UMA página emite: cada um
 * destes já existiu em 2 ou 3 cópias divergentes — o badge de transferência era
 * copy-paste literal em três arquivos, e cada página formatava o valor da linha
 * do seu jeito.
 *
 * Sem DOM de propósito: são funções puras de string, então dá para testá-las em
 * `node:test` sem browser. `web/app.js` reexpõe todas ao escopo global das
 * páginas, que são scripts clássicos.
 */
(function (factory) {
  const isNode = typeof module === 'object' && module.exports;
  const api = factory(
    isNode ? require('../lib/format-shared.js') : /** @type {any} */ (globalThis).Fmt,
    isNode ? require('./transacoes-model.js') : /** @type {any} */ (globalThis).TransacoesModel,
    isNode ? require('../lib/bank-logos-shared.js') : /** @type {any} */ (globalThis).BankLogos,
    isNode ? undefined : /** @type {any} */ (globalThis).Locale,
    isNode ? require('../lib/tooltip-blocks.js') : /** @type {any} */ (globalThis).TooltipBlocks,
  );
  if (isNode) module.exports = api;
  // Nome legado do módulo era `Components`, que o Firefox trata como
  // reservado (loga aviso de "deprecated" em toda página que o define).
  else /** @type {any} */ (globalThis).ActualUI = api;
}(function createComponents(Fmt, TrxModel, BankLogos, context, TooltipBlocks) {
  'use strict';
  var sourceFmt = Fmt;
  var localeContext = context;
  if (context) Fmt = context.fmt || Fmt.createForLocale(context);

  function message(key, legacy, values) {
    return context ? context.t(key, values) : legacy;
  }

  /** Escapa texto para interpolação em HTML. `description`/`payee`/
   * `imported_description` vêm do banco e da importação bancária — nunca são
   * confiáveis (ver "Common Bugs to Avoid" no CLAUDE.md).
   * @param {*} s @returns {string} */
  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // ─── CONTAS ───────────────────────────────────────────────────────────────

  // Fallbacks visuais ficam junto do resolver compartilhado: Dashboard e
  // Contas precisam chegar ao mesmo avatar quando não há PNG de marca.
  var BANK_MAP = [
    { keys: ['nubank', 'nu '],                  cls: 'acct-fb-nu'    },
    { keys: ['itaú', 'itau'],                   cls: 'acct-fb-itau'  },
    { keys: ['bradesco'],                       cls: 'acct-fb-brad'  },
    { keys: ['caixa', 'cef'],                   cls: 'acct-fb-cef'   },
    { keys: ['santander'],                      cls: 'acct-fb-sant'  },
    { keys: ['banco do brasil', ' bb ', 'bb '], cls: 'acct-fb-bb'    },
    { keys: ['inter'],                          cls: 'acct-fb-inter' },
    { keys: ['xp'],                             cls: 'acct-fb-xp'    },
    { keys: ['btg'],                            cls: 'acct-fb-btg'   },
    { keys: ['c6'],                             cls: 'acct-fb-c6'    },
    { keys: ['sicoob'],                         cls: 'acct-fb-gen'   },
    { keys: ['sicredi'],                        cls: 'acct-fb-gen'   },
    { keys: ['picpay'],                         cls: 'acct-fb-gen'   },
    { keys: ['mercado pago'],                   cls: 'acct-fb-gen'   },
    { keys: ['pagbank'],                        cls: 'acct-fb-gen'   },
    { keys: ['rico'],                           cls: 'acct-fb-gen'   },
    { keys: ['avenue'],                         cls: 'acct-fb-gen'   },
    { keys: ['tesouro', 'economias'],           cls: 'acct-fb-td'    },
  ];

  var ACCT_TYPE_SVG = {
    checking:
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
      '<path d="M3 21h18M5 21V10l7-5 7 5v11M9 21v-5h6v5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
      '</svg>',
    creditCard:
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
      '<rect x="2" y="5" width="20" height="14" rx="2" stroke="currentColor" stroke-width="1.5"/>' +
      '<path d="M2 10h20M7 15h4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>' +
      '</svg>',
    loan:
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
      '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>' +
      '<path d="M14 2v6h6M10 18v-5M10 9.5v.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>' +
      '</svg>',
    investment:
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
      '<path d="M3 21h18M5 17V13M9 17V9m4 8V3m4 18v-6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>' +
      '<path d="M18 3l-4 4-3-2-4 4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
      '</svg>',
    asset:
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
      '<path d="M3 21h18M5 21V10l7-6 7 6v11M9 21v-6h6v6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
      '</svg>',
    savings:
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
      '<circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.5"/>' +
      '<path d="M8 10V7m4-3v3m4 0v3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>' +
      '<circle cx="12" cy="14" r="1.5" stroke="currentColor" stroke-width="1.5"/>' +
      '<path d="M7 17h10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>' +
      '</svg>',
  };

  /** Resolve o logo real ou o mesmo fallback local para qualquer consumidor.
   * @param {string} name @param {string} [accountType] @returns {any} */
  function bankAvatar(name, accountType) {
    var safeName = String(name || '');
    if (BankLogos) {
      var logo = BankLogos.matchLogo(safeName, accountType);
      if (logo) return { img: '/static/' + logo.file, label: logo.label };
    }
    var lower = safeName.toLowerCase();
    var match = BANK_MAP.find(function (b) {
      return b.keys.some(function (k) { return lower.includes(k); });
    });
    return {
      cls: match ? match.cls : 'acct-fb-gen',
      svgType: ACCT_TYPE_SVG[accountType] || ACCT_TYPE_SVG.checking,
    };
  }

  /** HTML do slot de logo; `compact` reduz o mesmo componente na tabela.
   * @param {any} av @param {{compact?: boolean, decorative?: boolean}} [opts]
   * @returns {string} */
  function bankLogoHtml(av, opts) {
    var alt = opts && opts.decorative ? '' : (av.label || message('account.name', 'Conta'));
    var inner = av.img
      ? '<img src="' + esc(av.img) + '" alt="' + esc(alt) + '" width="36" height="36" loading="lazy">'
      : '<div class="acct-fb ' + esc(av.cls) + '">' + av.svgType + '</div>';
    return '<div class="acct-logo' + (opts && opts.compact ? ' acct-logo--sm' : '') + '">' + inner + '</div>';
  }

  /** Célula Conta da linha do Dashboard: logo sempre; nome quando houver área.
   * @param {{accountName?: string|null, accountType?: string|null}} t
   * @returns {string} */
  function txnAccountHtml(t) {
    var name = t.accountName || message('account.name', 'Conta');
    var av = bankAvatar(name, t.accountType || undefined);
    return '<span class="txn-acct" role="img" aria-label="' + esc(message('account.label', 'Conta: ' + name, { name: name })) + '" data-tooltip="' + esc(name) + '">'
      + bankLogoHtml(av, { compact: true, decorative: true })
      + '<span class="txn-acct-name" aria-hidden="true">' + esc(name) + '</span></span>';
  }

  // ─── TRANSAÇÕES ────────────────────────────────────────────────────────────

  var TRANSFER_SVG =
    '<svg width="12" height="12" fill="none" aria-hidden="true"><use href="#icon-transfer"/></svg>';

  /** Badge de categoria: contraparte quando é transferência, nome da categoria
    * quando há, e o vazio (ou o aviso) quando não há. O texto da transferência
    * vive em `.ico-txt`: o Dashboard o esconde em telas estreitas (só o SVG)
    * e o mostra quando o card tem largura — em Transações/Contas o badge não
    * tem esse escopo e o texto sempre aparece.
    * `tooltip` põe o rótulo completo no `data-tooltip` (e o nome acessível
    * quando o texto está em `.ico-txt`), para o estado emoji/SVG-sozinho do
    * Dashboard e do extrato móvel (o tooltip só aparece com o `.ico-txt`
    * oculto — `tooltipRedundant` em web/app.js). Sem a flag o badge não é alvo
    * de tooltip: no desktop o texto nunca é escondido, e um atributo morto
    * criaria tab stop e anúncio duplicado de leitor de tela.
    * @param {{transferAccount?: string|null, categoryName?: string|null, amount: number}} t
    * @param {{warnUncategorized?: boolean, tooltip?: boolean, compactText?: boolean}} [opts]
    *   `compactText` embrulha o texto em `.ico-txt`, o mesmo hook que os
    *   layouts estreitos usam para esconder o nome e deixar só o ícone; o
    *   chamador decide em que largura `.ico-txt` some.
    * @returns {string} */
  function txnCategoryBadge(t, opts) {
    if (TrxModel.isLinkedTransfer(t)) {
      var label = TrxModel.transferLabel(t, context);
      var tip = opts && opts.tooltip
        ? ' role="img" aria-label="' + esc(label) + '" data-tooltip="' + esc(label) + '"'
        : '';
      return '<span class="txn-cat txn-transfer"' + tip + '>' + TRANSFER_SVG
        + '<span class="ico-txt">' + esc(label) + '</span></span>';
    }
    var compact = opts && opts.compactText === true;
    // No modo compacto o texto vive em `.ico-txt` e some no telefone: o
    // tooltip (e o nome acessível) precisa acompanhar o badge.
    var compactTip = opts && opts.tooltip && compact;
    if (t.categoryName) {
      var name = esc(t.categoryName);
      var catTip = compactTip
        ? ' role="img" aria-label="' + name + '" data-tooltip="' + name + '"'
        : '';
      return '<span class="txn-cat"' + catTip + '>'
        + (compact ? '<span class="ico-txt">' + name + '</span>' : name) + '</span>';
    }
    if (opts && opts.warnUncategorized) {
      var warnLabel = esc(message('transaction.uncategorized', 'sem categoria'));
      var warnTip = compactTip
        ? ' role="img" aria-label="' + warnLabel + '" data-tooltip="' + warnLabel + '"'
        : '';
      return '<span class="txn-cat txn-cat--warn"' + warnTip + '>'
        + (compact ? '<span class="ico-txt">' + warnLabel + '</span>' : warnLabel) + '</span>';
    }
    return '<span></span>';
  }

  /** Ícone de categoria: o emoji que prefixa o nome + o nome sem o emoji em
    * `.ico-txt`, com o nome completo no tooltip — que só aparece quando o
    * `.ico-txt` está oculto (emoji sozinho; `tooltipRedundant` em web/app.js).
    * O Dashboard esconde o `.ico-txt` em telas estreitas (só o ícone) e o
    * mostra quando o card tem largura (`@container` em app.css); fora do
    * Dashboard não há esse escopo.
    * Sem emoji, vazio — o chamador decide o fallback (célula vazia).
    * `cls` troca a classe do span (ex.: `sched-ico` no grid do Agendamentos);
    * o markup e o tooltip são os mesmos.
    * @param {string|null|undefined} categoryName
    * @param {string} [cls]
    * @returns {string} */
  function categoryIconHtml(categoryName, cls) {
    var emoji = TrxModel.categoryEmoji(categoryName);
    if (!emoji) return '';
    var text = TrxModel.categoryText(categoryName);
    var txt = text ? '<span class="ico-txt"> ' + esc(text) + '</span>' : '';
    return '<span class="' + (cls || 'cat-ico') + '" role="img"'
      + ' aria-label="' + esc(categoryName) + '"'
      + ' data-tooltip="' + esc(categoryName) + '">' + emoji + txt + '</span>';
  }

  /** Categoria sem emoji: no desktop fica o nome; a inicial só aparece onde o
   * layout estreito a transforma em ícone. O Dashboard esconde o badge inteiro
   * no telefone (letra solta ao lado do logo), mantendo o nome acessível no
   * aria-label e no desktop.
   * @param {string} categoryName @param {string} [cls] @returns {string} */
  function categoryInitialHtml(categoryName, cls) {
    var label = String(categoryName || '').trim();
    if (!label) return '';
    var initial = Array.from(label)[0].toLocaleUpperCase(context ? context.formatLocale : 'pt-BR');
    return '<span class="' + (cls || 'cat-ico') + ' cat-initial" role="img"'
      + ' aria-label="' + esc(label) + '" data-tooltip="' + esc(label) + '">'
      + '<span class="cat-initial-glyph" aria-hidden="true">' + esc(initial) + '</span>'
      + '<span class="ico-txt">' + esc(label) + '</span></span>';
  }

  /** @param {any} t @param {{payeeFallback?: boolean}} [opts] @returns {string} */
  function _rawDescription(t, opts) {
    // `descriptionText` é a nota sem as hashtags nativas (campo `notes` do
    // Actual). Quando ele existe, a tag nunca vaza para o texto da linha.
    if (t.descriptionText !== undefined) {
      if (t.descriptionText) return t.descriptionText;
      if (t.payeeName) return t.payeeName;
      if (t.transferAccount) return message('transaction.transfer', 'Transferência');
      return '—';
    }
    if (t.description) return t.description;
    if (opts && opts.payeeFallback && t.payeeName) return t.payeeName;
    if (t.transferAccount) return message('transaction.transfer', 'Transferência');
    return '—';
  }

  /** Texto principal da linha, na mesma ordem de fallback em Transações e no
   * Dashboard: descrição → favorecido (só onde a tela não tem coluna de
   * favorecido, `payeeFallback`) → rótulo "Transferência" quando é
   * transferência → "—". Transações mostra o favorecido na coluna própria e
   * não o repete aqui.
   * @param {{transferAccount?: string|null, description?: string|null, descriptionText?: string|null, payeeName?: string|null}} t
   * @param {{payeeFallback?: boolean}} [opts]
   * @returns {string} */
  function txnDescription(t, opts) {
    return Fmt.maskDocuments(_rawDescription(t, opts));
  }

  /** Bandeira da moeda só substitui o badge de categoria quando não há
   * categoria nem transferência; é a mesma regra para o badge e para o selo
   * de escopo.
   * @param {*} t
   * @returns {string} */
  function txnFlag(t) {
    if (t.categoryName || TrxModel.isLinkedTransfer(t)) return '';
    return TrxModel.flagForCurrency(TrxModel.currencyOf(t));
  }

  /** Badge de categoria único da linha de transação (Transações e Dashboard):
   * transferência ⇒ badge de contraparte; emoji da categoria; categoria sem
   * emoji ⇒ nome (ou a inicial, com `initial`); sem categoria em moeda com
   * bandeira ⇒ bandeira com o tooltip da conta em dólar; demais ⇒ aviso
   * "sem categoria".
   * @param {*} t
   * @param {{cls?: string, initial?: boolean}} [opts] `cls` é a classe do ícone;
   *   `initial` usa a inicial para categoria sem emoji.
   * @returns {string} */
  function txnLineBadge(t, opts) {
    var cls = (opts && opts.cls) || 'txn-cat';
    var badgeOpts = { warnUncategorized: true, compactText: true, tooltip: true };
    if (TrxModel.isLinkedTransfer(t)) return txnCategoryBadge(t, badgeOpts);
    var icon = categoryIconHtml(t.categoryName, cls);
    if (icon) return icon;
    if (t.categoryName && opts && opts.initial) return categoryInitialHtml(t.categoryName, cls);
    var flag = txnFlag(t);
    if (!flag) return txnCategoryBadge(t, badgeOpts);
    var tip = esc(message('transaction.usdAccount', 'Conta em dólar (USD)'));
    return '<span class="' + cls + '" role="img" aria-label="' + tip + '" data-tooltip="' + tip + '">'
      + flag + '</span>';
  }

  /** Selos de escopo da linha: "fora do orçamento" e, sem bandeira no badge,
   * "USD" (com a bandeira a moeda já está dita).
   * @param {*} t
   * @returns {string} */
  function txnScopeHtml(t) {
    var off = t.offBudget
      ? '<span class="trx-scope trx-scope--off">'
        + esc(message('transaction.offBudget', 'fora do orçamento')) + '</span>'
      : '';
    var usd = TrxModel.currencyOf(t) === 'USD' && !txnFlag(t) ? '<span class="trx-scope">USD</span>' : '';
    return off + usd;
  }

  /** Célula de data de coluna estreita: sempre "dd/MM". De outro ano, a data
   * completa vai no `data-tooltip` — escrita na célula ela invade o vizinho.
   * @param {string|null|undefined} iso @param {string} className
   * @param {string} [mark] marca escrita depois da data, dentro da célula
   * @returns {string} */
  function dateCellHtml(iso, className, mark) {
    var short = iso ? Fmt.fmtDayMonth(iso, { omitYear: true }) : '—';
    var full = iso ? Fmt.fmtDayMonth(iso) : short;
    var tooltip = full === short ? '' : ' data-tooltip="' + esc(full) + '"';
    var extra = mark ? '<span class="txn-future">' + esc(mark) + '</span>' : '';
    return '<span class="' + esc(className) + '"' + tooltip + '>' + esc(short) + extra + '</span>';
  }

  /** Linha canônica de transação com data (Dashboard e Contas). Transações usa
   * a sua própria linha — lá não há coluna de data (as linhas são agrupadas por
   * dia) e o rótulo de conta entra na descrição —, mas o badge e o valor saem
   * daqui do mesmo jeito.
   * @param {{date: string, amount: number, transferAccount?: string|null,
   *          categoryName?: string|null, description?: string|null,
   *          accountName?: string|null, accountType?: string|null}} t
   * @param {{fmt?: (cents: number) => string, showCategory?: boolean,
   *          categoryIcon?: boolean, truncateDesc?: boolean,
   *          showAccount?: boolean}} [opts]
   *   `truncateDesc` veste a descrição com `.trunc` (elipse proposital); quem
   *   escolhe em que largura ela vale é o CSS do consumidor.
   * @returns {string} */
  function txnRowHtml(t, opts) {
    var fmt = (opts && opts.fmt) || Fmt.fmtBRL;
    var cls = TrxModel.rowValueClass(t);
    // showCategory:false imprime a célula vazia, não a remove — .txn-row é um
    // grid de 4 colunas compartilhado com web/contas.js. No Dashboard,
    // showAccount acrescenta a quinta célula entre descrição e categoria.
    // Transferência não é categoria (CLAUDE.md: Xfers é técnico, não uma
    // categoria de despesa) — o badge de contraparte continua aparecendo.
    var linkedTransfer = TrxModel.isLinkedTransfer(t);
    var hideCategory = opts && opts.showCategory === false && !linkedTransfer;
    // `categoryIcon` atende dois contextos: com `showCategory:false`, o
    // Dashboard troca a categoria pelo ícone e mantém a classe histórica
    // `.cat-ico`; com a categoria visível, Contas preserva `.txn-cat` e o CSS
    // mobile esconde apenas `.ico-txt`. Nos dois casos o nome completo fica no
    // tooltip quando a coluna é reduzida ao ícone.
    var useCategoryIcon = opts && opts.categoryIcon === true;
    // Transferência sempre preserva seu badge/direção; uma categoria técnica
    // eventualmente presente na linha não pode tomar o lugar da contraparte.
    var iconCell = useCategoryIcon && !linkedTransfer
      ? categoryIconHtml(t.categoryName, hideCategory ? undefined : 'txn-cat')
      : '';
    if (!iconCell && useCategoryIcon && !hideCategory && t.categoryName && !linkedTransfer) {
      iconCell = categoryInitialHtml(t.categoryName, 'txn-cat');
    }
    var catCell = iconCell || (hideCategory
      ? '<span class="txn-cat"></span>'
      : txnCategoryBadge(t, { tooltip: opts && opts.categoryIcon === true }));
    // Parcela de cartão já lançada com data à frente: ela existe no orçamento,
    // mas não aconteceu. Sem a marca, a lista abre por uma data futura sem nada
    // dizendo que aquilo ainda não saiu da conta.
    var future = Fmt.isFutureDate(t.date);
    var showAccount = opts && opts.showAccount === true;
    // A marca mora na CÉLULA DA DATA, abaixo dela: presa à descrição ela
    // flutuava no meio da linha, longe da data que a explica. Na célula (42px) o
    // chip de 11px desce sozinho para a segunda linha; com folga fica ao lado.
    var dateCell = dateCellHtml(t.date, 'txn-date', future ? message('transaction.future', 'futura') : '');
    return '<div class="txn-row' + (showAccount ? ' txn-row--account' : '') + '">'
      + dateCell
      + '<span class="txn-desc"><span class="txn-desc-text'
      + (opts && opts.truncateDesc ? ' trunc' : '') + '">' + esc(txnDescription(t)) + '</span>'
      + installmentChipHtml(t) + '</span>'
      // Conta e categoria ficam num grupo: no desktop ele é `display: contents`
      // (as duas continuam células do grid, na mesma ordem); no telefone vira a
      // segunda linha textual da transação.
      + '<span class="txn-meta">'
      + (showAccount ? txnAccountHtml(t) : '')
      + catCell
      + '</span>'
      + '<span class="txn-val prv ' + cls + '">'
      + Fmt.fmtSigned(t.amount, { plus: true, fmt: fmt }) + '</span>'
      + '</div>';
  }

  /** Chip abre detalhes por toque ou teclado, sem depender de hover. Onde a
   * linha não edita (Projeção), o painel não promete edição conjunta. */
  function installmentChipHtml(transaction, opts) {
    if (!transaction.installment) return '';
    var view = TrxModel.installmentView(transaction.installment, undefined,
      transaction.currency || (Fmt.isUSDAccount(transaction.accountName) ? 'USD' : 'BRL'));
    var rows = view.transactions.map(function (row) {
      return '<li><span>' + esc(row.chip) + ' · ' + esc(row.date) + '</span>'
        + '<span class="prv num">' + esc(row.amount) + '</span></li>';
    }).join('');
    var owner = transaction.id || transaction.scheduleId;
    var keep = owner ? ' data-keep="installment:' + esc(owner + ':' + (transaction.date || '')) + '"' : '';
    return '<details class="txn-installment" name="txn-installment"' + keep + '><summary aria-label="' + esc(view.label) + '" data-tooltip="' + esc(view.label) + '">'
      + '<span class="chip chip--sm txn-installment-chip">' + esc(view.chip) + '</span></summary><div class="txn-installment-panel">'
      + '<strong>' + esc(view.label) + '</strong>'
      + (view.purchaseDate ? '<p>' + esc(view.purchaseDate) + '</p>' : '')
      + (view.total ? '<p class="prv">' + esc(view.total) + '</p>' : '')
      + (view.bill ? '<p>' + esc(view.bill) + '</p>' : '')
      + '<p>' + esc(view.coverage) + '</p><ul>' + rows + '</ul>'
      + (opts && opts.readOnly ? '' : '<p>' + esc(view.editHint) + '</p>') + '</div></details>';
  }

  // ─── AGENDAMENTOS ──────────────────────────────────────────────────────────

  /** Severidade de atraso: mesma régua do card "Atrasados" do e-mail (>7d =
   * crítico/vermelho, ≤7d = atenção/âmbar).
   * @param {number|undefined} daysLate
   * @returns {{cls: 'pill--warn'|'pill--bad', label: string}} */
  function lateSeverity(daysLate) {
    var d = daysLate || 0;
    return {
      cls: d > 7 ? 'pill--bad' : 'pill--warn',
      label: message('schedule.days', d === 1 ? '1 dia' : d + ' dias', { count: d, value: context ? context.number(d) : d }),
    };
  }

  /** Badge de estado de um agendamento: atraso, pago ou pendente. `cls` troca
   * só a pele — a lista do Dashboard usa `.sched-label`; a REGRA de estado é uma só.
   * @param {{status?: string, daysLate?: number}} s
   * @param {{cls?: string}} [opts]
   * @returns {string} */
  function schedStatusBadge(s, opts) {
    var cls = (opts && opts.cls) || 'sched-label';
    if (s.daysLate != null) {
      var sev = lateSeverity(s.daysLate);
      return '<span class="' + cls + ' ' + sev.cls + '">' + esc(sev.label) + '</span>';
    }
    if (s.status === 'paid') return '<span class="sched-label sched-label--paid">' + esc(message('schedule.paid', 'pago')) + '</span>';
    if (s.status === 'pending') return '<span class="sched-label sched-label--pending">' + esc(message('schedule.pending', 'pendente')) + '</span>';
    return '';
  }

  // ─── ESTADOS VAZIOS ────────────────────────────────────────────────────────

  /** Select compacto: o texto da opção escolhida fica à vista num `span`, no
   * tamanho do conteúdo em volta, e o `<select>` nativo cobre a caixa inteira,
   * invisível. O Safari do iOS dá zoom ao focar campo com fonte abaixo de 16px;
   * aqui quem recebe o foco é o select, que mantém os 16px de `select.sel`, e o
   * que se lê não fica desproporcional. O texto acompanha a escolha pelo
   * ouvinte de `change` em web/app.js.
   * @param {string} selectHtml o `<select class="sel">` completo
   * @param {string} label texto da opção escolhida @returns {string} */
  function compactSelect(selectHtml, label) {
    return '<span class="sel-wrap"><span class="sel-text" aria-hidden="true">' + esc(label)
      + '</span>' + selectHtml + '</span>';
  }

  /** Placeholder explícito de "sem dado" — use em vez de limpar o innerHTML de
   * uma seção, para ela nunca sumir em silêncio. Com `plain`, o vazio substitui
   * o conteúdo de um card que já existe e não desenha uma segunda superfície.
   * @param {string} [msg] @param {{plain?: boolean}} [options] @returns {string} */
  function emptyState(msg, options) {
    var plain = !!(options && options.plain);
    return '<div class="' + (plain ? 'empty' : 'card empty') + '">'
      + esc(msg || message('states.noDataSentence', 'Sem dados.')) + '</div>';
  }

  /** Cartão de offline-sem-cache. @param {string} [msg]
   * @param {import('../lib/i18n-shared.js').LocaleContext} [context] @returns {string} */
  function offlineEmptyState(msg, context) {
    context = context || localeContext;
    var text = msg || (context ? context.t('offline.noCache') : 'Esta tela não tem dados em cache. '
      + 'Navegue pelas seções enquanto estiver online para disponibilizá-las sem conexão.');
    return '<div class="card" style="margin:24px auto;max-width:420px;text-align:center">'
      + '<p style="font-size:var(--type-control-lg);margin:0 0 8px;color:var(--amber)">📡 '
      + esc(context ? context.t('offline.heading') : 'Sem conexão') + '</p>'
      + '<p style="color:var(--muted);font-size:var(--type-body);margin:0;line-height:var(--lh-relaxed)">'
      + esc(text) + '</p></div>';
  }

  // ─── GRÁFICOS ──────────────────────────────────────────────────────────────

  /** Legenda HTML de gráfico (`.rpt-legend`) — o padrão dataviz proíbe a
   * legenda nativa do Chart.js e exige que o swatch espelhe a série. Item com
   * `color` vira ponto; `dash` vira traço tracejado; `faded` espelha um mark
   * esbatido (a mesma opacidade do mark, senão a legenda deixa de espelhar a
   * série); `hatch` espelha um mark hachurado (fonte, não uso, na composição do
   * Plano); sem `color`, texto puro (nota de rodapé, ex.: "* mês parcial").
   * Itens falsy são ignorados, para o chamador poder usar `cond && {...}`.
   *
   * `value` transforma a legenda em decomposição: rótulo em cima, valor embaixo
   * (`stacked`). É o que o padrão dataviz pede como relief quando a barra sozinha
   * não permite ler a parcela — sem ele o Plano tinha uma legenda própria, sem
   * swatch, ao lado da legenda canônica do gráfico logo abaixo, na mesma tela.
   * @param {Array<{label: string, color?: string, dash?: boolean, faded?: boolean,
   *   hatch?: boolean, value?: string, tooltip?: string}|false|null|undefined>} items
   * @param {{stacked?: boolean}} [opts]
   * @returns {string} */
  function legendHtml(items, opts) {
    /** @type {Array<{label: string, color?: string, dash?: boolean, faded?: boolean,
     *   hatch?: boolean, value?: string, tooltip?: string}>} */
    var visible = [];
    (items || []).forEach(function (item) { if (item) visible.push(item); });
    var stacked = !!(opts && opts.stacked);
    return visible.map(function (item) {
      var swatch = '';
      if (item.dash) {
        swatch = '<span class="tl-leg-sw tl-leg-sw--dash" style="border-top-color:'
          + esc(item.color || 'var(--muted)') + '"></span>';
      } else if (item.color) {
        // A hachura veste a MESMA cor da entidade: textura diz a direção, cor
        // diz quem é. Trocar a cor faria a parcela mudar de identidade entre a
        // barra e o gráfico de histórico logo abaixo.
        swatch = '<span class="rpt-dot' + (item.hatch ? ' rpt-dot--hatch' : '')
          + '" style="' + (item.hatch ? '--sw:' : 'background:') + esc(item.color)
          + (item.faded ? ';opacity:.38' : '') + '"></span>';
      }
      return '<span class="rpt-leg' + (stacked ? ' rpt-leg--stacked' : '') + '"'
        + (item.tooltip ? ' data-tooltip="' + esc(item.tooltip) + '"' : '') + '>'
        + swatch + '<span class="rpt-leg-lbl">' + esc(item.label) + '</span>'
        + (item.value ? '<span class="rpt-leg-val">' + esc(item.value) + '</span>' : '')
        + '</span>';
    }).join('');
  }

  var INFO_SVG = '<svg width="12" height="12" fill="none" aria-hidden="true"><use href="#icon-info"/></svg>';

  /** Ícone de referência (citação ou explicação) no cabeçalho de um card ou na
   * linha de um formulário.
   * role="img": aria-label é proibido em <span> sem role (axe aria-prohibited-attr).
   * `label` existe porque a Configuração emite dezenas destes numa página só: com
   * o nome fixo, um leitor de tela recita "Referência" a cada campo sem nunca
   * dizer de qual campo se trata.
   * @param {string} text @param {string} [label] @returns {string} */
  function infoIcon(text, label) {
    return '<span class="rpt-info" role="img" data-tooltip="' + esc(text)
      + '" aria-label="' + esc(label || message('states.reference', 'Referência')) + '">' + INFO_SVG + '</span>';
  }

  /** Descrição textual da série para leitor de tela — o gráfico é `<canvas>`,
   * então sem isto o dado não existe fora do pixel. `value` nulo vira
   * "sem dados", que é diferente de zero.
   * @param {string} title @param {Array<{label: string, value: string|null}>} rows
   * @returns {string} */
  function chartSummary(title, rows) {
    var description = (rows || []).map(function (row) {
      return esc(row.label) + ' ' + esc(row.value == null ? message('states.noData', 'sem dados') : row.value);
    }).join('; ');
    return '<p class="sr-only chart-summary">' + esc(title) + ': '
      + (description || esc(message('states.noData', 'sem dados'))) + '.</p>';
  }

  /** Cabeçalho `.rpt-hd` — título com tooltip de cálculo + ícone de referência.
   * `titleHtml` (já escapado) permite título com mais de uma leitura; sem ele,
   * o texto simples de `title`. `headingAside` é HTML já escapado no canto
   * direito do cabeçalho (o alternador de vistas de um card). */
  function _rptHead(o) {
    var tag = o.headingLevel === 2 ? 'h2' : 'span';
    return '<div class="rpt-hd"><' + tag + ' class="rpt-title"'
      + (o.tooltip ? ' data-tooltip="' + esc(o.tooltip) + '"' : '') + '>'
      + (o.titleHtml || esc(o.title)) + '</' + tag + '>' + (o.info ? infoIcon(o.info) : '')
      + (o.headingAside ? '<div class="rpt-hd-aside">' + o.headingAside + '</div>' : '')
      + '</div>';
  }

  /** Cabeçalho de card com o eyebrow `.rpt-title`, sem filete (o `.sec-title`
   * leva um). `aside` é HTML já escapado, como o contador do card de Atenção.
   * `o.className` distingue o título quando o card tem mais de um `h2`;
   * `o.ariaLabel` mantém o contexto que o texto visível dispensou.
   * `o.info` (texto já traduzido) põe o ⓘ de explicação logo após o título,
   * dentro do mesmo `h2`: assim ele acompanha o título na troca de abas e não
   * entra na distribuição do `.dash-card-hd`. `o.infoLabel` é o nome acessível
   * do ícone (sem ele, o padrão "Referência" do `infoIcon`).
   * @param {string} title @param {string} [aside]
   * @param {{className?: string, ariaLabel?: string, info?: string, infoLabel?: string}} [o] @returns {string} */
  function cardHeading(title, aside, o = {}) {
    return '<div class="dash-card-hd"><h2 class="rpt-title'
      + (o.className ? ' ' + o.className : '')
      + '"' + (o.ariaLabel ? ' aria-label="' + esc(o.ariaLabel) + '"' : '') + '>'
      + esc(title) + (o.info ? infoIcon(o.info, o.infoLabel) : '') + '</h2>' + (aside || '') + '</div>';
  }

  /**
   * Card canônico de gráfico (`.card.rpt-card`). Estrutura imposta pelo padrão
   * dataviz do CLAUDE.md: o canvas fica SOZINHO dentro do `.chart-card` —
   * conteúdo extra no mesmo container dispara o loop de resize do Chart.js
   * (`maintainAspectRatio:false`) e o canvas cresce sem limite. Por isso chips e
   * legenda ficam fora dele, e o resumo textual é `sr-only`.
   *
   * `canvasId` monta o canvas; `body` monta markup arbitrário no lugar dele
   * (cards de tabela, como "Orçado vs Realizado"). Um ou outro.
   *
   * @param {{title: string, titleHtml?: string, headingAside?: string, tooltip?: string,
   *          info?: string, headingLevel?: 2, canvasId?: string, ariaLabel?: string,
   *          summary?: Array<{label: string, value: string|null}>,
   *          chips?: string, legend?: Array<any>, after?: string, body?: string, id?: string,
   *          className?: string, attrs?: string}} o
   * @returns {string}
   */
  function chartCard(o) {
    var inner = '';
    if (o.canvasId) {
      // aria-label repetido aqui de propósito: este innerHTML RECRIA o canvas, e
      // o atributo escrito no partial se perde no primeiro render.
      inner = '<div class="chart-card" style="padding-bottom:0">'
        + '<canvas id="' + esc(o.canvasId) + '" role="img" aria-label="'
        + esc(o.ariaLabel || o.title) + '"></canvas>'
        + (o.summary ? chartSummary(o.title, o.summary) : '')
        + '</div>';
    } else if (o.body) {
      inner = o.body;
    }
    return '<div class="card rpt-card' + (o.className ? ' ' + esc(o.className) : '') + '"' + (o.id ? ' id="' + esc(o.id) + '"' : '')
      + (o.attrs || '') + '>'
      + _rptHead(o)
      + (o.chips ? '<div class="rpt-chips">' + o.chips + '</div>' : '')
      + inner
      + (o.after || '')
      + (o.legend && o.legend.length ? '<div class="rpt-legend">' + legendHtml(o.legend) + '</div>' : '')
      + '</div>';
  }

  /** Mesmo card, sem série: mantém o título no lugar para a seção não sumir da
   * grade quando falta dado. `state` marca carregando/erro para o QA visual.
   * @param {{title: string, tooltip?: string, info?: string, headingLevel?: 2, msg?: string, state?: string}} o
   * @returns {string} */
  function chartCardEmpty(o) {
    return '<div class="card rpt-card"' + (o.state ? ' data-history-state="' + esc(o.state) + '"' : '') + '>'
      + _rptHead(o) + emptyState(o.msg) + '</div>';
  }

  // ─── GRADE MÊS A MÊS ───────────────────────────────────────────────────────
  //
  // Markup e formatação da grade mês a mês, emitida por DUAS
  // páginas: Projeção (futuro, com what-if) e Relatórios (realizado). Cada
  // página decide QUAIS linhas existem; nenhuma decide como um número é
  // escrito — é a lei "Página não formata".

  /** Reais inteiros SEM símbolo, só nesta grade ("11.850", "742"). Com 12
   * colunas o valor cheio ("R$ 11.850,00" mede 88px) não cabe, e o "R$" vai no
   * cabeçalho. Era compacto ("11,9 mil" ao lado de "742,00" e "1,05 mil" na
   * mesma coluna): duas unidades implícitas e 0–2 casas, que o tabular-nums
   * não alinha — a grade existe para comparar mês a mês na vertical (T9 da
   * revisão de design de 09/2026). O valor exato fica no tooltip da célula.
   * @param {number} cents @returns {string} */
  function gradeVal(cents) {
    return Fmt.fmtReaisInteiros(cents);
  }

  /** Algum mês tem valor na precisão exibida pela grade?
   * @param {Array<number|null>|undefined} cells */
  function gradeHasValue(cells) {
    return (cells || []).some(function (v) { return v != null && v !== 0 && gradeVal(v) !== '0'; });
  }

  /** @param {string} tone @returns {string} */
  function _toneSuffix(tone) { return tone ? ' ' + tone : ''; }

  /** Uma célula de valor.
   * `kind` decide o SINAL, e é por isso que existe: 'plain' imprime magnitude
   * (despesa, que já é positiva por convenção do domínio), 'signed' imprime
   * `+`/`−` sempre (aporte × resgate — sem isso um resgate de R$ 800 sai
   * idêntico a um aporte de R$ 800), 'balance' imprime só o `−` (saldo, onde o
   * `+` seria ruído). Nunca Math.abs sem passar por aqui.
   * @param {number|null} v
   * @param {string} kind
   * @param {string} extraCls
   * @param {string|null} [tip]
   * @returns {string} */
  function gradeCellHtml(v, kind, extraCls, tip) {
    var cls = 'grade-td prv' + (extraCls ? ' ' + extraCls : '');
    if (v == null) return '<div class="' + cls + '" role="cell"'
      + (tip != null ? ' data-tooltip="' + esc(tip) + '"' : '') + '>—</div>';
    var sign = '';
    if (kind === 'signed') {
      cls += _toneSuffix(TrxModel.signedValueClass(v));
      sign = v >= 0 ? '+' : '−';
    } else if (kind === 'transfer') {
      // Transferência mostra o sentido, sem cor de ganho ou gasto.
      sign = v >= 0 ? '+' : '−';
    } else if (kind === 'balance') {
      cls += _toneSuffix(TrxModel.signedValueClass(v));
      sign = v < 0 ? '−' : '';
    } else if (kind === 'gap') {
      // Gap positivo é risco de financiamento; gap negativo é capacidade
      // sobrando. A semântica é oposta à de saldo, por isso não reutiliza
      // `signed` sem nomear a regra.
      cls += _toneSuffix(TrxModel.signedValueClass(v, { kind: 'gap' }));
      sign = v > 0 ? '+' : v < 0 ? '−' : '';
    } else if (v < 0) {
      // 'plain' imprime magnitude — despesa é positiva por convenção do
      // domínio —, mas magnitude não pode virar mentira: valor negativo
      // (categoria com reembolso líquido) sai com o menos canônico, sem as
      // classes de cor, que são o que distingue 'balance' daqui.
      sign = '−';
    }
    var tooltip = tip != null ? tip : sign + Fmt.fmtBRL(v);
    var text = gradeVal(v);
    // Centavos que arredondam para zero não levam sinal: "−0" não é número. Nem
    // cor: verde sem o "+" ao lado é cor sem codificação secundária.
    if (text === '0') {
      sign = '';
      cls = cls.replace(/ val-(pos|neg)$/, '');
    }
    return '<div class="' + cls + '" role="cell" data-tooltip="' + esc(tooltip) + '">'
      + sign + text + '</div>';
  }

  /** As células que entram em Acumulado e Média: as da janela (`from` em
   * diante), sem os `null`. A Projeção exclui o mês em curso passando `from`;
   * mês sem dado fica fora da soma e do divisor, nunca vira zero.
   * @param {Array<number|null>|null|undefined} cells
   * @param {number} [from]
   * @returns {number[]} */
  function gradeWindowVals(cells, from) {
    var start = from || 0;
    return /** @type {number[]} */ ((cells || []).slice(start).filter(function (v) { return v != null; }));
  }

  /** Soma do período em centavos inteiros. Quando algum mês da janela ficou de
   * fora (ou há mais de um mês), o tooltip diz quantos meses entraram — a base
   * Orçado costuma não ter o último. `N === 1` e janela inteira usa o tooltip
   * default do valor, como a Média.
   * @param {Array<number|null>} cells
   * @param {string} kind
   * @param {string} extraCls
   * @param {number} [from]
   * @returns {string} */
  function gradeSumCell(cells, kind, extraCls, from) {
    var start = from || 0;
    var esperados = Math.max(0, (cells || []).length - start);
    var vals = gradeWindowVals(cells, start);
    if (!vals.length) return gradeCellHtml(null, kind, extraCls);
    var sum = 0;
    vals.forEach(function (v) { sum += v; });
    var amount = Fmt.fmtSigned(sum, { plus: sum > 0 && (kind === 'signed' || kind === 'transfer' || kind === 'gap') });
    var tip = vals.length > 1 || vals.length < esperados
      ? message('grade.sum', 'soma de ' + vals.length + ' meses: ' + amount, { count: vals.length, amount: amount })
      : null;
    return gradeCellHtml(sum, kind, extraCls, tip);
  }

  /** Célula da coluna Média: média das células da linha, com as mesmas regras
   * de sinal/cor da linha (passa pelo MESMO `gradeCellHtml`). `null` (mês sem
   * dado) fica fora da soma E do divisor — mês anterior ao início do orçamento
   * não pode diluir a média. O resultado arredonda para centavos inteiros: o
   * app guarda dinheiro em centavos inteiros, e média fracionária imprimiria
   * centavo fantasma. `N === 1` não ganha o prefixo "média de N meses": o
   * valor é literalmente o do único mês, e o tooltip default já diz isso.
   * @param {Array<number|null>} cells
   * @param {string} kind
   * @param {string} extraCls
   * @param {number} [fixed] média já calculada, para as partes somarem a da linha de cima
   * @param {number} [from]
   * @returns {string} */
  function gradeAvgCell(cells, kind, extraCls, fixed, from) {
    var start = from || 0;
    var vals = gradeWindowVals(cells, start);
    if (!vals.length) return gradeCellHtml(null, kind, extraCls);
    var sum = 0;
    vals.forEach(function (v) { sum += v; });
    var avg = fixed == null || start ? Math.round(sum / vals.length) : fixed;
    var tip = vals.length > 1
      ? message('grade.average', 'média de ' + vals.length + ' meses: ' + Fmt.fmtSigned(avg), { count: vals.length, amount: Fmt.fmtSigned(avg) })
      : null;
    return gradeCellHtml(avg, kind, extraCls, tip);
  }

  /** @param {any} row @param {{label: string}|null} [total]
   * @param {{label: string}|null} [avg] @param {number} [from] @returns {string} */
  function gradeCells(row, total, avg, from) {
    var kind = row.kind || 'plain';
    var tips = row.cellTips || [];
    var cells = /** @type {Array<number|null>} */ (row.cells || []);
    var html = cells.map(function (v, i) {
      return gradeCellHtml(v, kind, row.cellCls || '', tips[i] == null ? null : tips[i]);
    }).join('');
    var totalCls = ((row.cellCls || '') + ' grade-col-total').trim();
    var avgCls = ((row.cellCls || '') + ' grade-col-avg').trim();
    if (total && row.cells) {
      if (row.noSum || row.noAverage) {
        var balanceTip = row.noSum && !row.noAverage
          ? message('grade.balanceSum', 'Somar saldos mês a mês contaria o mesmo dinheiro mais de uma vez.')
          : null;
        html += gradeCellHtml(null, kind, esc(totalCls), balanceTip);
      } else {
        html += gradeSumCell(cells, kind, esc(totalCls), from);
      }
    }
    if (avg && row.cells) html += gradeAvgCell(row.noAverage ? [] : row.cells, kind,
      esc(avgCls), row.avg, from);
    return html;
  }

  /** Selo de origem: o dado vem do holerite. O texto identifica; a cor só reforça.
   * @returns {string} */
  function payslipBadge() {
    return '<span class="pill pill--sm pill--action payslip-badge">'
      + esc(message('payslip.badge', 'Holerite')) + '</span>';
  }

  /** O nome vai dentro de `.trunc` porque o toggle é `display:flex`, e texto
   * solto num container flex vira item flex anônimo, a que `text-overflow` não
   * se aplica — cortaria sem reticências.
   * @param {any} row @returns {string} */
  function gradeLabelHtml(row) {
    var tip = row.tooltip ? ' data-tooltip="' + esc(row.tooltip) + '"' : '';
    if (row.toggle) {
      // O toggle de categoria carrega `aria-pressed` (estado de dado), que não é
      // permitido num papel de célula (`rowheader`/`cell`). Por isso a célula é
      // o invólucro transparente e o controle segue um botão nativo. `display:
      // contents` mantém o botão como item da grade, sem coluna extra.
      return '<div role="rowheader" style="display:contents">'
        + '<button type="button" class="grade-lbl grade-c-lbl grade-cat-tog"'
        + ' data-cat-id="' + esc(row.toggle.id) + '"'
        + ' aria-pressed="' + (row.toggle.off ? 'true' : 'false') + '"' + tip + '>'
        + esc(row.label) + '</button></div>';
    }
    return '<div class="grade-lbl' + (row.labelCls ? ' ' + row.labelCls : '')
      + '" role="rowheader"' + tip + '>'
      + esc(row.label) + (row.payslip ? ' ' + payslipBadge() : '') + '</div>';
  }

  /** `containerCls`/`rowCls` on a `group` row override the default
   * `grade-grp`/`grade-row buck` (bucket level) or `grade-subgrp`/`grade-row
   * grade-sub` (group level) classes — needed by the Receita block, whose
   * head row is styled `grade-row--bold grade-row--income` inside a
   * `grade-income` container rather than the generic bucket look. `total`/`avg`
   * (opt-in) anexam as colunas Acumulado e Média ao fim de cada linha que tem
   * células. `dobra` (opt-in) faz o aparelho lembrar cada grupo aberto ou fechado, com a
   * chave `<prefix>.<row.key>`; `abertos` diz quais nascem abertos sem escolha salva.
   * @param {any} row @param {{label: string}|null} [total]
   * @param {{label: string}|null} [avg]
   * @param {{prefix: string, abertos: Record<string, boolean>}|null} [dobra]
   * @param {number} [from] @returns {string} */
  function gradeRowHtml(row, total, avg, dobra, from) {
    if (row.type === 'section') {
      // O texto vai num span porque a CÉLULA não pode ser a coluna fixa: ela
      // ocupa `grid-column: 1 / -1`, então fixá-la em `left:0` não a moveria —
      // ela já é tão larga quanto a grade. Quem gruda é o span de dentro.
      return '<div class="grade-row grade-row--section" role="row">'
        + '<div class="grade-lbl" role="rowheader"><span class="grade-section-txt">'
        + esc(row.label) + '</span></div></div>';
    }
    if (row.type === 'group') {
      var isBucket = row.level === 'bucket';
      var container = (isBucket ? 'grade-grp' : 'grade-subgrp') + (row.containerCls ? ' ' + row.containerCls : '');
      var rowCls = row.rowCls || (isBucket ? 'grade-row buck' : 'grade-row grade-sub');
      var lblCls = isBucket
        ? 'grade-lbl grade-lbl--toggle'
        : 'grade-lbl grade-g-lbl grade-lbl--gtoggle';
      var tip = row.tooltip ? ' data-tooltip="' + esc(row.tooltip) + '"' : '';
      var origem = row.payslip ? ' grade-row--payroll' : '';
      var fold = dobra
        ? ' data-dobra="' + esc(dobra.prefix + '.' + row.key) + '" data-dobra-padrao="'
          + (dobra.abertos[row.key] ? 'aberto' : 'fechado') + '"'
        : '';
      if (dobra && row.legacyKey && row.legacyKey !== row.key) {
        fold += ' data-dobra-legado="' + esc(dobra.prefix + '.' + row.legacyKey) + '"';
      }
      // A CÉLULA é o `rowheader` e continua filha direta da linha (o invólucro
      // `display:contents` tirava `.grade-row > .grade-lbl` do DOM e quebrava a
      // marca dos pilares). Dentro dela vai um botão nativo: `aria-expanded` e
      // `tabindex` na célula não expõem o controle na navegação por botões do
      // leitor de tela. O botão fica com `tabindex="-1"` para não virar um
      // segundo ponto de tabulação — o foco e o teclado seguem na célula, e o
      // estado do botão é espelhado junto com o da célula.
      var head = '<div class="' + rowCls + origem + '" role="row">'
        + '<div class="' + lblCls + '" role="rowheader" tabindex="0" aria-expanded="false"' + tip + fold + '>'
        + '<button type="button" class="grade-lbl-btn" tabindex="-1" aria-expanded="false" data-expanded-mirror>'
        + '<svg class="chev" aria-hidden="true"><use href="#chev-icon"/></svg>'
        + '<span class="trunc">' + esc(row.label)
        + (row.payslip ? ' ' + payslipBadge() : '') + '</span></button></div>'
        + gradeCells(row, total, avg, from) + '</div>';
      // Closure, não `.map(gradeRowHtml)`: o map passaria o índice do array
      // como `avg`, e a linha 2 em diante ganharia coluna de média à toa.
      // Bucket vira `rowgroup`; o subgrupo é transparente (`presentation`),
      // porque um rowgroup dentro de outro seria estrutura inválida.
      return '<div class="' + container + '" role="' + (isBucket ? 'rowgroup' : 'presentation') + '"'
        + ' data-grp="' + esc(row.key) + '"' + (dobra ? ' data-dobra-container' : '') + '>'
        + head + (/** @type {object[]} */ (row.children || [])).map(function (c) { return gradeRowHtml(c, total, avg, dobra, from); }).join('') + '</div>';
    }
    return '<div class="' + (row.rowCls ? row.rowCls : 'grade-row')
      + (row.payslip ? ' grade-row--payroll' : '') + '" role="row">'
      + gradeLabelHtml(row) + gradeCells(row, total, avg, from) + '</div>';
  }

  /** Cabeçalho de coluna, com a nota opcional na segunda linha.
   * @param {string} label @param {string|null|undefined} note
   * @param {string} [cls] @returns {string} */
  function gradeThHtml(label, note, cls) {
    return '<div class="grade-th' + (cls ? ' ' + cls : '') + '" role="columnheader">' + esc(label)
      + (note ? ' <span class="grade-th-note">' + esc(note) + '</span>' : '') + '</div>';
  }

  /** Grade mês a mês. `labelVar` é a custom property que dimensiona a coluna de
   * rótulo (`--grade-lbl`); o track precisa acompanhá-la, senão o nome é
   * pintado por cima da primeira coluna de valores. `total` e `avg` (opt-in)
   * acrescentam Acumulado e Média ao fim, nesta ordem — sem eles a saída é a
   * de sempre. `from` (opt-in) é o índice do primeiro mês que entra nas duas:
   * a Projeção deixa o mês em curso fora; o padrão soma tudo.
   * @param {{columns: string[], labelHead: string, labelVar: string, rows: any[],
   *   total?: {label: string, note?: string}, avg?: {label: string, note?: string},
   *   from?: number, dobra?: {prefix: string, abertos: Record<string, boolean>},
   *   columnNotes?: Record<number, string>}} spec  `columnNotes`: segunda linha do
   *   cabeçalho, por índice de coluna
   * @returns {string} */
  function gradeTable(spec) {
    var cols = spec.columns || [];
    var total = spec.total || null;
    var avg = spec.avg || null;
    var from = spec.from || 0;
    var dobra = spec.dobra || null;
    var notes = spec.columnNotes || {};
    var hdr = cols.map(function (c, i) { return gradeThHtml(c, notes[i] || null); }).join('')
      + (total ? gradeThHtml(total.label, total.note, 'grade-col-total') : '')
      + (avg ? gradeThHtml(avg.label, avg.note, 'grade-col-avg') : '');
    var extra = (total ? 1 : 0) + (avg ? 1 : 0);
    return '<div class="grade" role="table" style="grid-template-columns: var(' + spec.labelVar
      + ') repeat(' + (cols.length + extra) + ', minmax(56px, auto))">'
      + '<div class="grade-row grade-row--hdr" role="row"><div class="grade-lbl" role="columnheader">'
      + esc(spec.labelHead) + ' · R$</div>' + hdr + '</div>'
      + (spec.rows || []).map(function (r) { return gradeRowHtml(r, total, avg, dobra, from); }).join('')
      + '</div>';
  }

  /** Partes da receita nos selos das grades mês a mês, na ordem dos pilares.
   * Com Outros e Não alocado, a lista é uma partição da receita. */
  var GRADE_ALLOC_PARTS = [
    { key: 'fixos', label: Fmt.pillarLabel('fixos') },
    { key: 'guilt', label: Fmt.pillarLabel('guilt') },
    { key: 'res', label: Fmt.pillarLabel('res') },
    { key: 'inv', label: Fmt.pillarLabel('inv') },
    { key: 'outros', label: message('grade.other', 'Outros') },
    { key: 'livre', label: message('grade.unallocated', 'Não alocado') },
  ];

  /** Selos do cabeçalho das grades de Relatórios e Projeção: quanto da receita
   * do período cada parte levou. As seis partes somam 100% (a menos do
   * arredondamento); Não alocado sai negativo quando o destinado passa da
   * receita. Mês sem receita (lacuna) fica fora de numerador e denominador.
   * @param {Array<number|null>} receita
   * @param {Record<string, Array<number|null>|undefined>} series  por chave de GRADE_ALLOC_PARTS
   * @param {{livreLabel?: string, note?: string}} [opts]  nome da última parte quando a página a
   *   chama de outra forma; `note` diz no tooltip que período a parte soma
   * @returns {string} */
  function gradeAllocHtml(receita, series, opts) {
    return '<div class="grade-alloc" role="group" aria-label="' + esc(message('grade.incomeShare', 'Parte da receita no período')) + '">'
      + GRADE_ALLOC_PARTS.map(function (part) {
        var values = series[part.key] || [];
        var amount = 0, income = 0;
        receita.forEach(function (r, i) {
          if (r == null) return;
          amount += values[i] || 0;
          income += r;
        });
        var share = Fmt.pct(amount, income);
        return '<span class="grade-alloc-item grade-alloc-item--' + part.key + '"'
          + ' data-tooltip="' + esc(message('grade.incomeShareTip', share + '% da receita no período', { percent: Fmt.fmtPercent(share / 100) })
            + (opts && opts.note ? ' · ' + opts.note : '')) + '">'
          + '<span class="grade-alloc-dot" aria-hidden="true"></span>'
          + esc(part.key === 'livre' && opts && opts.livreLabel ? opts.livreLabel : part.label)
          + ' <strong>' + share + '%</strong></span>';
      }).join('') + '</div>';
  }

  /** Tooltip da célula de pilar nas grades mês a mês. Fixos, Gasto livre e
   * Outros dividem pelo Total de despesas; Reserva e Investimentos, pela
   * receita do mês — aporte sobre despesa não tem leitura. Valor e base vêm
   * ANTES do percentual; o que fica fora do cenário e o saldo da Reserva são
   * linhas próprias (notas e resultado).
   * @param {string} key  fixos · guilt · outros · res · inv
   * @param {number|null} value
   * @param {{label: string, despesa: number|null, receita: number|null}} month
   * @param {{notes?: string[], reserve?: boolean, reservaSaldo?: number|null}} [extra]
   * @returns {string|null} */
  function gradeShareTip(key, value, month, extra) {
    if (value == null) return null;
    var aporte = key === 'inv' || key === 'res';
    var base = aporte ? month.receita : month.despesa;
    var kind = message(aporte ? 'grade.shareIncome' : 'grade.shareExpense', aporte ? 'receita' : 'despesa');
    var notes = ((extra && extra.notes) || []).slice();
    var result = [];
    if (base != null && base > 0) {
      result.push(message('grade.shareResult', Fmt.fmtPercent(Fmt.pct(value, base) / 100) + ' da ' + kind + ' de ' + month.label, {
        percent: Fmt.fmtPercent(Fmt.pct(value, base) / 100), kind: kind, month: month.label,
      }));
    } else {
      notes.unshift(message(base == null ? 'grade.shareBaseUnavailable' : 'grade.shareNoBase',
        kind + ' do mês indisponível', { kind: kind }));
    }
    if (extra && extra.reserve) {
      var saldo = extra.reservaSaldo;
      var amount = saldo == null ? message('grade.unavailable', 'indisponível') : Fmt.fmtSigned(saldo);
      var closing = message('grade.closingBalance', 'saldo no fechamento: ' + amount, { amount: amount });
      if (result.length) result[result.length - 1] += ' · ' + closing;
      else result.push(closing);
    }
    return TooltipBlocks.tooltipText({
      composition: [
        message('grade.shareMonth', 'mês: ' + month.label, { month: month.label }),
        message('grade.shareValue', 'valor: ' + Fmt.fmtBRL(value), { amount: Fmt.fmtBRL(value) }),
        base == null ? null : message('grade.shareBase', kind + ' do mês: ' + Fmt.fmtBRL(base),
          { kind: kind, amount: Fmt.fmtBRL(base) }),
      ],
      result: result,
      notes: notes,
    });
  }

  /** Tooltip da célula de Não alocado nas grades mês a mês: o valor do mês na
   * composição e, no resultado, a referência da outra base (orçado em
   * Relatórios; orçado ou projetado na Projeção). A referência já foi uma linha
   * própria da grade — mora aqui para o fecho não ter linha que só serve de
   * comparação com a de cima.
   * @param {number|null} value
   * @param {number|null} ref
   * @param {{label: string, missing: string}} refText
   * @param {string} [month]
   * @returns {string|null} */
  function gradeFreeTip(value, ref, refText, month) {
    if (value == null) return null;
    var exact = Fmt.fmtSigned(value, { plus: true });
    return TooltipBlocks.tooltipText({
      composition: [
        month ? message('grade.freeMonth', 'não alocado em ' + month, { month: month }) : null,
        message('grade.freeValue', 'valor: ' + exact, { amount: exact }),
      ],
      result: ref == null ? [] : [message('grade.freeReference',
        refText.label + ': ' + Fmt.fmtSigned(ref, { plus: true }),
        { label: refText.label, amount: Fmt.fmtSigned(ref, { plus: true }) })],
      notes: ref == null ? [refText.missing] : [],
    });
  }

  /** Tooltip da célula de Reserva nas grades mês a mês: o saldo da conta no
   * fechamento do mês entra como nota, depois do percentual. Saldo ausente é
   * indisponível, nunca R$ 0; negativo mantém o sinal.
   * @param {string|null} tip
   * @param {number|null} saldo
   * @returns {string|null} */
  function gradeReservaTip(tip, saldo) {
    if (tip == null) return null;
    var amount = saldo == null ? message('grade.unavailable', 'indisponível') : Fmt.fmtSigned(saldo);
    return tip + '\n\n' + message('grade.closingBalance', 'saldo no fechamento: ' + amount, { amount: amount });
  }

  /** Expansor de lista do Dashboard (agenda e Atenção · PLAN.md D4): `<details>`
   * nativo — abre e fecha por teclado sem JS, e o estado mora no elemento. O
   * texto do resumo troca por CSS (`.glist-more[open]`). `valueHtml` chega já
   * escapado; os rótulos são escapados aqui. `dobra` é a chave que faz o aparelho
   * lembrar se o usuário abriu (web/dobras.js).
   * @param {{open: string, close: string, valueHtml?: string, body: string, dobra: string}} o
   * @returns {string} */
  function listMoreHtml(o) {
    return '<details class="glist-more" data-dobra="' + esc(o.dobra) + '"><summary class="glist-more-sum">'
      + '<span class="glist-more-lbl"><span class="glist-more-open">' + esc(o.open) + '</span>'
      + '<span class="glist-more-close">' + esc(o.close) + '</span></span>'
      + (o.valueHtml ? '<span class="glist-more-val">' + o.valueHtml + '</span>' : '')
      + '</summary>' + o.body + '</details>';
  }

  /** Notas operacionais com um grupo por fato; texto externo é sempre escapado.
   * @param {string[]} facts @returns {string} */
  function noteFactsHtml(facts) {
    if (!facts.length) return '';
    return '<p class="dtable-note text-note note-facts">'
      + facts.filter(Boolean).map(fact => '<span>' + esc(fact.trim()) + '</span>').join(' ') + '</p>';
  }

  /** Janela de uma página, 0-based na entrada e na saída; `from`/`to` são
   * 1-based, como o texto "x–y de N" mostra. Pura e sem DOM: a aritmética de
   * corte vivia solta em cada página que paginava (Insights e, agora, os 60
   * dias da Projeção) e é onde o erro aparece (última página com uma linha).
   * @param {number} count total de linhas
   * @param {number} page página pedida, 0-based
   * @param {number} size linhas por página
   * @returns {{page: number, pages: number, from: number, to: number,
   *   hasPrevious: boolean, hasNext: boolean}} */
  function paginationWindow(count, page, size) {
    var total = Math.max(0, Math.floor(Number(count)) || 0);
    var per = Math.max(1, Math.floor(Number(size)) || 1);
    var pages = Math.max(1, Math.ceil(total / per));
    var current = Math.min(Math.max(Math.floor(Number(page)) || 0, 0), pages - 1);
    return {
      page: current,
      pages: pages,
      from: current * per + 1,
      to: Math.min((current + 1) * per, total),
      hasPrevious: current > 0,
      hasNext: current < pages - 1,
    };
  }

  /** Controles de paginação (Anterior · x–y de N · Próxima). `attr` é o
   * atributo que identifica o botão na página (`ins-page`, `prj-page`) e
   * `controls` o id do elemento paginado, para o `aria-controls`. Devolve ''
   * quando o total cabe numa página: sem página 2, não há controle.
   * @param {{count: number, size: number, attr: string, controls: string,
   *   label: string, previous: string, next: string, status: string}} opts */
  function paginationControls(opts) {
    if (!(opts.count > opts.size)) return '';
    // `attr` vem de constante do chamador, nunca de dado: não há valor externo
    // entrando no nome do atributo.
    return '<div class="ins-pagination" role="group" aria-label="' + esc(opts.label) + '">'
      + '<button type="button" class="btn btn--ghost" data-' + opts.attr + '="-1"'
      + ' aria-controls="' + esc(opts.controls) + '" disabled>' + esc(opts.previous) + '</button>'
      + '<span class="ins-page-status" role="status" aria-live="polite" aria-atomic="true">'
      + esc(opts.status) + '</span>'
      + '<button type="button" class="btn btn--ghost" data-' + opts.attr + '="1"'
      + ' aria-controls="' + esc(opts.controls) + '">' + esc(opts.next) + '</button></div>';
  }

  return {
    createForLocale: function (locale) { return createComponents(sourceFmt, TrxModel, BankLogos, locale, TooltipBlocks); },
    esc: esc,
    bankAvatar: bankAvatar,
    bankLogoHtml: bankLogoHtml,
    txnAccountHtml: txnAccountHtml,
    listMoreHtml: listMoreHtml,
    noteFactsHtml: noteFactsHtml,
    categoryIconHtml: categoryIconHtml,
    categoryInitialHtml: categoryInitialHtml,
    txnCategoryBadge: txnCategoryBadge,
    txnDescription: txnDescription,
    txnLineBadge: txnLineBadge,
    txnScopeHtml: txnScopeHtml,
    txnRowHtml: txnRowHtml,
    dateCellHtml: dateCellHtml,
    installmentChipHtml: installmentChipHtml,
    lateSeverity: lateSeverity,
    schedStatusBadge: schedStatusBadge,
    legendHtml: legendHtml,
    compactSelect: compactSelect,
    emptyState: emptyState,
    offlineEmptyState: offlineEmptyState,
    infoIcon: infoIcon,
    chartSummary: chartSummary,
    chartCard: chartCard,
    cardHeading: cardHeading,
    chartCardEmpty: chartCardEmpty,
    gradeTable: gradeTable,
    payslipBadge: payslipBadge,
    gradeAllocHtml: gradeAllocHtml,
    gradeShareTip: gradeShareTip,
    gradeFreeTip: gradeFreeTip,
    gradeReservaTip: gradeReservaTip,
    gradeCellHtml: gradeCellHtml,
    gradeVal: gradeVal,
    gradeHasValue: gradeHasValue,
    paginationWindow: paginationWindow,
    paginationControls: paginationControls,
    tooltipText: TooltipBlocks.tooltipText,
  };
}));
