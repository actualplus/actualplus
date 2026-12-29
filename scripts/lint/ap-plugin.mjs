// Regras próprias do Actual+ contra padrões que a história mostra virarem defeito.
// Carregadas pelo oxlint via `jsPlugins`; o escopo de cada regra fica no próprio
// plugin (só código de produto) e a catraca em `scripts/lint-catraca.js` congela
// as ocorrências herdadas por arquivo e por regra. `html-sem-escape` não mora aqui:
// precisa dos tipos e roda na catraca (`scripts/lint/html-escape.js`).
//
// Exceção pontual: comentário na linha anterior ou na própria linha, com motivo:
//   // ap-lint-disable-next-line <regra> -- motivo
//   // ap-lint-disable-line <regra> -- motivo
// Exceção sem motivo ou que não cobre violação nenhuma reprova.

import fs from 'node:fs';
import path from 'node:path';

const rel = c => {
  const f = String(c.physicalFilename || c.filename || '').replace(/\\/g, '/');
  if (!f) return '';
  const real = p => { try { return fs.realpathSync(p); } catch { return p; } };
  const raiz = real(process.cwd());
  const absoluto = real(path.isAbsolute(f) ? f : path.resolve(raiz, f));
  return path.relative(raiz, absoluto).replace(/\\/g, '/');
};
const prod = /^(web|daemon|actual|lib|email|orchestration|pluggy|integrations)\//;
const nome = n => !n ? '' : n.type === 'Identifier' ? n.name
  : n.type === 'MemberExpression' ? (n.computed ? nome(n.object) + '[]' : nome(n.object) + '.' + (n.property.name || ''))
  : n.type === 'CallExpression' ? nome(n.callee) + '()'
  : n.type === 'ChainExpression' ? nome(n.expression)
  : n.type === 'ThisExpression' ? 'this' : '';

/** Diretivas de exceção desta regra no arquivo. */
function lerDiretivas(c, regra) {
  const fonte = c.sourceCode || c.getSourceCode();
  const comentarios = fonte.getAllComments ? fonte.getAllComments() : [];
  const out = [];
  for (const com of comentarios) {
    const texto = String(com.value || '').trim();
    const m = texto.match(/^ap-lint-disable-(next-line|line)\s+([\w-]+)(?:\s+(.*))?$/);
    if (!m || m[2] !== regra) continue;
    const resto = (m[3] || '').trim();
    const motivo = resto.startsWith('--') ? resto.slice(2).trim() : '';
    out.push({
      tipo: m[1], linha: com.loc?.start?.line ?? 0, com, usada: false,
      valida: resto.startsWith('--') && motivo.length > 0,
    });
  }
  return out;
}

/** @param {string} regra @param {RegExp|((f: string) => boolean)} quando */
const criar = (regra, quando, fn) => ({
  create(c) {
    const f = rel(c);
    const noEscopo = typeof quando === 'function' ? quando(f) : quando.test(f);
    if (!noEscopo) return {};
    const diretivas = lerDiretivas(c, regra);
    const r = (node, message) => {
      const linha = node?.loc?.start?.line ?? node?.loc?.line;
      const d = diretivas.find(x => x.tipo === 'line' ? x.linha === linha : x.linha === linha - 1);
      if (d) { d.usada = true; return; }
      c.report({ node, message });
    };
    const visitantes = fn(r, f, c);
    return {
      ...visitantes,
      'Program:exit'() {
        for (const d of diretivas) {
          if (!d.valida) {
            c.report({ node: d.com, message: `Exceção sem motivo (linha ${d.linha}): use // ap-lint-disable-${d.tipo} ${regra} -- motivo.` });
          } else if (!d.usada) {
            c.report({ node: d.com, message: `Exceção sem uso (linha ${d.linha}): // ap-lint-disable-${d.tipo} ${regra} não cobriu violação.` });
          }
        }
      },
    };
  },
});

/** Escrita atômica: `flag: 'wx'` (cria sem sobrescrever) ou tmp seguido de rename do mesmo caminho. */
function escritaAtomica(n) {
  const opts = n.arguments[2];
  if (opts && opts.type === 'ObjectExpression'
    && opts.properties.some(p => p.type === 'Property' && ((p.key.name || p.key.value) === 'flag')
      && p.value.type === 'Literal' && p.value.value === 'wx')) return true;
  const alvo = nome(n.arguments[0]);
  if (!alvo) return false;
  let stmt = n;
  while (stmt && !stmt.type.endsWith('Statement')) stmt = stmt.parent;
  const corpo = stmt?.parent?.body;
  if (!Array.isArray(corpo)) return false;
  const i = corpo.indexOf(stmt);
  if (i < 0) return false;
  for (const s of corpo.slice(i + 1, i + 7)) {
    const pilha = [s];
    while (pilha.length) {
      const atual = pilha.pop();
      if (!atual || typeof atual !== 'object') continue;
      const callee = atual.type === 'CallExpression' ? nome(atual.callee).split('.').pop() : '';
      if ((callee === 'rename' || callee === 'renameSync')
        && nome(atual.arguments[0]) === alvo) return true;
      for (const k of Object.keys(atual)) {
        if (k === 'parent') continue;
        const v = atual[k];
        if (Array.isArray(v)) pilha.push(...v);
        else if (v && typeof v === 'object' && typeof v.type === 'string') pilha.push(v);
      }
    }
  }
  return false;
}

/** Expressão cujo resultado o JavaScript garante ser número. */
function numeroComprovado(n) {
  if (!n) return false;
  if (n.type === 'Literal') return typeof n.value === 'number';
  if (n.type === 'UnaryExpression') return ['+', '-', '~'].includes(n.operator);
  if (n.type === 'UpdateExpression') return true;
  if (n.type === 'BinaryExpression') {
    if (['-', '*', '/', '%', '**', '<<', '>>', '>>>', '|', '^', '&'].includes(n.operator)) return true;
    return n.operator === '+' && numeroComprovado(n.left) && numeroComprovado(n.right);
  }
  if (n.type === 'MemberExpression') {
    return !n.computed && n.property?.name === 'length';
  }
  if (n.type === 'CallExpression') {
    const arg = nome(n);
    return /^(parseInt|parseFloat|Number|Date\.UTC|Date\.now|Date\.parse)\(\)$/.test(arg)
      || /^Math\.\w+\(\)$/.test(arg)
      || /\.(parseInt|parseFloat)\(\)$/.test(arg)
      || arg.endsWith('getTime()') || arg.endsWith('now()');
  }
  if (n.type === 'ConditionalExpression') {
    return numeroComprovado(n.consequent) && numeroComprovado(n.alternate);
  }
  if (n.type === 'ParenthesizedExpression' || n.type === 'ChainExpression'
    || n.type === 'TSAsExpression' || n.type === 'TSNonNullExpression') {
    return numeroComprovado(n.expression);
  }
  return false;
}

/** Texto estático da expressão; partes dinâmicas viram um marcador. */
function esqueletoTexto(n) {
  if (!n) return '\u0000';
  if (n.type === 'Literal') return typeof n.value === 'string' ? n.value : '\u0000';
  if (n.type === 'TemplateLiteral') {
    let s = '';
    n.quasis.forEach((q, i) => {
      s += q.value?.cooked ?? q.value?.raw ?? '';
      if (i < n.expressions.length) s += '\u0000';
    });
    return s;
  }
  if (n.type === 'BinaryExpression' && n.operator === '+') {
    return esqueletoTexto(n.left) + esqueletoTexto(n.right);
  }
  if (n.type === 'ParenthesizedExpression' || n.type === 'ChainExpression'
    || n.type === 'TSAsExpression' || n.type === 'TSNonNullExpression') {
    return esqueletoTexto(n.expression);
  }
  return '\u0000';
}

/** Texto com data e hora local explícita (T00:00:00 sem Z nem fuso). */
function textoLocalExplicito(n) {
  return /T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(esqueletoTexto(n));
}

/** `Object.create(null)` como inicializador de variável. */
function criarObjetoNulo(n) {
  if (!n || n.type !== 'CallExpression' || n.arguments.length !== 1) return false;
  const callee = n.callee;
  if (!callee || callee.type !== 'MemberExpression' || callee.computed) return false;
  if (callee.object?.type !== 'Identifier' || callee.object.name !== 'Object') return false;
  if (callee.property?.name !== 'create') return false;
  const arg = n.arguments[0];
  return Boolean(arg && arg.type === 'Literal' && arg.value === null);
}

/** Variável do escopo corrente inicializada com `Object.create(null)` e nunca reatribuída. */
function mapaSemPrototipo(idNode, c) {
  if (!idNode || idNode.type !== 'Identifier') return false;
  const fonte = c.sourceCode || c.getSourceCode();
  let escopo = fonte.getScope ? fonte.getScope(idNode) : null;
  while (escopo) {
    const variavel = escopo.set?.get(idNode.name);
    if (variavel) {
      const declaracao = variavel.defs?.some(d =>
        d.node?.type === 'VariableDeclarator' && criarObjetoNulo(d.node.init));
      const semReatribuicao = (variavel.references || []).every(ref => !ref.isWrite() || ref.init);
      return declaracao && semReatribuicao;
    }
    escopo = escopo.upper;
  }
  return false;
}

/** `new Date()` dentro de valor padrão de parâmetro é o ponto de injeção do relógio. */
function emPadrao(n) {
  let filho = n;
  let p = n.parent;
  while (p) {
    if (p.type === 'AssignmentPattern' && p.right === filho) return true;
    if (/Function/.test(p.type) || p.type === 'Program') return false;
    filho = p;
    p = p.parent;
  }
  return false;
}

export default {
  meta: { name: 'ap' },
  rules: {
    // Leitura nova nasce com prazo: passa por apiFetch/apiJson (web/lib/http.js) ou
    // cachedFetch (web/lib/cache.js), os pontos comuns. Exceções:
    'leitura-direta': criar('leitura-direta', f => f.startsWith('web/') && ![
      'web/lib/http.js', // ponto comum: aplica o prazo
      'web/lib/cache.js', // ponto comum: prazo próprio até o corpo terminar
      'web/sw.js', // service worker: não carrega os scripts da página e só repassa pedidos
    ].includes(f), r => ({
      CallExpression(n) {
        if (!/^((window|globalThis|self)\.)?fetch$/.test(nome(n.callee))) return;
        const metodo = n.arguments[1]?.properties?.find(p => p.key?.name === 'method')?.value?.value;
        // Escrita não ganha prazo automático.
        if (typeof metodo === 'string' && !/^(GET|HEAD)$/i.test(metodo)) return;
        r(n, 'Leitura direta: use apiFetch/apiJson (web/lib/http.js) ou cachedFetch, que têm prazo até o corpo terminar.');
      },
    })),
    'dia-utc': criar('dia-utc', prod, r => ({
      MemberExpression(n) {
        if (/^(slice|split|substring|substr)$/.test(n.property.name || '')
          && nome(n.object).endsWith('toISOString()')) {
          r(n, 'Dia em UTC: use isoDate()/parseIso()/addDays() de lib/dates.js, ou Fmt.fmtDayMonth/fmtDayHeader no navegador.');
        }
      },
      NewExpression(n) {
        if (n.callee.name !== 'Date' || n.arguments.length !== 1) return;
        const a = n.arguments[0];
        if (numeroComprovado(a) || textoLocalExplicito(a)) return;
        r(n, 'Date de texto: use parseIso()/addDays() de lib/dates.js ou new Date(ano, mês - 1, dia) em data local.');
      },
    })),
    'relogio': criar('relogio', f => prod.test(f) && f !== 'lib/dates.js' && f !== 'lib/format-shared.js', r => ({
      NewExpression(n) {
        if (n.callee.name === 'Date' && !n.arguments.length && !emPadrao(n)) {
          r(n, 'Relógio direto: receba now/hoje por parâmetro e derive com dates.monthKey(now)/dates.isoDate(now) (lib/dates.js); no navegador use currentMonth/currentToday do payload.');
        }
      },
      CallExpression(n) {
        const alvo = nome(n.callee);
        if (!/(^|\.)(todayMonth|todayStr|todayISO|today|hoje)$/.test(alvo)) return;
        if (/(^|\.)(today|hoje)$/.test(alvo) && alvo.includes('.')) return; // sources.today()/deps.today(): relógio injetado
        if (emPadrao(n)) return;
        r(n, 'Relógio do aparelho: use o mês/dia do servidor (currentMonth/currentToday) ou o now injetado, derivado com dates.monthKey/dates.isoDate (lib/dates.js).');
      },
    })),
    'catch-mudo': criar('catch-mudo', prod, (r, f, c) => ({
      CatchClause(n) {
        if (!n.param) {
          r(n, 'Erro descartado: trate ou registre (warn(errMsg(e)) em lib/utils.js; console.warn no navegador); não engula a falha.');
          return;
        }
        if (n.param.type !== 'Identifier') return;
        const s = (c.sourceCode || c.getSourceCode()).getText(n.body);
        if (!new RegExp('\\b' + n.param.name + '\\b').test(s)) {
          r(n, 'Erro capturado sem uso: trate ou registre (warn(errMsg(e)) em lib/utils.js; console.warn no navegador); não engula a falha.');
        }
      },
      CallExpression(n) {
        if (n.callee.property?.name === 'catch' && n.arguments[0] && /Function/.test(n.arguments[0].type)
          && !n.arguments[0].params.length) {
          r(n, 'Erro descartado no .catch(): trate ou registre com warn(errMsg(e)) (lib/utils.js) ou console.warn no navegador.');
        }
      },
    })),
    'escrita-direta': criar('escrita-direta', prod, (r, f) => ({
      CallExpression(n) {
        if (/(^|\.)(writeFile|writeFileSync)$/.test(nome(n.callee)) && !/state\.js|utils\.js/.test(f)
          && !escritaAtomica(n)) {
          r(n, 'Escrita direta: use o ajudante atômico (saveState em lib/state.js, saveParameters em lib/parameters.js, documents.gravar em lib/document-store.js, writeCredentials em lib/frontend-credentials.js) ou tmp + renameSync.');
        }
      },
    })),
    'por-nome': criar('por-nome', prod, r => {
      const prop = x => /(^|\.)(name|nome|payee|category|account|cat|grp|group|accountName|payeeName|categoryName)$/.test(x) && x.includes('.');
      return {
        BinaryExpression(n) {
          if (!/^[!=]==?$/.test(n.operator)) return;
          const l = nome(n.left);
          const rgt = nome(n.right);
          if (!prop(l) && !prop(rgt)) return;
          if (/^(err|error|e|failure)\.name$/.test(l) || /^(err|error|e|failure)\.name$/.test(rgt)) return;
          const eExistencia = x => (x === 'undefined' && n.right.type === 'Identifier')
            || (n.right.type === 'Literal' && (n.right.value === '' || n.right.value === null))
            || (n.left.type === 'Literal' && (n.left.value === '' || n.left.value === null))
            || (l === 'undefined' && n.left.type === 'Identifier');
          if (eExistencia(l) || eExistencia(rgt)) return;
          r(n, 'Casamento por nome: case pelo id estável (conta.id/payee.id/category.id), não por name.');
        },
        MemberExpression(n) {
          if (n.computed && /(^|\.)(name|nome|payee|category|cat|grp|group|groupName|payeeName|categoryName)$/.test(nome(n.property))) {
            r(n, 'Índice por nome: indexe por id estável numa Map, não por name.');
          }
        },
      };
    }),
    'innerhtml': criar('innerhtml', /^web\/(?!lib\/)/, r => ({
      AssignmentExpression(n) {
        if (/^(innerHTML|outerHTML)$/.test(n.left.property?.name || '')) {
          r(n, 'Troca o DOM direto: preserve o foco e faça o redesenho pelo helper (setMonthNavHtml em web/app.js, _syncCard em web/mercado.js) ou guarde/devolva o controle focado (ver _focusPage em web/lib/router.js).');
        }
      },
    })),
    'mapa-objeto': criar('mapa-objeto', prod, (r, f, c) => ({
      AssignmentExpression(n) {
        if (n.left.type === 'MemberExpression' && n.left.computed && n.left.property.type !== 'Literal'
          && n.left.object.type === 'Identifier'
          && /^(?!bytes\b)(by|por|map|groups?|totals?|acc)/i.test(n.left.object.name)
          && !mapaSemPrototipo(n.left.object, c)) {
          r(n, 'Objeto literal como mapa: use new Map() ou Object.create(null) para chave de dado (evita __proto__).');
        }
      },
    })),
  },
};
