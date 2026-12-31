'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.join(__dirname, '..');

// Guardião do CONTEXT.md — a lei "um conceito, um nome".
//
// `tests/rotulos-canonicos.test.js` guarda o mesmo rótulo entregando conceitos
// diferentes. Este guarda o contrário: o mesmo conceito com nomes diferentes por
// superfície, que foi o estado medido em 15/09/2026 — 24 conceitos com mais de um
// nome, entre eles "A orçar" × "A alocar" para o MESMO valor do Envelope e
// "Atrasado" × "Vencido" × "em atraso" para o mesmo agendamento.
//
// O universo é TEXTO EXIBIDO: literais de string do JS (extraídos com o scanner do
// TypeScript, não com regex sobre o fonte — comentário e nome de variável não contam),
// os parciais HTML e o prompt do LLM. Nome de variável, classe CSS, chave de payload e
// rota ficam de fora de propósito: o CONTEXT.md diz que `_Evitar_` vale para o que o
// usuário lê.
//
// RATCHET: o plano de vocabulário (PLAN.md) troca os termos por fases. Até lá, cada
// termo evitado tem um teto igual à contagem do dia em que o guardião nasceu. A
// contagem só pode CAIR, e quando cai o teto desce junto, no mesmo PR — senão o
// arquivo vira um registro de intenção em vez de um guardião.

const SOURCE_DIRS = ['web', 'email', 'actual', 'integrations', 'config', 'lib',
  'daemon', 'orchestration', 'pluggy', 'prompts', 'locales/pt-BR', 'locales/pt-BR-tars'];
// site/ é opcional em cópias do repositório (ex.: espelho público): só entra quando existe.
const SITE_DIR = 'site';
const HAS_SITE = fs.existsSync(path.join(ROOT, SITE_DIR));
const SEM_SITE = 'site ausente nesta cópia';
const SOURCE_FILES = ['sync.js'];
// Prompts em inglês usam o vocabulário canônico inglês (a tabela bilíngue do
// CONTEXT.md, § glossário). O guardião PT mede texto em português; o inglês tem
// a própria lista (EN_EVITAR) e varre `locales/en`, `locales/en-tars` e `prompts/en`.
const SKIP = /node_modules|[/\\](icons|fonts)[/\\]|[/\\]prompts[/\\]en[/\\]/;

// Ocorrências que o guardião não conta, com o motivo. Uma entrada morta (que não casa
// com nada) FALHA: allowlist sem alvo é dívida escondida.
const ALLOWLIST = [
  { term: 'fora dos pilares', snippet: 'fica fora dos pilares e aparece no detalhe', motivo: 'previdência que os pilares não medem, não o grupo Outros' },
  { file: 'email/quotes.js', motivo: 'citação de autor — texto de terceiro, não vocabulário nosso' },
  { file: 'locales/pt-BR/quotes.json', motivo: 'mesmas citações de autor extraídas de email/quotes.js; não nomeiam conceitos da interface' },
  { term: 'renda', snippet: 'Dívida na renda', motivo: 'nome do indicador, alinhado à referência do BCB' },
  { term: 'renda', snippet: 'dívida na renda', motivo: 'idem, em log e tooltip' },
  { term: 'renda', snippet: 'mposto de renda', motivo: 'nome do tributo (IRPF), não o conceito de Receita' },
  { term: 'subfinanciado', snippet: 'subFinanciado', motivo: 'chave do tipo de alerta, não texto de tela' },
  { term: 'economias', file: 'actual/big4.js', motivo: 'fallback de nome de conta/categoria — dado de configuração, não texto' },
  { term: 'economias', file: 'actual/forecast.js', motivo: 'idem' },
  { term: 'economias', file: 'actual/insights.js', motivo: 'idem' },
  { term: 'economias', file: 'web/components.js', motivo: 'chave de casamento do avatar da conta' },
  { term: 'CSP', file: 'daemon/http.js', motivo: 'rota do relatório de Content-Security-Policy, outro CSP' },
  { term: 'custos', file: 'site/index.html', motivo: 'preço de serviço de terceiro (Pluggy, LLM), não despesa do orçamento' },
  { term: 'previsto', snippet: 'saldo previsto', motivo: 'Saldo previsto do mês é termo do CONTEXT.md: soma orçado ao agendado, não é o Agendado' },
  { term: 'efetivo', snippet: 'não é a taxa efetiva', motivo: 'taxa efetiva de juros do contrato, não a receita efetiva' },
  { term: 'previsto', file: 'integrations/llm/tool-schema.js', snippet: 'propriedade não prevista', motivo: 'mensagem de validação de esquema (propriedade fora do contrato), não projeção' },
  { term: 'Xfers', snippet: '"xfer" casa', motivo: 'nome real do grupo no Actual, citado para explicar o casamento' },
  { term: 'estabelecimento', file: 'locales/pt-BR/config.json', snippet: 'provável Estabelecimento/Merchant', motivo: 'nome da propriedade na tela do Atalhos do iPhone, não rótulo nosso' },
  { term: 'estabelecimento', file: 'web/captura-config-model.js', motivo: 'chave do contrato JSON da captura, exibida como o campo que a pessoa preenche' },
  { term: 'depósito', file: 'locales/pt-BR/holerite.json', snippet: 'Lançar depósitos', motivo: 'depósito de FGTS e previdência é o termo do holerite, não o Aporte do Plano' },
  { term: 'demonstrativo de pagamento', file: 'locales/pt-BR/holerite.json', snippet: 'A empresa pode chamá-lo', motivo: 'aviso único de sinônimo na importação do holerite' },
  { term: 'contracheque', file: 'locales/pt-BR/holerite.json', snippet: 'A empresa pode chamá-lo', motivo: 'aviso único de sinônimo na importação do holerite' },
  // Valores do contrato `desconto: folha` e token de rodapé do PDF, não texto exibido.
  { term: 'folha', file: 'actual/comprometimento.js', motivo: 'valor do contrato (desconto: folha), não texto de tela' },
  { term: 'folha', file: 'actual/contratos-divida.js', motivo: 'valor do contrato (desconto: folha), não texto de tela' },
  { term: 'folha', file: 'actual/divida-extrato.js', motivo: 'valor do contrato (desconto: folha), não texto de tela' },
  { term: 'folha', file: 'actual/divida-ou-reserva.js', motivo: 'valor do contrato (desconto: folha), não texto de tela' },
  { term: 'folha', file: 'actual/holerite.js', motivo: 'valor do contrato (desconto: folha) e token de rodapé do PDF' },
  { term: 'folha', file: 'integrations/llm/extract-statement.js', motivo: 'enumerador do contrato de extração (folha ou conta)' },
  // Prompts e descrições do MCP estão fora do texto que o usuário lê.
  { file: 'prompts/extrato-divida.prompt', motivo: 'prompt do LLM, não texto exibido ao usuário' },
  { file: 'prompts/holerite.prompt', motivo: 'prompt do LLM, não texto exibido ao usuário' },
  { file: 'daemon/ferramentas/modulos/35-caixa-orcado-previsto-realizado.js', snippet: 'retenções elegíveis da folha: todo desconto', motivo: 'contrato de saída (escopo econômico), não texto de tela' },
  { file: 'daemon/ferramentas/modulos/35-caixa-orcado-previsto-realizado.js', snippet: 'descontos da folha que são consumo', motivo: 'contrato de saída (escopo econômico), não texto de tela' },
  { file: 'daemon/ferramentas/modulos/35-caixa-orcado-previsto-realizado.js', snippet: 'poupança na folha: previdência do participante', motivo: 'contrato de saída (escopo econômico), não texto de tela' },
  { file: 'daemon/ferramentas/modulos/35-caixa-orcado-previsto-realizado.js', snippet: 'último mês com folha como referência', motivo: 'contrato de saída (escopo econômico), não texto de tela' },
  { file: 'daemon/ferramentas/modulos/35-caixa-orcado-previsto-realizado.js', snippet: 'Com visao economica ou ambas, acrescenta por mês o bloco economica', motivo: 'descrição da tool MCP, não texto de tela' },
  { file: 'daemon/ferramentas/modulos/76-irpf-simular.js', snippet: 'realized usa só as folhas disponíveis até hoje', motivo: 'descrição da tool MCP, não texto de tela' },
  { file: 'daemon/ferramentas/modulos/77-irpf-deducoes.js', snippet: 'INSS e previdência da folha já entram no ajuste pelos holerites', motivo: 'descrição da tool MCP, não texto de tela' },
  { file: 'daemon/ferramentas/modulos/78-conciliacao-remuneracao.js', snippet: 'Liga cada folha de pagamento ao crédito bancário', motivo: 'descrição da tool MCP, não texto de tela' },
  { file: 'daemon/ferramentas/modulos/78-conciliacao-remuneracao.js', snippet: 'competence (padrão): competência da folha; availability', motivo: 'descrição de campo da tool MCP, não texto de tela' },
  { file: 'daemon/ferramentas/modulos/95-indicadores-financeiros.js', snippet: 'ajuste da folha regular (bruto', motivo: 'contrato de saída (fórmula), não texto de tela' },
  { file: 'daemon/ferramentas/modulos/95-indicadores-financeiros.js', snippet: 'consumo da folha − parcela conciliada', motivo: 'contrato de saída (fórmula), não texto de tela' },
  { file: 'daemon/ferramentas/modulos/95-indicadores-financeiros.js', snippet: 'previdência de folha extraordinária', motivo: 'contrato de saída (fórmula), não texto de tela' },
  { file: 'daemon/ferramentas/modulos/95-indicadores-financeiros.js', snippet: 'mediana de 3 meses fechados + folha', motivo: 'contrato de saída (fórmula/escopo), não texto de tela' },
  { file: 'daemon/ferramentas/modulos/95-indicadores-financeiros.js', snippet: 'fora da despesa de caixa e da folha', motivo: 'contrato de saída (fórmula), não texto de tela' },
  { file: 'daemon/ferramentas/modulos/95-indicadores-financeiros.js', snippet: 'ajuste da folha REGULAR', motivo: 'contrato de saída (escopo), não texto de tela' },
  { file: 'daemon/ferramentas/modulos/95-indicadores-financeiros.js', snippet: 'consumo da folha + parcela conciliada', motivo: 'contrato de saída (escopo), não texto de tela' },
  { file: 'daemon/ferramentas/modulos/95-indicadores-financeiros.js', snippet: 'previdência extraordinária da folha + patrocinadora', motivo: 'contrato de saída (escopo), não texto de tela' },
  { file: 'daemon/ferramentas/modulos/95-indicadores-financeiros.js', snippet: 'descontos da folha ÷ income.pillarBase', motivo: 'contrato de saída (escopo), não texto de tela' },
  { file: 'daemon/ferramentas/modulos/95-indicadores-financeiros.js', snippet: '3 meses fechados + folha; não usa income.effective', motivo: 'contrato de saída (escopo), não texto de tela' },
  { file: 'daemon/ferramentas/modulos/95-indicadores-financeiros.js', snippet: 'com o ajuste só da folha regular', motivo: 'descrição da tool MCP, não texto de tela' },
  { file: 'daemon/ferramentas/modulos/99-auditoria-conciliacao.js', snippet: 'o líquido de cada folha confronta um crédito individual', motivo: 'descrição da tool MCP, não texto de tela' },
  { file: 'daemon/ferramentas/modulos/99-auditoria-conciliacao.js', snippet: 'disputado por duas folhas, conta/data sem vínculo', motivo: 'descrição da tool MCP, não texto de tela' },
  { file: 'daemon/mcp-irpf-simular.js', snippet: 'realized: só folhas até hoje', motivo: 'descrição de campo da tool MCP, não texto de tela' },
  { file: 'daemon/mcp-plano-defs.js', snippet: 'retencoes-folha (descontos da folha', motivo: 'descrição da tool MCP, não texto de tela' },
  { file: 'daemon/mcp-plano-defs.js', snippet: 'ajuste-folha-ultimo-mensal (salário ainda pendente', motivo: 'descrição da tool MCP, não texto de tela' },
  { file: 'daemon/mcp-plano-defs.js', snippet: 'Sem folha não há parcela de folha', motivo: 'descrição da tool MCP, não texto de tela' },
  { file: 'daemon/mcp-plano-defs.js', snippet: 'previdencia-em-folha (sem conta de investimento)', motivo: 'valor do contrato MCP' },
  { file: 'daemon/mcp-plano-defs.js', snippet: 'sem a previdência descontada nessas folhas', motivo: 'descrição da tool MCP, não texto de tela' },
  { file: 'daemon/mcp-plano-defs.js', snippet: 'previdência descontada em folha extraordinária', motivo: 'descrição da tool MCP, não texto de tela' },
  { file: 'daemon/mcp-plano-defs.js', snippet: 'principal comprovado do consignado da folha', motivo: 'descrição da tool MCP, não texto de tela' },
  { file: 'daemon/mcp-plano-defs.js', snippet: 'retenções da folha aplicadas', motivo: 'descrição da tool MCP, não texto de tela' },
];

function listFiles(dirs = HAS_SITE ? [...SOURCE_DIRS, SITE_DIR] : SOURCE_DIRS, files = SOURCE_FILES, skip = SKIP) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (skip.test(p)) continue;
      if (entry.isDirectory()) walk(p);
      else if (/\.(js|html|prompt|json|txt)$/.test(entry.name)) out.push(p);
    }
  };
  for (const dir of dirs) walk(path.join(ROOT, dir));
  for (const f of files) out.push(path.join(ROOT, f));
  return out;
}

// Literal sem espaço que parece seletor, rota ou chave (`rel-xfers`, `grade-row--free`,
// `/api/big4`) é CÓDIGO, e o CONTEXT.md não rege código. Texto exibido de uma palavra
// só (`Outros`, `Vencido`) não tem esses caracteres e continua valendo.
function looksLikeIdentifier(text) {
  return !/\s/.test(text) && /[-/#:.]/.test(text);
}

/** Atributos de HTML que o usuário lê. O resto (id, class, data-*) é código. */
const TEXT_ATTRS = /\b(?:aria-label|aria-description|title|placeholder|alt|data-tooltip)\s*=\s*"([^"]*)"/gi;

/** Trechos de texto exibido de um arquivo, com a linha de origem. */
function displayedText(file) {
  const src = fs.readFileSync(file, 'utf8');
  const rel = path.relative(ROOT, file);
  if (file.endsWith('.json')) {
    const out = [];
    const collect = value => {
      if (typeof value === 'string') out.push({ rel, text: value, line: 1 });
      else if (value && typeof value === 'object') Object.values(value).forEach(collect);
    };
    collect(JSON.parse(src));
    return out;
  }
  if (file.endsWith('.js')) {
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const out = [];
    const visit = (node) => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
        || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
        if (!looksLikeIdentifier(node.text)) {
          out.push({ rel, text: node.text, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    return out;
  }
  if (!file.endsWith('.html')) {
    return src.split('\n').map((text, i) => ({ rel, text, line: i + 1 }));
  }
  const out = [];
  src.replace(/<!--[\s\S]*?-->/g, ' ').split('\n').forEach((line, i) => {
    // Texto entre tags, mais os atributos que viram texto na tela ou no leitor.
    const visible = line.replace(/<[^>]*>/g, ' ');
    if (visible.trim()) out.push({ rel, text: visible, line: i + 1 });
    for (const m of line.matchAll(TEXT_ATTRS)) out.push({ rel, text: m[1], line: i + 1 });
  });
  return out;
}

/** Termos do CONTEXT.md: `**Termo**:` + definição + `_Evitar_: a, b (nota)`. */
function readGlossary() {
  const src = fs.readFileSync(path.join(ROOT, 'CONTEXT.md'), 'utf8');
  const terms = [];
  let current = null;
  for (const line of src.split('\n')) {
    // Um título abre escopo próprio: o `_Evitar_` da introdução de uma seção é da
    // seção. Sem isso ele sobrescrevia a lista do último termo da seção anterior,
    // e os termos dela deixavam de ser medidos, calados.
    if (line.startsWith('## ')) {
      current = { name: line.slice(3).trim(), definition: [], avoid: [], section: true };
      terms.push(current);
      continue;
    }
    const head = line.match(/^\*\*(.+?)\*\*(?:\s*\/\s*\*\*(.+?)\*\*)?:\s*$/);
    if (head) {
      current = { name: head[1], definition: [], avoid: [] };
      terms.push(current);
      continue;
    }
    if (!current) continue;
    const avoid = line.match(/^_Evitar_:\s*(.+)$/);
    if (avoid) {
      // Entrada com parêntese é juízo humano (depende da frase) e não é medida.
      current.avoid = avoid[1].split(',').map(s => s.trim())
        .filter(s => s && !s.includes('('));
      continue;
    }
    if (line.trim()) current.definition.push(line.trim());
  }
  return terms;
}

const LETTER = '[\\p{L}\\p{N}_]';
// O plural corre em TODAS as palavras da frase, não só na última: "fluxo técnico"
// precisa casar "Fluxos técnicos", que é como a frase aparece na tela. Palavra de até
// duas letras fica de fora (o "a" de "a alocar" não vira "as").
function phraseRegex(phrase) {
  const body = phrase.trim().split(/\s+/).map((w) => {
    const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (w.length >= 3 && w.endsWith('o')) return `${escaped.slice(0, -1)}(?:o|a)s?`;
    return w.length >= 3 && /\p{L}$/u.test(w) ? `${escaped}s?` : escaped;
  }).join('\\s+');
  return new RegExp(`(?<!${LETTER})${body}(?!${LETTER})`, 'giu');
}

function isAllowed(term, hit) {
  return ALLOWLIST.some(a => (!a.term || a.term === term)
    && (!a.file || hit.rel === a.file)
    && (!a.snippet || hit.text.includes(a.snippet)));
}

/** term -> [{rel, line, text}] */
function scan() {
  const glossary = readGlossary();
  const terms = new Map();
  for (const t of glossary) for (const a of t.avoid) if (!terms.has(a)) terms.set(a, phraseRegex(a));
  const hits = new Map([...terms.keys()].map(k => [k, []]));
  const allowed = new Set();
  for (const file of listFiles()) {
    for (const chunk of displayedText(file)) {
      for (const [term, re] of terms) {
        re.lastIndex = 0;
        const found = chunk.text.match(re);
        if (!found) continue;
        if (isAllowed(term, chunk)) {
          ALLOWLIST.forEach((a, i) => {
            if ((!a.term || a.term === term) && (!a.file || chunk.rel === a.file)
              && (!a.snippet || chunk.text.includes(a.snippet))) allowed.add(i);
          });
          continue;
        }
        for (let n = 0; n < found.length; n++) {
          hits.get(term).push({ rel: chunk.rel, line: chunk.line, text: chunk.text.trim().slice(0, 100) });
        }
      }
    }
  }
  return { hits, allowed, glossary };
}

// Teto por termo evitado, medido em 15/09/2026 (Fase 0 do plano de vocabulário).
// Cada fase do plano zera os termos dela e baixa o teto aqui, no mesmo PR.
const RATCHET = require('./fixtures/vocabulario-ratchet.json');

// Termos evitados que a decisão de vocabulário aponta para outro nome.
const TERMO_CANONICO = {
  folha: 'holerite',
  folhas: 'holerite',
  'demonstrativo de pagamento': 'holerite',
  contracheque: 'holerite',
};

test('CONTEXT.md está bem formado', () => {
  const glossary = readGlossary();
  assert.ok(glossary.length >= 30, `glossário com ${glossary.length} termos — CONTEXT.md não foi lido`);
  const semDefinicao = glossary.filter(t => !t.section && t.definition.length === 0).map(t => t.name);
  assert.deepEqual(semDefinicao, [], `termo sem definição: ${semDefinicao.join(', ')}`);
});

test('nenhum termo evitado aparece acima do teto', () => {
  const { hits } = scan();
  const offenders = [];
  for (const [term, list] of hits) {
    const teto = RATCHET[term];
    assert.notEqual(teto, undefined,
      `termo "${term}" entrou no CONTEXT.md sem teto — meça e registre em tests/fixtures/vocabulario-ratchet.json`);
    if (list.length <= teto) continue;
    // Qual ocorrência é a nova, o guardião não sabe — ele conta, não versiona.
    // Lista as primeiras para a busca começar em algum lugar.
    const amostra = list.slice(0, 8).map(h => `    ${h.rel}:${h.line}  ${h.text}`).join('\n');
    const resto = list.length > 8 ? `\n    … e mais ${list.length - 8}` : '';
    const use = TERMO_CANONICO[term] ? ` (use "${TERMO_CANONICO[term]}")` : '';
    offenders.push(`"${term}"${use}: ${list.length} ocorrências, teto ${teto}\n${amostra}${resto}`);
  }
  assert.deepEqual(offenders, [],
    'termo evitado pelo CONTEXT.md voltou a crescer — use o termo canônico:\n' + offenders.join('\n'));
});

test('o teto acompanha a realidade (ratchet sem folga)', (t) => {
  const { hits } = scan();
  const orfaos = Object.keys(RATCHET).filter(term => !hits.has(term));
  assert.deepEqual(orfaos, [],
    'teto para termo que não está mais no CONTEXT.md — remova:\n' + orfaos.join('\n'));
  // Sem site/ o teto continua exato com o site presente; numa cópia sem ele, a
  // contagem só pode ter caído porque o site sumiu, não porque o termo recuou.
  if (!HAS_SITE) { t.skip(`${SEM_SITE} — o teto cobre ocorrências de site/`); return; }
  const stale = [];
  for (const [term, list] of hits) {
    const teto = RATCHET[term];
    if (teto !== undefined && list.length < teto) stale.push(`"${term}": ${list.length} agora, teto ${teto}`);
  }
  assert.deepEqual(stale, [],
    'ocorrências caíram e o teto não desceu junto — baixe em tests/fixtures/vocabulario-ratchet.json:\n'
    + stale.join('\n'));
});

test('toda entrada da allowlist tem alvo', () => {
  const { allowed } = scan();
  // Entrada que aponta para arquivo de site/ não tem alvo quando a pasta não veio.
  const mortas = ALLOWLIST.map((a, i) => ({ a, i }))
    .filter(({ a }) => HAS_SITE || !(a.file || '').startsWith(`${SITE_DIR}/`))
    .filter(({ i }) => !allowed.has(i))
    .map(({ a }) => `${a.file || ''} ${a.term || ''} ${a.snippet || ''}`.trim());
  assert.deepEqual(mortas, [],
    'entrada de allowlist sem ocorrência correspondente — remova:\n' + mortas.join('\n'));
});

test('em daemon, a exceção de folha é sempre por trecho, nunca o arquivo inteiro', () => {
  const deFolha = a => !a.term || a.term === 'folha' || a.term === 'folhas';
  const inteiras = ALLOWLIST.filter(a => a.file?.startsWith('daemon/') && deFolha(a) && !a.snippet)
    .map(a => a.file);
  assert.deepEqual(inteiras, [],
    'exceção de daemon libera o arquivo inteiro — use snippet do trecho que fica:\n' + inteiras.join('\n'));
});

// ─── Lado inglês ─────────────────────────────────────────────────────────────
// O `_Evitar_` do CONTEXT.md está em português; o equivalente inglês é esta lista,
// varrendo `locales/en`, `locales/en-tars` e `prompts/en`. Teto zero: o inglês já
// nasceu limpo desta auditoria, e "Budget goal" (modo Tracking) não casa com nada aqui.
const EN_DIRS = ['locales/en', 'locales/en-tars', 'prompts/en'];
const EN_EVITAR = [
  { phrase: 'current month', use: 'month in progress' },
  { phrase: 'discretionary', use: 'guilt-free' },
  { phrase: 'net result', use: 'monthly result / result for the period' },
  { phrase: 'net for the month', use: 'monthly result (Transactions) or net contribution (executive)' },
  { phrase: 'net for the period', use: 'result for the period' },
  { phrase: 'net spending', use: 'expenses' },
  { phrase: 'net cash outflow', use: 'cash outflow for the month' },
  { phrase: 'recurring raise', use: 'recurring income' },
  { phrase: 'monthly raise', use: 'monthly income' },
  { phrase: 'goal reached', use: 'target reached (pillar, emergency fund)' },
  { phrase: 'of goal', use: 'of target' },
  { phrase: 'contribution goal', use: 'contribution target' },
  { phrase: 'total investment target', use: 'target balance' },
];

test('inglês não usa os termos evitados da tabela bilíngue', () => {
  const found = [];
  for (const file of listFiles(EN_DIRS, [], /node_modules/)) {
    for (const chunk of displayedText(file)) {
      for (const { phrase, use } of EN_EVITAR) {
        if (new RegExp(`(?<!${LETTER})${phrase}(?!${LETTER})`, 'iu').test(chunk.text)) {
          found.push(`"${phrase}" → "${use}"  ${chunk.rel}: ${chunk.text.trim().slice(0, 90)}`);
        }
      }
    }
  }
  assert.deepEqual(found, [], 'termo evitado no inglês:\n' + found.join('\n'));
});

// ─── Tetos de expressões que nomeiam dois números ────────────────────────────
// "Líquido do mês/período" nomeou aporte líquido (executivo) e resultado (Transações);
// "Entradas/Saídas" só existem nos filtros de Transações e de Agendamentos e nas colunas do
// fluxo do período de historico_saldo/fluxo_caixa_diario (o mesmo par de números do extrato).
// Exato, não só teto: baixou, o número desce junto.
const FILTROS = /locales[/\\](?:pt-BR|pt-BR-tars)[/\\](?:transacoes|agendamentos)\.json$/;
const EXPRESSOES = [
  { nome: 'líquido do mês/período', re: /(?<!aportes? )\blíquid[oa]s? d[oa]s? (?:mês|meses|período)\b/giu, teto: 0 },
  { nome: 'entradas/saídas fora dos filtros', re: /(?<!\p{L})(?:entradas|saídas)(?!\p{L})/giu,
    // Inclui a frase do déficit do Plano, que nomeia o que conta como entrada, e o título da
    // barra do mês ("Entradas e usos do mês"), que mostra os dois lados.
    ignora: FILTROS, teto: 22 },
];

test('expressões ambíguas ficam no teto', () => {
  const contagem = new Map(EXPRESSOES.map(e => [e.nome, []]));
  for (const file of listFiles()) {
    for (const chunk of displayedText(file)) {
      for (const e of EXPRESSOES) {
        if (e.ignora && e.ignora.test(file)) continue;
        const n = (chunk.text.match(e.re) || []).length;
        for (let i = 0; i < n; i++) contagem.get(e.nome).push(`${chunk.rel}:${chunk.line}`);
      }
    }
  }
  for (const e of EXPRESSOES) {
    const lista = contagem.get(e.nome);
    if (!HAS_SITE) {
      // Sem site/ a contagem exata incluiria ocorrências ausentes; o teto ainda
      // vale como teto para o que sobrou fora dele.
      assert.ok(lista.length <= e.teto,
        `"${e.nome}": ${lista.length} ocorrências fora de site/, teto ${e.teto}\n  `
        + lista.slice(0, 12).join('\n  '));
      continue;
    }
    assert.equal(lista.length, e.teto,
      `"${e.nome}": ${lista.length} ocorrências, teto ${e.teto} (ajuste o teto se caiu)\n  `
      + lista.slice(0, 12).join('\n  '));
  }
});

// ─── Tabela PT/EN × catálogos ────────────────────────────────────────────────
// Para os termos que esta auditoria tocou: onde o texto PT usa o termo, o inglês da MESMA
// chave usa o par da tabela. Os demais termos da tabela ainda não têm esse cruzamento.
const TERMOS_CRUZADOS = ['Resultado do mês', 'Superávit do mês', 'Déficit do mês',
  'Saída de caixa do mês', 'Aporte líquido', 'Saldo após aportes', 'Patrimônio-alvo',
  'Mês em andamento', 'Ficou em caixa'];

function readBilingualTable() {
  const src = fs.readFileSync(path.join(ROOT, 'CONTEXT.md'), 'utf8');
  const pairs = new Map();
  for (const line of src.split('\n')) {
    const m = line.match(/^\| (.+?) \| (.+?) \|$/);
    if (m && m[1] !== 'Português (Brasil)' && !m[1].startsWith('---')) pairs.set(m[1], m[2]);
  }
  return pairs;
}

function flatten(file) {
  const out = new Map();
  const walk = (value, key) => {
    if (typeof value === 'string') out.set(key, value);
    else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) walk(v, key ? `${key}.${k}` : k);
    }
  };
  walk(JSON.parse(fs.readFileSync(file, 'utf8')), '');
  return out;
}

test('termos tocados: o inglês da mesma chave usa o par da tabela', () => {
  const table = readBilingualTable();
  for (const term of TERMOS_CRUZADOS) {
    assert.ok(table.has(term), `"${term}" sumiu da tabela PT/EN do CONTEXT.md`);
  }
  const falhas = [];
  let casos = 0;
  const dir = path.join(ROOT, 'locales');
  for (const name of fs.readdirSync(path.join(dir, 'pt-BR')).filter(n => n.endsWith('.json'))) {
    const enFile = path.join(dir, 'en', name);
    if (!fs.existsSync(enFile)) continue;
    const pt = flatten(path.join(dir, 'pt-BR', name));
    const en = flatten(enFile);
    for (const [key, ptText] of pt) {
      for (const term of TERMOS_CRUZADOS) {
        if (!ptText.toLowerCase().includes(term.toLowerCase())) continue;
        if (!en.has(key)) continue;
        casos++;
        const par = table.get(term);
        if (!(en.get(key) || '').toLowerCase().includes(par.toLowerCase())) {
          falhas.push(`${name} ${key}: PT "${term}" sem "${par}" no EN`);
        }
      }
    }
  }
  assert.ok(casos >= 5, `só ${casos} casos cruzados — o cruzamento não leu os catálogos`);
  assert.deepEqual(falhas, [], falhas.join('\n'));
});
