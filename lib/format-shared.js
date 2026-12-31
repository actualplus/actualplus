'use strict';
// @ts-check
/**
 * format-shared.js — Config verdadeiramente agnóstica de ambiente, compartilhada entre
 * web/charts.js (browser) e email/charts.js (Node/Playwright).
 *
 * UMD-lite: funciona tanto via `require()` (Node/CommonJS) quanto via `<script src>`
 * (expõe `globalThis.Fmt` no browser). Contém só o que NÃO depende de DOM e não diverge
 * entre web/email: nome da fonte e formatação BRL. Paletas de cor ficam de fora — web
 * (tema reativo via CSS vars) e email (PNG estático, paleta categórica Tableau) usam
 * sistemas semânticos genuinamente diferentes por design.
 *
 * `formatBRL` e `formatBRLCompact` da exportação padrão são auto-contidas para
 * consumidores que serializam funções com `.toString()`. O contexto localizado
 * usa wrappers vinculados ao idioma; esses wrappers devem acompanhar o módulo
 * real no navegador isolado, porque `.toString()` não transporta suas referências.
 *
 * Fonte única (ver a lei "um assunto, um número" no CLAUDE.md): regra de conta USD,
 * formatação de dinheiro, rótulos de mês/data e patrimônio ao vivo moram AQUI e são
 * reexportados por `lib/utils.js` (Node) e `web/app.js` (browser) — nunca reimplementados.
 */
(function (factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    /** @type {any} */ (globalThis).Fmt = api;
  }
})(function createFormatters(localeContext) {
  'use strict';

  var locale = localeContext ? localeContext.formatLocale : 'pt-BR';
  var english = locale === 'en-US';
  /** @param {string} key @param {string} legacy @param {Record<string, any>} [values] */
  function message(key, legacy, values) {
    return localeContext ? localeContext.t(key, values) : legacy;
  }

  var FONT_FAMILY = "'Plus Jakarta Sans'";

  // Stack completa de browser — cauda de fallback do sistema, para uso em
  // contexto que não herda de um elemento pai (canvas do Chart.js, que não
  // participa da cascata do DOM). Espelha `--font` em web/app.css e
  // site/site.css; tests/frontend-tipografia.test.js trava a igualdade
  // textual, já que CSS var não pode consumir uma constante JS sem build step.
  var FONT_STACK = FONT_FAMILY +
    ", system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

  /**
   * Formata um valor em reais como string BRL localizada (pt-BR).
   * @param {number} reais - valor em reais (nao centavos - divisao e responsabilidade do caller)
   * @param {{decimals?: number, sep?: string, locale?: string}} [opts] - decimals: casas decimais (default 2);
   *   sep: separador entre "R$" e o numero (default NBSP, para nao quebrar entre simbolo e
   *   valor; email pode passar '&nbsp;' explicito, conforme o contexto de renderizacao)
   * @returns {string}
   */
  function formatBRL(reais, opts) {
    opts = opts || {};
    var decimals = opts.decimals != null ? opts.decimals : 2;
    // NBSP (\u00A0), não espaço comum: "R$ 24,4" não pode quebrar entre o
    // símbolo e o número numa coluna apertada (P4, revisão 18/08/2026). Escape
    // explícito, não o caractere cru — invisível na fonte, sobreviveria a um
    // "limpar espaços em branco" do editor sem deixar rastro no diff.
    var sep = opts.sep != null ? opts.sep : '\u00A0';
    return 'R$' + sep + reais.toLocaleString(opts.locale || 'pt-BR', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }

  /**
   * Formata um valor (em unidade principal, nao centavos) como string
   * compacta (mil/mi/bi), para espacos apertados (ticks de eixo, cards que
   * estourariam com o valor cheio). Abaixo de 1000 retorna o valor completo
   * (2 casas) — nao ha ganho de espaco em compactar um numero de 3 digitos.
   * Auto-contida (sem referencia a formatBRL) para poder ser injetada sozinha
   * via `.toString()` no `<script>` do Playwright, como formatBRL.
   * @param {number} valor - valor na unidade principal (reais ou dolares, nao centavos)
   * @param {{symbol?: string, sep?: string, locale?: string, decimals?: number}} [opts] - symbol: prefixo monetario
   *   (default 'R$'; contas em USD passam '$'); sep: separador entre o simbolo
   *   e o numero (default NBSP; USD costuma usar '')
   * @returns {string}
   */
  function formatBRLCompact(valor, opts) {
    opts = opts || {};
    var symbol = opts.symbol != null ? opts.symbol : 'R$';
    var sep = opts.sep != null ? opts.sep : '\u00A0'; // NBSP — mesma razão de formatBRL
    var abs = Math.abs(valor);
    var sign = valor < 0 ? '−' : '';

    if (abs < 1000) {
      return sign + symbol + sep + abs.toLocaleString(opts.locale || 'pt-BR', {
        minimumFractionDigits: 2, maximumFractionDigits: 2,
      });
    }

    var scale = abs >= 1e9 ? 1e9 : (abs >= 1e6 ? 1e6 : 1e3);
    var suffix = opts.locale === 'en-US' ? (scale === 1e9 ? '\u00A0B' : scale === 1e6 ? '\u00A0M' : '\u00A0K')
      : scale === 1e9 ? '\u00A0bi' : (scale === 1e6 ? '\u00A0mi' : '\u00A0mil');
    var scaled = abs / scale;
    // `decimals` fixa as casas (eixo de gráfico: marcas vizinhas com as mesmas casas).
    var decimals = opts.decimals != null ? opts.decimals : (scaled < 10 ? 2 : (scaled < 100 ? 1 : 0));
    return sign + symbol + sep + scaled.toLocaleString(opts.locale || 'pt-BR', {
      minimumFractionDigits: opts.decimals || 0,
      maximumFractionDigits: decimals,
    }) + suffix;
  }

  // ─── DOCUMENTO EM TEXTO EXIBIDO ────────────────────────────────────────────

  var DOCUMENT_RE = /(?<!\d)(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}|\d{3}\.\d{3}\.\d{3}-\d{2}|\d{14}|\d{11})(?!\d)/g;

  /** Esconde CPF/CNPJ (11 ou 14 dígitos, com ou sem pontuação) de um texto de
   * tela, mantendo os 2 últimos dígitos. Só exibição: o dado gravado, a busca
   * e os campos de edição seguem inteiros. Ausente volta como veio.
   * @template {string|null|undefined} T @param {T} text @returns {T} */
  function maskDocuments(text) {
    if (!text) return text;
    return /** @type {T} */ (String(text).replace(DOCUMENT_RE, function (found) {
      return found.slice(0, -2).replace(/\d/g, '•') + found.slice(-2);
    }));
  }

  // ─── REGRA DE CONTA EM MOEDA ESTRANGEIRA ───────────────────────────────────

  /**
   * Actual Budget não tem moeda nativa: por convenção, conta cujo nome termina
   * em " USD" ou "(USD)" fica fora de qualquer total em BRL. Fonte única desta
   * regra — `lib/utils.js` reexporta e `web/app.js` expõe ao browser. A versão
   * SQL equivalente vive em `actual/db.js` (`_brlAccountSql`), que é a única
   * tradução legítima porque roda dentro do SQLite.
   * @param {string} name
   * @returns {boolean}
   */
  function isUSDAccount(name) {
    if (typeof name !== 'string') return false;
    return /( USD|\(USD\))$/i.test(name.trim());
  }

  /** @param {string} name @returns {'USD'|'BRL'} */
  function accountCurrency(name) {
    return isUSDAccount(name) ? 'USD' : 'BRL';
  }

  // ─── DINHEIRO (centavos → texto) ───────────────────────────────────────────
  // O app inteiro guarda dinheiro em centavos inteiros; só o Chart.js trabalha
  // em reais (as séries dividem por 100). `fmtMoneyReais` é a ponte, e existe
  // para que nenhum callback de tooltip precise reescrever o formatador.

  /** Valor absoluto em BRL — nunca imprime sinal (use `fmtSigned` para isso).
   * @param {number} cents @returns {string} */
  function fmtBRL(cents) {
    return formatBRL(Math.abs(cents) / 100, { locale: locale });
  }

  /** Reais inteiros, sem símbolo e sem centavos ("11.850") — magnitude, como
   * `fmtBRL`. Formato das grades mês a mês: precisão constante numa coluna é o
   * que permite comparar na vertical, e o "R$" vai no cabeçalho.
   * @param {number} cents @returns {string} */
  function fmtReaisInteiros(cents) {
    return Math.round(Math.abs(cents) / 100).toLocaleString(locale, { maximumFractionDigits: 0 });
  }

  /** Valor absoluto em USD. @param {number} cents @returns {string} */
  function fmtUSD(cents) {
    return 'US$\u00A0' + (Math.abs(cents) / 100).toLocaleString(localeContext ? locale : 'en-US', {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    });
  }

  /** Lê somente dinheiro completo emitido por estes formatadores. Prefixos,
   * sinal e moeda sobrevivem à compactação; separadores nunca inferem idioma.
   * A exportação legada conserva USD em en-US, como seu fmtUSD.
   * @param {string} text
   * @returns {{value: number, currency: 'BRL'|'USD', prefix: string, plus?: boolean}|null} */
  function parseFormattedMoney(text) {
    var match = /^(.*?)(\s*)([−+-]?)\s*(R\$|US\$|\$)\s*([\d.,]+)$/.exec(String(text || '').trim());
    if (!match) return null;
    var currency = /** @type {'BRL'|'USD'} */ (match[4] === 'R$' ? 'BRL' : 'USD');
    var pt = locale === 'pt-BR' && (localeContext || currency === 'BRL');
    var pattern = pt ? /^(?:\d+|\d{1,3}(?:\.\d{3})+),\d{2}$/
      : /^(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2}$/;
    if (!pattern.test(match[5])) return null;
    var value = Number(pt ? match[5].replace(/\./g, '').replace(',', '.') : match[5].replace(/,/g, ''));
    if (!Number.isFinite(value)) return null;
    return { value: (match[3] === '−' || match[3] === '-' ? -1 : 1) * value,
      currency: currency, prefix: match[1] + match[2], ...(match[3] === '+' ? { plus: true } : {}) };
  }

  /**
   * Valor monetário com sinal canônico — minus U+2212 sempre; '+' só quando
   * `plus: true` (deltas/projeções). `fmt` troca o formatador (ex.: fmtUSD).
   * @param {number} cents
   * @param {{plus?: boolean, fmt?: (c: number) => string}} [opts]
   * @returns {string}
   */
  function fmtSigned(cents, opts) {
    var o = opts || {};
    var fmt = o.fmt || fmtBRL;
    var sign = cents < 0 ? '−' : (o.plus && cents > 0 ? '+' : '');
    return sign + fmt(Math.abs(cents));
  }

  /**
   * REGRA ÚNICA de sinal e cor de valor monetário (centavos), para toda tela.
   *  - `flow`: lançamento/fluxo. Receita `val-pos` com "+", despesa `val-out`
   *    com "−"; `opts.transfer` fica neutra e só com o sinal do sentido.
   *  - `balance`: saldo/resultado. "−" quando negativo, sem "+"; cor pelo sinal
   *    (negativo nunca sai vermelho sem o "−"). Zero é neutro.
   *  - `magnitude`: despesa realizada, total de despesas. Sem sinal, neutra.
   *  - `delta`: diferença contra orçamento/meta. Magnitude, sem sinal; a cor
   *    vem do significado (acima `val-neg`, abaixo `val-pos`) e `dir` diz o
   *    sentido em palavra (`over`/`under`/`even`) para o rótulo escrever.
   *  - `short`: rótulo que já carrega o sentido ("Falta"). Magnitude `val-neg`,
   *    nunca com sinal.
   * @param {'flow'|'balance'|'magnitude'|'delta'|'short'} kind
   * @param {number} cents
   * @param {{transfer?: boolean, fmt?: (c: number) => string}} [opts]
   * @returns {{text: string, tone: ''|'pos'|'neg'|'out', cls: string, dir: 'over'|'under'|'even'}}
   */
  function signedValue(kind, cents, opts) {
    var o = opts || {};
    var fmt = o.fmt || fmtBRL;
    var abs = fmt(Math.abs(cents));
    /** @type {'over'|'under'|'even'} */
    var dir = cents > 0 ? 'over' : cents < 0 ? 'under' : 'even';
    /** @type {''|'pos'|'neg'|'out'} */
    var tone = '';
    var text = abs;
    if (kind === 'flow') {
      if (!o.transfer) tone = cents < 0 ? 'out' : 'pos';
      text = fmtSigned(cents, { plus: true, fmt: fmt });
    } else if (kind === 'balance') {
      tone = cents < 0 ? 'neg' : cents > 0 ? 'pos' : '';
      text = fmtSigned(cents, { fmt: fmt });
    } else if (kind === 'delta') {
      tone = cents > 0 ? 'neg' : cents < 0 ? 'pos' : '';
    } else if (kind === 'short') {
      tone = 'neg';
    }
    return { text: text, tone: tone, cls: tone ? 'val-' + tone : '', dir: dir };
  }

  /** Cotação com 4 casas (a PTAX é publicada assim): `R$ 5,4321`.
   * @param {number} ptax @returns {string} */
  function fmtPtax(ptax) {
    return 'R$\u00A0' + ptax.toLocaleString(locale, { minimumFractionDigits: 4, maximumFractionDigits: 4 });
  }

  /** Valor em USD com sinal canônico (`−US$ 1.234,56`). `fmtUSD` segue absoluto
   * para quem lê o sinal de outro lugar; aqui o saldo líquido precisa dele.
   * @param {number} cents @param {{plus?: boolean}} [opts] @returns {string} */
  function fmtSignedUSD(cents, opts) {
    return fmtSigned(cents, { plus: !!(opts && opts.plus), fmt: fmtUSD });
  }

  /**
   * Mesma saída de `fmtSigned`, para valores já convertidos em reais — a
   * unidade em que o Chart.js entrega `ctx.raw`. Arredonda para centavos antes
   * de formatar: sem isso, uma média (ex.: baseline de "receita recorrente")
   * imprime a 3ª casa decimal que o resto do app não imprime.
   * @param {number} reais
   * @param {{plus?: boolean, fmt?: (c: number) => string}} [opts]
   * @returns {string}
   */
  function fmtMoneyReais(reais, opts) {
    return fmtSigned(Math.round(reais * 100), opts);
  }

  // ─── MESES E DATAS ─────────────────────────────────────────────────────────

  var MONTH_PT = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
                  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
  if (english) MONTH_PT = MONTH_PT.map(function (_, month) {
    return new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2020, month, 1)));
  });

  /** Mês corrente na wall clock local, YYYY-MM. @returns {string} */
  function todayMonth() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  /** Hoje na wall clock local, YYYY-MM-DD — a mesma forma em que o Actual
   * grava a data da transação, então comparar strings basta. Mora aqui porque
   * "o que já aconteceu" é decidido em mais de uma página, e um `new Date()`
   * por chamador é um segundo conceito de hoje esperando divergir.
   * @returns {string} */
  function todayISO() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')
      + '-' + String(d.getDate()).padStart(2, '0');
  }

  /** Lançamento com data posterior a hoje — parcela de cartão já lançada, por
   * exemplo. Não é o mesmo que "agendado": a transação existe no orçamento.
   * @param {string} iso YYYY-MM-DD @returns {boolean} */
  function isFutureDate(iso) {
    return !!iso && String(iso) > todayISO();
  }

  /** Regime de um mês contra hoje. `closed` terminou e aceita veredito;
   * `current` está em andamento e o realizado termina hoje; `future` ainda não
   * começou — não tem realizado, só agendado, lançamento futuro e orçado.
   * @param {string} month YYYY-MM
   * @param {string} [reference] YYYY-MM do mês em andamento (padrão: hoje)
   * @returns {'closed'|'current'|'future'} */
  function monthRegime(month, reference) {
    var current = reference || todayMonth();
    if (month === current) return 'current';
    return month > current ? 'future' : 'closed';
  }

  /** Último mês navegável de uma página: o teto que `/api/month-range` declara
   * para ela em `maxByPage`, nunca antes do mês em andamento. Sem `page`, sem a
   * chave ou sem a resposta da rota, é o mês em andamento.
   * @param {{max?: string, maxByPage?: Record<string, string>}|null} range
   * @param {string} [page]
   * @param {string} [reference] mês em andamento conhecido (padrão: `range.max` ou o relógio)
   * @returns {string} YYYY-MM */
  function monthNavCeiling(range, page, reference) {
    // O teto do servidor (`range.max`) é o mês em andamento dele; o relógio
    // do aparelho só entra quando a faixa ainda não chegou (ou em harnesses).
    var server = range && typeof range.max === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(range.max)
      ? range.max : null;
    var current = reference || server || todayMonth();
    var declared = range && page && range.maxByPage ? range.maxByPage[page] : null;
    return declared && declared > current ? declared : current;
  }

  /** @param {string} m YYYY-MM @returns {string} */
  function prevMonth(m) {
    var parts = m.split('-').map(Number);
    return parts[1] === 1
      ? (parts[0] - 1) + '-12'
      : parts[0] + '-' + String(parts[1] - 1).padStart(2, '0');
  }

  /** @param {string} m YYYY-MM @returns {string} */
  function nextMonth(m) {
    var parts = m.split('-').map(Number);
    return parts[1] === 12
      ? (parts[0] + 1) + '-01'
      : parts[0] + '-' + String(parts[1] + 1).padStart(2, '0');
  }

  /**
   * Rótulo de mês nos três estilos que o produto usa. Os estilos são
   * intencionalmente diferentes (título de hero, eixo de gráfico, frase
   * corrida); as implementações, não — por isso moram juntas.
   *   'title' → "Agosto 2026"   · hero, month-nav
   *   'short' → "Ago/26"        · eixo de gráfico, tabela densa
   *   'long'  → "agosto de 2026" · texto corrido
   *   'abbr'  → "Ago"           · eixo estreito (o ano vai em outra linha)
   *   'name'  → "agosto"        · só o mês por extenso, em minúsculas (títulos)
   * Mês inválido cai no próprio `ym`, e falsy devolve '' (o chamador decide o
   * texto de ausência).
   * @param {string} ym YYYY-MM
   * @param {'title'|'short'|'long'|'abbr'|'name'|'month'} [style] `month`: só o nome, sem ano
   * @param {{lower?: boolean}} [options] `lower`: minúscula em português
   * @returns {string}
   */
  function monthLabel(ym, style, options) {
    if (!ym) return '';
    var label = monthLabelBase(ym, style);
    // `lower`: minúscula só em português; em inglês o mês continua capitalizado.
    return options && options.lower && !english ? label.toLocaleLowerCase('pt-BR') : label;
  }

  /** @param {string} ym @param {string} [style] @returns {string} */
  function monthLabelBase(ym, style) {
    var year = Number(String(ym).slice(0, 4));
    var name = MONTH_PT[Number(String(ym).slice(5, 7)) - 1];
    if (!name) return String(ym);
    if (style === 'short') return name.slice(0, 3) + '/' + String(year).slice(2);
    if (style === 'abbr')  return name.slice(0, 3);
    if (style === 'month') return name;
    if (style === 'name')  return name.toLocaleLowerCase(locale);
    if (style === 'long')  return english ? name + ' ' + year : name.toLocaleLowerCase(locale) + ' de ' + year;
    return name + ' ' + year;
  }

  /**
   * Reais compactos ("R$ 1,2 mi") de um valor em centavos, para espaço curto. A
   * escrita exata fica a cargo de quem chama (tooltip com `fmtBRL`). Não
   * confundir com `formatBRLCompact`, que recebe reais e usa o formato do
   * gráfico. @param {number} cents @returns {string}
   */
  function fmtBRLCompact(cents) {
    return new Intl.NumberFormat(locale, {
      style: 'currency', currency: 'BRL', notation: 'compact', maximumFractionDigits: 1,
    }).format(Number(cents) / 100);
  }

  /**
   * Dias do mês de `ym` (`AAAA-MM` ou data ISO completa). Conta em UTC: não
   * depende do fuso do processo nem do navegador.
   * @param {string} ym @returns {number}
   */
  function daysInMonth(ym) {
    return new Date(Date.UTC(Number(String(ym).slice(0, 4)), Number(String(ym).slice(5, 7)), 0)).getUTCDate();
  }

  /**
   * Mesmo dia `count` meses depois (ou antes, se negativo), preso ao último dia
   * do mês curto. Entra e sai `AAAA-MM-DD`; a conta é em UTC.
   * @param {string} iso @param {number} count @returns {string}
   */
  function addMonths(iso, count) {
    var index = Number(String(iso).slice(0, 4)) * 12 + Number(String(iso).slice(5, 7)) - 1 + count;
    var year = Math.floor(index / 12), month = index % 12 + 1;
    var ym = year + '-' + String(month).padStart(2, '0');
    var day = Math.min(Number(String(iso).slice(8, 10)), daysInMonth(ym));
    return ym + '-' + String(day).padStart(2, '0');
  }

  /**
   * Intervalo de meses em rótulo curto, em minúscula: "jan–out/26" no mesmo
   * ano, "nov/25–out/26" entre anos, "out/26" com um mês só. Repetidos e
   * ordem da entrada não importam. @param {string[]} months `AAAA-MM`
   * @returns {string}
   */
  function monthRange(months) {
    var sorted = Array.from(new Set(months)).sort();
    var first = sorted[0], last = sorted[sorted.length - 1];
    var label = function (m) { return monthLabel(m, 'short'); };
    var name = function (m) { return label(m).split('/')[0].toLowerCase(); };
    var year = function (m) { return label(m).split('/')[1]; };
    if (first === last) return label(first).toLowerCase();
    return first.slice(0, 4) === last.slice(0, 4)
      ? name(first) + '–' + name(last) + '/' + year(last)
      : name(first) + '/' + year(first) + '–' + name(last) + '/' + year(last);
  }

  /** Ano de hoje na wall clock local. @returns {number} */
  function currentYear() {
    return new Date().getFullYear();
  }

  /** O ano de `iso` difere do ano corrente? Ano só aparece quando difere.
   * @param {string} iso @returns {boolean} */
  function isOtherYear(iso) {
    return Number(String(iso).slice(0, 4)) !== currentYear();
  }

  /** Data curta de lista: "dd/MM"; de outro ano, "dd/MM/aaaa" (quatro dígitos).
   * `omitYear` serve ao grupo que já imprime o ano no próprio cabeçalho (mês de
   * uma tabela), onde repetir o ano em cada linha é ruído. Vazio/ausente → '--'.
   * @param {string} iso @param {{omitYear?: boolean}} [options] @returns {string} */
  function fmtDayMonth(iso, options) {
    if (!iso) return '--';
    if (isOtherYear(iso) && !(options && options.omitYear)) return fmtDateFull(iso);
    if (english) return civilDate(iso, { month: 'short', day: 'numeric' });
    return String(iso).slice(8, 10) + '/' + String(iso).slice(5, 7);
  }

  /** Intervalo "dd/MM a dd/MM". Se qualquer ponta cai em outro ano, as duas
   * levam o ano. Pontas iguais viram uma data só; ponta ausente → '--'.
   * @param {string} from @param {string} to @returns {string} */
  function fmtDateRange(from, to) {
    if (!from || !to) return '--';
    if (from === to) return fmtDayMonth(from);
    var format = isOtherYear(from) || isOtherYear(to) ? fmtDateFull : fmtDayMonth;
    if (localeContext) return localeContext.t('common:dateRange', { from: format(from), to: format(to) });
    return format(from) + ' a ' + format(to);
  }

  /** Hora da coleta "HH:MM" (hora local) a partir de um timestamp ISO; com
   * `withDay`, "HH:MM/DD" — para coleta de outro dia. Inválido → '--'.
   * @param {string|null|undefined} iso @param {boolean} [withDay] @returns {string} */
  function fmtCollected(iso, withDay) {
    var when = new Date(iso == null ? NaN : iso);
    if (!Number.isFinite(when.getTime())) return '--';
    var pad = function (n) { return String(n).padStart(2, '0'); };
    var time = pad(when.getHours()) + ':' + pad(when.getMinutes());
    return withDay ? time + '/' + pad(when.getDate()) : time;
  }

  var WEEKDAY_PT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

  /** Cabeçalho de dia "qua 07/10" a partir de YYYY-MM-DD — o mesmo rótulo nos
   * extratos agrupados por dia (Transações, Dashboard, Projeção). Meio-dia local
   * para o dia da semana não escorregar no fuso. Vazio/ausente → '--'.
   * @param {string} iso @returns {string} */
  function fmtDayHeader(iso) {
    if (!iso) return '--';
    if (english) return civilDate(iso, isOtherYear(iso)
      ? { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }
      : { weekday: 'short', month: 'short', day: 'numeric' });
    var s = String(iso);
    var d = new Date(s.slice(0, 10) + 'T12:00:00');
    return WEEKDAY_PT[d.getDay()] + ' ' + fmtDayMonth(s);
  }

  /** Data completa "dd/MM/aaaa" a partir de YYYY-MM-DD. Vazio/ausente → '--'.
   * @param {string} iso @returns {string} */
  function fmtDateFull(iso) {
    if (!iso) return '--';
    if (english) return civilDate(iso, { year: 'numeric', month: 'short', day: 'numeric' });
    const s = String(iso);
    return s.slice(8, 10) + '/' + s.slice(5, 7) + '/' + s.slice(0, 4);
  }

  /**
   * Percentual de `num` sobre `den`. `decimals` = 0 (padrão) é semântica de
   * EXIBIÇÃO — inteiro, porque ninguém lê "33,33% da receita"; 2 casas é
   * semântica de LARGURA DE BARRA, onde arredondar para inteiro deixa a soma
   * dos segmentos visivelmente fora de 100%. As duas conviviam como `pct` e
   * `pctPrecise`, mais duas cópias inline. Denominador não-positivo devolve 0:
   * não existe percentual de nada.
   * @param {number} num @param {number} den @param {number} [decimals]
   * @returns {number}
   */
  function pct(num, den, decimals) {
    if (!(den > 0)) return 0;
    var raw = num / den * 100;
    return decimals ? +raw.toFixed(decimals) : Math.round(raw);
  }

  /**
   * Percentual de EXIBIÇÃO em pt-BR, a partir de uma RAZÃO (0.8241 → "82,4%").
   * `decimals` é TETO, nunca piso: 0.8 imprime "80%", não "80,0%" — zero à
   * direita finge precisão que o dado não tem.
   *
   * Existe porque "% do limite" saía com três precisões diferentes na mesma
   * versão: uma casa à mão no cheque especial do Dashboard, inteiro na linha do
   * cartão logo abaixo (`pct`), e duas casas em Contas. Duas delas ficavam a
   * uma linha uma da outra. `pct` continua sendo quem calcula um percentual
   * NUMÉRICO (largura de barra, comparação); aqui o resultado é texto.
   * @param {number} ratio @param {number} [decimals] @returns {string}
   */
  /** Múltiplo com uma casa (`4,2×`), para "quantas vezes o normal". Mesma escrita no
   * card de Insights e no alerta do dia.
   * @param {number} ratio @returns {string} */
  function fmtMultiple(ratio) {
    return Number(ratio).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + '×';
  }

  function fmtPercent(ratio, decimals) {
    var max = decimals === undefined ? 1 : decimals;
    return (Number(ratio) * 100).toLocaleString(locale, { maximumFractionDigits: max }) + '%';
  }

  /**
   * Número puro em pt-BR, com casas fixas (`1.138`, `303,77`) — quantidade que
   * não é dinheiro em reais nem percentual, como unidades de moeda por real.
   * @param {number} value @param {number} [decimals] @returns {string}
   */
  function fmtDecimal(value, decimals) {
    var places = decimals === undefined ? 2 : decimals;
    return Number(value).toLocaleString(locale, { minimumFractionDigits: places, maximumFractionDigits: places });
  }

  /**
   * Diferença entre duas taxas, em PONTOS percentuais: 14% → 13,75% é
   * "0,25 p.p.", nunca "1,8%" (variação relativa de uma taxa não é o que se
   * lê). Recebe pontos (0.25), não razão; sem sinal — quem chama põe a seta.
   * @param {number} points @returns {string}
   */
  function fmtPoints(points) {
    return Number(points).toLocaleString(locale, { maximumFractionDigits: 2 }) + ' p.p.';
  }

  /**
   * Data e hora curtas em pt-BR ("22/08/2026, 07:00") a partir de um ISO — no
   * fuso do leitor, e é por isso que não dá para fatiar a string: a mesma
   * marcação UTC vira o dia anterior à noite em São Paulo. Timestamp inválido
   * devolve '' e quem chama decide o texto de ausência.
   * @param {string|null|undefined} iso @returns {string}
   */
  function fmtDateTime(iso) {
    var date = new Date(String(iso));
    if (Number.isNaN(date.getTime())) return '';
    var pad = function (n) { return String(n).padStart(2, '0'); };
    var ymd = date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
    var time = pad(date.getHours()) + ':' + pad(date.getMinutes());
    return fmtDayMonth(ymd) + ', ' + time;
  }

  // ─── DURAÇÃO EM MESES (reserva) ─────────────────────────────────────────────

  /**
   * Duração em meses (Reserva): uma casa decimal, vírgula pt-BR,
   * sufixo " meses" sempre no plural (nunca "1 mês" — o app não distingue
   * singular aqui). Com `trimZero`, a meta inteira perde o ",0" ("6 meses") e
   * a fracionária mantém a casa ("4,5 meses") — a mesma regra de
   * `fmtMonthsNumber`, com a unidade ainda no formatador do locale.
   * @param {number} months
   * @param {{trimZero?: boolean}} [options]
   * @returns {string}
   */
  function fmtMonths(months, options) {
    var rounded = Math.round(months * 10) / 10;
    var minDigits = options && options.trimZero ? 0 : 1;
    if (localeContext) return localeContext.t('months', {
      count: rounded,
      value: rounded.toLocaleString(locale, { minimumFractionDigits: minDigits, maximumFractionDigits: 1 }),
    });
    var text = rounded.toFixed(1).replace('.', ',');
    return (minDigits === 0 ? text.replace(/,0$/, '') : text) + ' meses';
  }

  /**
   * Mesma duração de `fmtMonths`, mas só o NÚMERO — sem o sufixo " meses".
   * Serve à frase em que a unidade aparece uma vez só, no fim ("cobre 2,6 de 6
   * meses"). Por padrão mantém a casa decimal como `fmtMonths` (4,0); com
   * `trimZero`, a meta inteira perde o ",0" (6) e a fracionária mantém (4,5).
   * O separador decimal segue o idioma.
   * @param {number} months
   * @param {{trimZero?: boolean}} [options]
   * @returns {string}
   */
  function fmtMonthsNumber(months, options) {
    var rounded = Math.round(months * 10) / 10;
    var trimZero = !!(options && options.trimZero);
    return rounded.toLocaleString(locale, {
      minimumFractionDigits: trimZero ? 0 : 1, maximumFractionDigits: 1,
    });
  }

  /** Dias civis não são instantes: UTC explícito impede mudança de dia pelo fuso do aparelho.
   * @param {string} iso @param {Intl.DateTimeFormatOptions} options */
  function civilDate(iso, options) {
    var date = new Date(String(iso).slice(0, 10) + 'T12:00:00Z');
    return Number.isNaN(date.getTime()) ? '--' : new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(date);
  }

  // ─── AGREGAÇÃO PATRIMONIAL ─────────────────────────────────────────────────

  /**
   * Patrimônio ao vivo: soma dos saldos on+off orçamento; contas USD entram
   * convertidas pela PTAX quando há cotação (`netWorthParts`). Mesma base para Contas e Dashboard — as duas páginas
   * mostravam o mesmo conceito por duas implementações, e divergiam quando um
   * saldo vinha `undefined` (uma somava NaN, a outra 0). Saldo ausente conta
   * como 0: um hero com "R$ NaN" é pior que um total otimista por uma conta.
   * @param {{onBudget?: Array<{name?: string, balance?: number}>, offBudget?: Array<{name?: string, balance?: number}>}} [accounts]
   * @returns {number} centavos
   */
  // Descrição do que `liveNetWorth` (e a série persistida em lib/state.js
  // `buildMonthlyReport`, que aplica o mesmo filtro) realmente soma. Mora aqui,
  // colado na função, porque descrição de número segue a mesma lei do número:
  // uma só. Relatórios dizia "soma de todas as contas" — não são todas, USD fica
  // de fora — e Contas dizia "excluindo USD" sem mencionar imóvel e
  // financiamento. Cada tela afirmava a metade que a outra omitia.
  var NET_WORTH_SCOPE = 'Tudo o que você tem menos tudo o que deve: contas, investimentos, '
    + 'previdência, FGTS e imóvel, menos cartões e financiamentos. '
    + 'Contas em dólar só entram quando há cotação oficial (PTAX).';
  if (localeContext) NET_WORTH_SCOPE = localeContext.t('netWorthScope');

  /** Cotação utilizável (BRL por US$): número finito e positivo.
   * @param {any} ptax @returns {boolean} */
  function validPtax(ptax) {
    return typeof ptax === 'number' && isFinite(ptax) && ptax > 0;
  }

  /** Centavos de dólar → centavos de real pela PTAX, com o sinal do saldo.
   * Sem cotação válida devolve `null` — nunca NaN nem zero silencioso.
   * @param {number} usdCents @param {number|null|undefined} ptax @returns {number|null} */
  function usdToBRL(usdCents, ptax) {
    if (!validPtax(ptax) || typeof usdCents !== 'number' || !isFinite(usdCents)) return null;
    return Math.round(usdCents * /** @type {number} */ (ptax));
  }

  /** Soma, em centavos de dólar, das contas em USD (saldo ausente conta 0).
   * @param {{onBudget?: any[], offBudget?: any[]}} [accounts]
   * @returns {{total: number, count: number}} */
  function usdAccountsTotal(accounts) {
    var all = ((accounts && accounts.onBudget) || []).concat((accounts && accounts.offBudget) || [])
      .filter(function (a) { return isUSDAccount(a.name); });
    return {
      count: all.length,
      total: all.reduce(function (sum, a) { return sum + (a.balance == null ? 0 : a.balance); }, 0),
    };
  }

  /**
   * Fonte única do patrimônio: BRL somado como sempre, mais as contas em USD
   * convertidas pela PTAX (com o sinal do saldo) quando há cotação. Sem cotação
   * as contas em USD ficam de fora (`usdBRL: null`) e a tela mantém o aviso.
   * @param {{onBudget?: Array<{name:string,balance:number|null}>, offBudget?: Array<{name:string,balance:number|null}>, usdSnapshotTotal?: number}} [accounts]
   * @param {number|null} [ptax] BRL por US$
   * @returns {{brl: number, usd: number, usdCount: number, usdBRL: number|null, total: number}}
   */
  function netWorthParts(accounts, ptax) {
    var onBudget = (accounts && accounts.onBudget) || [];
    var offBudget = (accounts && accounts.offBudget) || [];
    var brl = onBudget.concat(offBudget)
      .filter(function (a) { return !isUSDAccount(a.name); })
      .reduce(function (sum, a) { return sum + (a.balance == null ? 0 : a.balance); }, 0);
    var usd = usdAccountsTotal(accounts);
    // Retrato antigo de mês fechado só tem o agregado USD: vale no total, sem conta.
    var closing = accounts && accounts.usdSnapshotTotal;
    if (typeof closing === 'number' && isFinite(closing)) {
      usd.total = closing;
      usd.count = Math.max(usd.count, 1);
    }
    var usdBRL = usd.count ? usdToBRL(usd.total, ptax) : null;
    return { brl: brl, usd: usd.total, usdCount: usd.count, usdBRL: usdBRL, total: brl + (usdBRL == null ? 0 : usdBRL) };
  }

  /** @param {{onBudget?: Array<{name:string,balance:number|null}>, offBudget?: Array<{name:string,balance:number|null}>}} [accounts]
   * @param {number|null} [ptax] cotação para somar as contas em USD; sem ela, só BRL */
  function liveNetWorth(accounts, ptax) {
    return netWorthParts(accounts, ptax).total;
  }

  // ─── ADERÊNCIA AO BIG 4 ───────────────────────────────────────────────────

  /**
   * Como resumir a aderência ao Plano Consciente num número só: sequência viva vence a
   * média agregada da janela (Housel, "razoável > racional" — o que sustenta o
   * plano é a repetição). Quem lê é o e-mail Plano Consciente (`_adherenceLine`),
   * que só FRASEIA o resultado.
   *
   * `kind` é `none` sem mês fechado com veredito (`maxOk <= 0`), `streak` com
   * pelo menos um mês seguido com todos os pilares na meta, `score` caso
   * contrário. `hasGuiltFree` viaja junto porque o consumidor precisa saber se
   * são 3 ou 4 pilares para redigir o texto — nunca cravar "4".
   * @param {{streak?: number, adherenceScore?: number, okCount?: number, maxOk?: number, hasGuiltFree?: boolean}|null|undefined} big4
   * @returns {{kind: 'none'|'streak'|'score', streak: number, score: number, okCount: number, maxOk: number, hasGuiltFree: boolean|null}}
   */
  function adherenceStanding(big4) {
    var maxOk   = (big4 && big4.maxOk) || 0;
    var streak  = (big4 && big4.streak) || 0;
    var score   = (big4 && big4.adherenceScore) || 0;
    var okCount = (big4 && big4.okCount) || 0;
    var hasGuiltFree = big4 && typeof big4.hasGuiltFree === 'boolean' ? big4.hasGuiltFree : null;
    var kind = /** @type {'none'|'streak'|'score'} */ (maxOk <= 0 ? 'none' : (streak >= 1 ? 'streak' : 'score'));
    return { kind: kind, streak: streak, score: score, okCount: okCount, maxOk: maxOk, hasGuiltFree: hasGuiltFree };
  }

  /**
   * Pilar de PISO (Investimentos, Reserva) sem compromisso no mês: alvo em reais
   * zero e nada aportado. O veredito continua `ok` — mês sem aporte agendado tem
   * alvo R$ 0 —, mas "OK" num 0% contra 0% afirma uma meta que não existiu; quem
   * exibe o pilar troca o veredito por "sem aporte agendado", neutro. Fonte única
   * da regra para a página Plano (`web/plano-model.js`) e os e-mails.
   *
   * `targetKind` é o discriminador; sem ele (payload antigo), `targetAmount`
   * presente indica alvo em reais.
   * @param {{targetKind?: string, targetAmount?: number|null, amount?: number}|null|undefined} pillar
   * @param {string} mode `floor` (piso) ou `cap` (teto)
   * @returns {boolean}
   */
  /**
   * Catálogo dos pilares do Plano Consciente: a fonte ÚNICA do nome e da régua.
   * Cada tela e cada e-mail montava a própria lista, e foi assim que "Gasto livre"
   * virou "G. livre" em três delas e a Reserva virou "Economias" no resumo da IA.
   * `key` é a chave do payload; `seg` é a do gráfico (`--seg-*`); `rule` é como o
   * pilar é julgado — teto para gasto, alvo para aporte.
   */
  var PILLARS = [
    { key: 'fixed',     seg: 'fixos', label: 'Fixos',         rule: 'teto' },
    { key: 'guiltFree', seg: 'guilt', label: 'Gasto livre',   rule: 'teto' },
    { key: 'investment', seg: 'inv',  label: 'Investimentos', rule: 'alvo' },
    { key: 'savings',   seg: 'res',   label: 'Reserva',       rule: 'alvo' },
  ];
  if (localeContext) PILLARS = PILLARS.map(function (pillar) {
    return { ...pillar, label: localeContext.t('pillars.' + pillar.key) };
  });

  /** Nome do pilar pela chave do payload ou pela do gráfico. Sem abreviar: o nome
   * é o mesmo no celular e no desktop (decisão de 15/09/2026).
   * @param {string} key @returns {string} */
  function pillarLabel(key) {
    for (var i = 0; i < PILLARS.length; i++) {
      if (PILLARS[i].key === key || PILLARS[i].seg === key) return message('pillars.' + PILLARS[i].key, PILLARS[i].label);
    }
    return '';
  }

  function isNoCommitmentPillar(pillar, mode) {
    if (!pillar || mode !== 'floor') return false;
    var absoluteTarget = pillar.targetKind ? pillar.targetKind === 'amount' : pillar.targetAmount != null;
    return absoluteTarget && pillar.targetAmount === 0 && pillar.amount === 0;
  }

  /** @param {string} key @param {any} pillar */
  function isJudgedPillar(key, pillar) {
    var mode = key === 'investment' || key === 'savings' ? 'floor' : 'cap';
    return pillar?.ok != null && !isNoCommitmentPillar(pillar, mode);
  }

  /** @param {any} pillars @param {string[]} [keys] */
  function countPillarsOnTrack(pillars, keys = ['fixed', 'guiltFree', 'savings', 'investment']) {
    var judged = keys.filter(key => isJudgedPillar(key, pillars?.[key]));
    var off = judged.filter(key => !pillars[key].ok);
    return { ok: judged.length - off.length, total: judged.length, off };
  }

  function _pillarUnavailableText(reason) {
    if (reason === 'no_income') return message('pillars.noIncome', 'Sem receita-base');
    if (reason === 'account_missing') return message('pillars.accountMissing', 'Conta não encontrada');
    if (reason === 'unsupported_currency') return message('pillars.unsupportedCurrency', 'Moeda incompatível');
    if (reason === 'categories_not_found') return message('pillars.categoriesMissing', 'Categorias não encontradas');
    return message('pillars.notConfigured', 'Não configurado');
  }

  /** Frase de um pilar em mês futuro: o plano contra a meta (ver `pillarStatus`).
   * @param {{amount?: number}} pillar @param {string} mode
   * @param {number} margin
   * @returns {{text: string, tone: 'ok'|'warn'|'bad'|'mute', margin: number|null}} */
  function _pillarPlanStatus(pillar, mode, margin) {
    // Plano só tem dois tons: cabe ou não cabe. O âmbar de "chegando perto" é
    // aviso sobre gasto em curso, e orçar perto do teto é planejar, não escorregar.
    var planTone = /** @type {'ok'|'bad'} */ (margin >= 0 ? 'ok' : 'bad');
    if (mode === 'cap') {
      if (pillar.amount === 0) return { text: message('pillars.plan.noBudget', 'Sem orçado neste mês'), tone: 'mute', margin: null };
      var cap = margin === 0 ? message('pillars.plan.atCap', 'Orçado no teto')
        : margin > 0 ? message('pillars.plan.withinCap', 'Cabe no teto, folga de ' + fmtBRL(margin), { amount: fmtBRL(margin) })
        : message('pillars.plan.aboveCap', 'Orçado ' + fmtBRL(Math.abs(margin)) + ' acima do teto', { amount: fmtBRL(Math.abs(margin)) });
      return { text: cap, tone: planTone, margin: margin };
    }
    var floor = margin >= 0 ? message('pillars.plan.floorCovered', 'Agendado cobre o alvo')
      : message('pillars.plan.floorShort', 'Agendado fica ' + fmtBRL(Math.abs(margin)) + ' abaixo do alvo', { amount: fmtBRL(Math.abs(margin)) });
    return { text: floor, tone: planTone, margin: margin };
  }

  /**
   * Frase e tom de um pilar do Plano Consciente — fonte única da página Plano e dos e-mails.
   *
   * Mês em andamento fala no prospectivo, porque o número ainda muda: "R$ X até o
   * limite", "Faltam R$ X para a meta", "até agora". Mês fechado dá veredito
   * assentado: "R$ X abaixo do limite", "Meta atingida", "Excedeu R$ X" (CLAUDE.md,
   * "Mês em andamento não é mês fechado").
   *
   * Sem margem NÃO é margem zero: `margin` vem `null` quando falta base (receita
   * zerada, pilar sem alvo em reais), e `null >= 0` é true em JavaScript — o ramo
   * de piso anunciava "Meta atingida" sobre pilar que ninguém avaliou. A causa é a
   * receita quando ela falta, e só então o motivo do pilar.
   *
   * `tone` segue o estado do pilar (`warn` é o âmbar de aproximação do teto), não o
   * sinal. `margin` é a folga assinada em centavos: positiva é folga (teto) ou
   * excedente de aporte (piso).
   * @param {{amount?: number, pct?: number|null, target?: number|null, targetAmount?: number|null,
   *   targetKind?: string, ok?: boolean|null, state?: string, reason?: string|null}|null|undefined} pillar
   *
   * `plan` é o mês futuro: `amount` é o ORÇADO (ou o aporte agendado), porque
   * realizado não existe. A frase fala do plano — quanto do teto ele ocupa,
   * quanto do alvo o agendamento cobre —, nunca do que aconteceu.
   * @param {{mode: string, isCurrent: boolean, income?: number|null, plan?: boolean,
   *   concise?: boolean}} opts
   * @returns {{text: string, tone: 'ok'|'warn'|'bad'|'mute', margin: number|null}}
   */
  function pillarStatus(pillar, opts) {
    var mode = opts.mode;
    var isCurrent = opts.isCurrent;
    if (!pillar || pillar.ok == null) {
      return { text: _pillarUnavailableText(pillar && pillar.reason), tone: 'mute', margin: null };
    }
    if (mode === 'floor' && pillar.amount < 0) return { text: message('pillars.netWithdrawal', 'Resgate líquido'), tone: 'bad', margin: null };
    if (isNoCommitmentPillar(pillar, mode)) return { text: message('pillars.noScheduledContribution', 'Sem aporte agendado'), tone: 'mute', margin: null };
    var income = opts.income;
    var hasBase = typeof income === 'number' && income > 0;
    var measurable = Number.isFinite(pillar.amount) && Number.isFinite(pillar.pct)
      && Number.isFinite(pillar.target) && Number.isFinite(pillar.targetAmount);
    if (!hasBase || !measurable) {
      return { text: _pillarUnavailableText(hasBase ? pillar.reason : 'no_income'), tone: 'mute', margin: null };
    }
    var margin = mode === 'cap' ? pillar.targetAmount - pillar.amount : pillar.amount - pillar.targetAmount;
    var tone = /** @type {'ok'|'warn'|'bad'} */ (pillar.state === 'warn' ? 'warn' : (pillar.ok ? 'ok' : 'bad'));
    if (opts.plan) return _pillarPlanStatus(pillar, mode, margin);
    // Página Plano: a coluna Teto/alvo já nomeia a regra e o cabeçalho/badge do
    // mês já carrega a temporalidade. O texto fica valor + direção ("R$ X
    // acima"), sem repetir "teto do pilar" nem "até agora" em cada linha.
    // E-mails seguem na frase completa (sem `concise`), onde não há esse
    // contexto visual ao redor.
    if (opts.concise) {
      var short;
      if (mode === 'cap') {
        short = margin === 0 ? message('pillars.short.atCap', 'No teto')
          : margin > 0 ? message('pillars.short.belowCap', fmtBRL(margin) + ' abaixo', { amount: fmtBRL(margin) })
          : message('pillars.short.aboveCap', fmtBRL(Math.abs(margin)) + ' acima', { amount: fmtBRL(Math.abs(margin)) });
      } else {
        short = margin >= 0 ? message('pillars.short.targetReached', 'Alvo atingido')
          : message('pillars.short.belowTarget', 'Faltam ' + fmtBRL(Math.abs(margin)), { amount: fmtBRL(Math.abs(margin)) });
      }
      return { text: short, tone: tone, margin: margin };
    }
    var text;
    if (mode === 'cap') {
      if (margin === 0) text = message(isCurrent ? 'pillars.atCapCurrent' : 'pillars.atCapClosed', isCurrent ? 'No teto até agora' : 'No teto');
      else if (margin > 0) text = message(isCurrent ? 'pillars.belowCapCurrent' : 'pillars.belowCapClosed', fmtBRL(margin) + (isCurrent ? ' até o teto' : ' abaixo do teto'), { amount: fmtBRL(margin) });
      else text = message(isCurrent ? 'pillars.aboveCapCurrent' : 'pillars.aboveCapClosed', 'Excedeu ' + fmtBRL(Math.abs(margin)) + (isCurrent ? ' até agora' : ''), { amount: fmtBRL(Math.abs(margin)) });
    } else if (margin >= 0) {
      text = message(isCurrent ? 'pillars.targetReachedCurrent' : 'pillars.targetReachedClosed', isCurrent ? 'Alvo atingido até agora' : 'Alvo atingido');
    } else {
      var legacyText = isCurrent
        ? 'Faltam ' + fmtBRL(Math.abs(margin)) + ' para o alvo'
        : fmtBRL(Math.abs(margin)) + ' abaixo do alvo';
      text = message(isCurrent ? 'pillars.belowTargetCurrent' : 'pillars.belowTargetClosed', legacyText, { amount: fmtBRL(Math.abs(margin)) });
    }
    return { text: text, tone: tone, margin: margin };
  }

  return {
    createForLocale: createFormatters,
    FONT_FAMILY: FONT_FAMILY,
    FONT_STACK: FONT_STACK,
    formatBRL: localeContext ? function (value, options) { return formatBRL(value, { locale: locale, ...options }); } : formatBRL,
    formatBRLCompact: localeContext ? function (value, options) { return formatBRLCompact(value, { locale: locale, ...options }); } : formatBRLCompact,
    maskDocuments: maskDocuments,
    isUSDAccount: isUSDAccount,
    accountCurrency: accountCurrency,
    fmtBRL: fmtBRL,
    fmtBRLCompact: fmtBRLCompact,
    fmtReaisInteiros: fmtReaisInteiros,
    fmtUSD: fmtUSD,
    fmtSignedUSD: fmtSignedUSD,
    fmtPtax: fmtPtax,
    usdToBRL: usdToBRL,
    validPtax: validPtax,
    netWorthParts: netWorthParts,
    usdAccountsTotal: usdAccountsTotal,
    parseFormattedMoney: parseFormattedMoney,
    fmtSigned: fmtSigned,
    signedValue: signedValue,
    fmtMoneyReais: fmtMoneyReais,
    MONTH_PT: MONTH_PT,
    daysInMonth: daysInMonth,
    addMonths: addMonths,
    todayMonth: todayMonth,
    todayISO: todayISO,
    isFutureDate: isFutureDate,
    monthRegime: monthRegime,
    monthNavCeiling: monthNavCeiling,
    prevMonth: prevMonth,
    nextMonth: nextMonth,
    monthLabel: monthLabel,
    monthRange: monthRange,
    fmtDayMonth: fmtDayMonth,
    fmtDateRange: fmtDateRange,
    fmtCollected: fmtCollected,
    fmtDayHeader: fmtDayHeader,
    fmtDateFull: fmtDateFull,
    fmtDateTime: fmtDateTime,
    fmtMonths: fmtMonths,
    fmtMonthsNumber: fmtMonthsNumber,
    pct: pct,
    fmtPercent: fmtPercent,
    fmtPoints: fmtPoints,
    fmtDecimal: fmtDecimal,
    fmtMultiple: fmtMultiple,
    liveNetWorth: liveNetWorth,
    NET_WORTH_SCOPE: NET_WORTH_SCOPE,
    PILLARS: PILLARS,
    pillarLabel: pillarLabel,
    adherenceStanding: adherenceStanding,
    isNoCommitmentPillar: isNoCommitmentPillar,
    isJudgedPillar: isJudgedPillar,
    countPillarsOnTrack: countPillarsOnTrack,
    pillarStatus: pillarStatus,
  };
});
