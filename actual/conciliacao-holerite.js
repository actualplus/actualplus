'use strict';
// @ts-check
// Leitura de auditoria da folha: líquido × créditos do razão. Reutiliza os
// candidatos e a atribuição 1:1 da conferência (`holerite-conferencia.js`), mas
// não escolhe um vencedor em empate: publica os candidatos e a ambiguidade para
// a ferramenta de auditoria decidir o que pode ser confirmado.
//
// Nada aqui lê arquivo, banco ou rede: recebe a folha e os créditos já lidos.

const dates = require('../lib/dates.js');
const { candidatesFor, assignCredits } = require('./holerite-conferencia.js');

/** Chave estável da folha, a mesma de `conciliacao_remuneracao`. */
function chaveDaFolha(slip) {
  return `${slip.competencia}:${slip.tipo}`;
}

/** Competência no intervalo de meses de de/ate. @param {string} competencia */
function competenciaNoPeriodo(competencia, de, ate) {
  return competencia >= de.slice(0, 7) && competencia <= ate.slice(0, 7);
}

/** Folhas do período: disponibilidade dentro da janela; sem data, competência no período. */
function folhasDoPeriodo(payslips, de, ate) {
  return payslips.filter(slip => (slip.disponibilidade
    ? slip.disponibilidade >= de && slip.disponibilidade <= ate
    : competenciaNoPeriodo(slip.competencia, de, ate)));
}

/** Janela de crédito de uma folha, truncada em `asOf`; null sem data ou já depois do corte. */
function janelaDaFolha(slip, windowDays, asOf) {
  if (!slip.disponibilidade) return null;
  const inicio = dates.addDays(slip.disponibilidade, -windowDays);
  const fim = dates.addDays(slip.disponibilidade, windowDays);
  const ate = asOf && asOf < fim ? asOf : fim;
  return inicio <= ate ? { de: inicio, ate } : null;
}

/** Componentes contíguos de janelas que se sobrepõem, inclusive por transitividade. */
function componentesDeJanelas(payslips, windowDays, asOf) {
  const intervalos = [];
  for (const slip of payslips) {
    const janela = janelaDaFolha(slip, windowDays, asOf);
    if (janela) intervalos.push({ slip, ...janela });
  }
  intervalos.sort((a, b) => a.de.localeCompare(b.de) || a.ate.localeCompare(b.ate));
  const componentes = [];
  for (const intervalo of intervalos) {
    const atual = componentes[componentes.length - 1];
    if (atual && intervalo.de <= atual.ate) {
      atual.folhas.push(intervalo.slip);
      if (intervalo.ate > atual.ate) atual.ate = intervalo.ate;
    } else {
      componentes.push({ de: intervalo.de, ate: intervalo.ate, folhas: [intervalo.slip] });
    }
  }
  return componentes;
}

/** Folhas na mesma cadeia de sobreposição das folhas pedidas e as faixas de crédito a ler.
 * Só entram as janelas que levam a uma folha pedida; janelas desconexas não são lidas. */
function folhasAlcancaveis(payslips, seeds, windowDays, asOf) {
  const pedidas = new Set(seeds.filter(slip => slip.disponibilidade));
  const componentes = componentesDeJanelas(payslips, windowDays, asOf)
    .filter(componente => componente.folhas.some(slip => pedidas.has(slip)));
  return {
    folhas: componentes.flatMap(componente => componente.folhas),
    faixas: componentes.map(({ de, ate }) => ({ de, ate })),
  };
}

/** Conta do crédito declarada pelo banco impresso no holerite. */
function contaDaFolha(slip, banks) {
  const banco = slip.bancoCredito;
  return banco ? banks?.[banco]?.conta ?? null : null;
}

/** Identidade e comparabilidade: conta mapeada, moeda BRL e categoria de salário. */
function identidadeDaFolha(slip, accountId, accountCurrencies, salaryCategoryIds) {
  const accountKnown = typeof accountId === 'string' && accountId !== '';
  const currency = accountKnown ? accountCurrencies?.[accountId] ?? 'BRL' : null;
  const currencyComparable = currency === null || currency === 'BRL';
  const salaryCategoryKnown = slip.tipo !== 'mensal' || (salaryCategoryIds?.length ?? 0) > 0;
  return { currency, currencyComparable, salaryCategoryKnown,
    suficiente: accountKnown && currencyComparable && salaryCategoryKnown };
}

/** Motivos de vínculo incompleto, repetidos na ocorrência. */
function motivosDeIdentidade(identity) {
  const motivos = [];
  if (!identity.suficiente) {
    if (!identity.accountKnown) motivos.push('conta_sem_vinculo');
    if (!identity.currencyComparable) motivos.push('moeda_incomparavel');
    if (!identity.salaryCategoryKnown) motivos.push('categoria_salario_sem_vinculo');
  }
  return motivos;
}

/** Candidatos ordenados por proximidade; a ordem sozinha não decide o vínculo. */
function candidatosDaFolha(slip, credits, rules) {
  return candidatesFor(slip, credits, rules).map(credit => ({
    id: credit.id, date: credit.date, amount: credit.amount, accountId: credit.accountId,
    amountGap: Math.abs(credit.amount - slip.liquido),
    dateGap: Math.abs(dates.daysBetween(/** @type {string} */ (slip.disponibilidade), credit.date)),
  })).sort((a, b) => a.amountGap - b.amountGap || a.dateGap - b.dateGap
    || a.id.localeCompare(b.id));
}

/** Custo de uma atribuição na ordem do motor: cobertura, diferença de valor e de data. */
function custoDaAtribuicao(folhas, atribuicao) {
  let cobertura = 0;
  let valor = 0;
  let data = 0;
  for (const [indice, credit] of atribuicao) {
    const slip = folhas[indice];
    cobertura += 1;
    valor += Math.abs(credit.amount - slip.liquido);
    data += Math.abs(dates.daysBetween(/** @type {string} */ (slip.disponibilidade), credit.date));
  }
  return { cobertura, valor, data };
}

/** Mesma cobertura e mesmas somas de diferença de valor e de data. */
function mesmoCusto(a, b) {
  return a.cobertura === b.cobertura && a.valor === b.valor && a.data === b.data;
}

/** Grupos independentes do grafo folha–crédito: a alternativa em um grupo não muda o ótimo do outro. */
function componentesDeCandidatos(candidatos) {
  const porCredito = new Map();
  for (const [slip, lista] of candidatos) {
    for (const credit of lista) {
      const item = porCredito.get(credit.id) ?? { credit, folhas: [] };
      item.folhas.push(slip);
      porCredito.set(credit.id, item);
    }
  }
  const visitadas = new Set();
  const componentes = [];
  for (const inicio of candidatos.keys()) {
    if (visitadas.has(inicio)) continue;
    const folhas = [];
    const creditos = new Map();
    const fila = [inicio];
    visitadas.add(inicio);
    while (fila.length) {
      const slip = /** @type {any} */ (fila.shift());
      folhas.push(slip);
      for (const credit of candidatos.get(slip) ?? []) {
        if (!creditos.has(credit.id)) creditos.set(credit.id, credit);
        for (const outra of porCredito.get(credit.id)?.folhas ?? []) {
          if (visitadas.has(outra)) continue;
          visitadas.add(outra);
          fila.push(outra);
        }
      }
    }
    componentes.push({ folhas, creditos });
  }
  return componentes;
}

/** Resultados possíveis de uma folha entre as atribuições ótimas do seu componente: os créditos
 * que consegue receber mantendo cobertura, valor e data do ótimo e, se couber, ficar sem crédito. */
function possibilidadesDaFolha(slip, lista, componente, linhas, rules, custoBase) {
  const possiveis = new Set();
  const outras = componente.folhas.filter(outra => outra !== slip);
  const liquido = /** @type {number} */ (slip.liquido);
  const disponibilidade = /** @type {string} */ (slip.disponibilidade);
  for (const credit of lista) {
    const semCredito = linhas.filter(row => (row.parentId || row.id) !== credit.id);
    const restante = assignCredits(outras, semCredito, rules);
    const custo = custoDaAtribuicao(outras, restante);
    const total = {
      cobertura: custo.cobertura + 1,
      valor: custo.valor + Math.abs(credit.amount - liquido),
      data: custo.data + Math.abs(dates.daysBetween(disponibilidade, credit.date)),
    };
    if (mesmoCusto(total, custoBase)) possiveis.add(credit.id);
  }
  const restante = assignCredits(outras, linhas, rules);
  if (mesmoCusto(custoDaAtribuicao(outras, restante), custoBase)) possiveis.add(null);
  return possiveis;
}

/** Ambiguidades reais: folhas cujo crédito varia entre atribuições ótimas e créditos disputados
 * por mais de uma folha. Um empate local só conta se a alternativa também for globalmente boa. */
function analisarAmbiguidades(candidatos, credits, rules) {
  const ambiguas = new Set();
  const donos = new Map();
  for (const componente of componentesDeCandidatos(candidatos)) {
    const ids = new Set(componente.creditos.keys());
    const linhas = credits.filter(row => ids.has(row.parentId || row.id));
    const custoBase = custoDaAtribuicao(componente.folhas,
      assignCredits(componente.folhas, linhas, rules));
    for (const slip of componente.folhas) {
      const possiveis = possibilidadesDaFolha(slip, candidatos.get(slip) ?? [], componente,
        linhas, rules, custoBase);
      if (possiveis.size <= 1) continue;
      ambiguas.add(slip);
      for (const id of possiveis) {
        if (id == null) continue;
        const credit = componente.creditos.get(id);
        if (!credit) continue;
        const item = donos.get(id) ?? { credit, folhas: new Set() };
        item.folhas.add(slip);
        donos.set(id, item);
      }
    }
  }
  const disputas = new Map([...donos].filter(([, item]) => item.folhas.size > 1));
  const reclamadas = new Map();
  for (const item of disputas.values()) {
    for (const slip of item.folhas) {
      const creditos = reclamadas.get(slip) ?? new Set();
      creditos.add(item.credit.id);
      reclamadas.set(slip, creditos);
      ambiguas.add(slip);
    }
  }
  return { ambiguas, disputas, reclamadas };
}

/** Disputas publicáveis: um crédito cobiçado por mais de uma folha em soluções ótimas.
 * Só entra a disputa que toca uma folha visível; as demais folhas ficam como contexto. */
function disputasPublicas(disputas, visiveis) {
  const chavesVisiveis = new Set(visiveis.map(chaveDaFolha));
  return [...disputas.values()]
    .filter(item => [...item.folhas].some(slip => chavesVisiveis.has(chaveDaFolha(slip))))
    .map(item => ({
      creditId: item.credit.id,
      credit: { id: item.credit.id, date: item.credit.date, amount: item.credit.amount,
        accountId: item.credit.accountId },
      accountId: item.credit.accountId ?? null,
      currency: 'BRL',
      folhas: [...new Set([...item.folhas].map(chaveDaFolha))].sort(),
    }));
}

/** Base publicada de uma folha (valores ainda em centavos). */
function baseDaFolha(slip, accountId, identity, windowDays) {
  return {
    key: chaveDaFolha(slip), competencia: slip.competencia, tipo: slip.tipo,
    parcela: slip.parcela ?? null, disponibilidade: slip.disponibilidade ?? null,
    liquido: slip.liquido, accountId: accountId ?? null, currency: identity.currency ?? 'BRL',
    windowFrom: slip.disponibilidade ? dates.addDays(slip.disponibilidade, -windowDays) : null,
    windowTo: slip.disponibilidade ? dates.addDays(slip.disponibilidade, windowDays) : null,
    identity: { accountKnown: Boolean(accountId),
      currencyComparable: identity.currencyComparable,
      salaryCategoryKnown: identity.salaryCategoryKnown,
      suficiente: identity.suficiente },
  };
}

/** Resultado de uma folha sem crédito: janela aberta não vira ausência provada. */
function folhaSemCredito(base, candidates, asOf, motivos) {
  const aberta = base.windowTo != null && asOf <= base.windowTo;
  return { ...base, status: aberta ? 'pending' : 'missing', credit: null, candidates,
    difference: null, disputed: false,
    reasons: [aberta ? 'janela_aberta' : 'janela_fechada', ...motivos] };
}

/** Resultado de uma folha com crédito; a ambiguidade já foi descartada antes. */
function folhaComCredito(base, credit, candidates, toleranceCents, motivos) {
  const difference = credit.amount - base.liquido;
  const ok = Math.abs(difference) <= toleranceCents;
  return { ...base, status: ok ? 'ok' : 'divergent', credit,
    candidates, difference, disputed: false,
    reasons: [ok ? 'credito_do_liquido' : 'valor_divergente', ...motivos] };
}

/** Uma folha: prioriza os estados estruturais e só então a atribuição. */
function itemDaFolha(slip, contexto) {
  const { accountId, identity, candidates, ambiguidades, assigned, toleranceCents,
    windowDays, asOf } = contexto;
  const base = baseDaFolha(slip, accountId, identity, windowDays);
  const motivos = motivosDeIdentidade(identity);
  if (!slip.disponibilidade) {
    return { ...base, status: 'noDate', credit: null, candidates: [], difference: null,
      disputed: false, reasons: ['sem_data_de_disponibilidade'] };
  }
  if (slip.disponibilidade > asOf) {
    return { ...base, status: 'upcoming', credit: null, candidates: [], difference: null,
      disputed: false, reasons: ['credito_ainda_nao_vencido'] };
  }
  if (!identity.currencyComparable) {
    return { ...base, status: 'incomparable', credit: null, candidates: [], difference: null,
      disputed: false, reasons: ['moeda_incomparavel'] };
  }
  if (ambiguidades.length) {
    return { ...base, status: 'ambiguous', credit: null, candidates, difference: null,
      disputed: ambiguidades.includes('credito_disputado_por_folhas'),
      reasons: ambiguidades };
  }
  if (assigned) return folhaComCredito(base, assigned, candidates, toleranceCents, motivos);
  return folhaSemCredito(base, candidates, asOf, motivos);
}

/** Candidatos e atribuição das folhas participantes, inclusive as externas ao filtro. */
function atribuirFolhas(payslips, credits, rules, asOf) {
  const candidatos = new Map();
  for (const slip of payslips) {
    if (!slip.disponibilidade || slip.disponibilidade > asOf) continue;
    candidatos.set(slip, candidatosDaFolha(slip, credits, rules));
  }
  const atribuiveis = [...candidatos.keys()];
  const assigned = assignCredits(atribuiveis, credits, rules);
  return { candidatos, atribuiveis, assigned };
}

/** Contagens do bloco, sem transformar estado em confirmação. */
function contarItens(itens, disputas) {
  const porStatus = status => itens.filter(item => item.status === status).length;
  return {
    folhas: itens.length,
    comCredito: porStatus('ok') + porStatus('divergent'),
    semCredito: porStatus('missing') + porStatus('pending') + porStatus('upcoming'),
    ambiguas: disputas.length + itens.filter(item => item.status === 'ambiguous' && !item.disputed).length
      + itens.filter(item => item.status === 'noDate').length,
    semVinculo: itens.filter(item => !item.identity.accountKnown).length,
    semData: porStatus('noDate'),
    incomparaveis: porStatus('incomparable'),
    pendentes: porStatus('pending'),
    futuras: porStatus('upcoming'),
    faltantes: porStatus('missing'),
  };
}

/**
 * Concilia as folhas do período com os créditos até `asOf`, publicando itens e
 * disputas. Créditos posteriores ao corte sequer entram nos candidatos.
 * @param {{payslips: any[], credits: any[], banks?: any, accountCurrencies?: any,
 *   salaryCategoryIds?: string[], de: string, ate: string, asOf: string,
 *   contaId?: string|null, toleranceCents?: number, windowDays?: number}} input
 */
function conciliarHolerites(input) {
  const toleranceCents = input.toleranceCents ?? 100;
  const windowDays = input.windowDays ?? 3;
  const banks = input.banks ?? {};
  const accountCurrencies = input.accountCurrencies ?? {};
  const salaryCategoryIds = input.salaryCategoryIds ?? [];
  const todas = input.payslips ?? [];
  const visiveis = folhasDoPeriodo(todas, input.de, input.ate)
    .filter(slip => !input.contaId || contaDaFolha(slip, banks) === input.contaId);
  const credits = (input.credits ?? []).filter(credit => credit.date <= input.asOf
    && (credit.currency ?? 'BRL') === 'BRL');
  const rules = { salaryCategoryIds: new Set(salaryCategoryIds), banks, windowDays };
  // A atribuição 1:1 acontece antes do recorte: uma folha vizinha pode ser a dona
  // legítima do crédito que a folha visível encontraria na própria janela.
  const alcancaveis = folhasAlcancaveis(todas, visiveis, windowDays, input.asOf).folhas
    .filter(slip => identidadeDaFolha(slip, contaDaFolha(slip, banks), accountCurrencies,
      salaryCategoryIds).currencyComparable);
  const { candidatos, atribuiveis, assigned } =
    atribuirFolhas(alcancaveis, credits, rules, input.asOf);
  const { ambiguas, disputas, reclamadas } = analisarAmbiguidades(candidatos, credits, rules);
  const indice = new Map(atribuiveis.map((slip, index) => [slip, index]));
  const itens = visiveis.map(slip => {
    const accountId = contaDaFolha(slip, banks);
    const identity = identidadeDaFolha(slip, accountId, accountCurrencies, salaryCategoryIds);
    const candidates = candidatos.get(slip) ?? [];
    const ambiguidades = [];
    if (ambiguas.has(slip)) {
      ambiguidades.push(reclamadas.has(slip) ? 'credito_disputado_por_folhas'
        : 'candidatos_empatados');
    }
    return itemDaFolha(slip, { accountId, identity, candidates, ambiguidades,
      assigned: assigned.get(indice.get(slip) ?? -1) ?? null, toleranceCents, windowDays,
      asOf: input.asOf });
  });
  const publicas = disputasPublicas(disputas, visiveis);
  return { itens, disputas: publicas, contagens: contarItens(itens, publicas) };
}

module.exports = { conciliarHolerites, chaveDaFolha, folhasDoPeriodo, folhasAlcancaveis,
  janelaDaFolha, contaDaFolha, identidadeDaFolha, candidatosDaFolha };
