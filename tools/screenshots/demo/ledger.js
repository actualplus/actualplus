'use strict';
// @ts-check
// Livro de lançamentos das capturas públicas (README e site actualpl.us). É a
// ÚNICA fonte dos números das imagens: `seed.js` grava este livro num banco com o
// schema real do Actual e `build.js` monta cada página e e-mail com as funções de
// produção sobre ele. Nenhum número de tela é escrito à mão.
//
// Persona (100% fictícia)
//   Casal com um filho de 9 anos em Campinas (SP). Os dois são CLT: ela é
//   engenheira de projetos (o holerite dela está na página Holerite e o líquido
//   cai no Banco Aurora); ele é técnico de enfermagem (líquido no Banco Coral).
//   Renda líquida da casa: cerca de R$ 12,7 mil em 2025 e R$ 13,2 mil em 2026.
//   Gastos: financiamento habitacional (SAC) e condomínio, carro (combustível,
//   seguro, IPVA), plano de saúde familiar, escola e natação do filho, mercado,
//   padaria, delivery, streaming, passeios de fim de semana, cartão de crédito
//   com compras parceladas e Pix.
//   Patrimônio: reserva de emergência (Reserva imediata, perto de 3 meses de
//   gasto), Tesouro e CDB (Carteira de longo prazo), FGTS e o apartamento;
//   dívidas: o financiamento e um crédito pessoal de 24 parcelas.
//   Sazonalidade brasileira:
//     superávit — julho (1/3 de férias dele), novembro e dezembro (13º), abril
//                 (1/3 de férias dela) e os meses comuns;
//     déficit   — outubro (renovação do seguro do carro e pneus), janeiro (IPVA,
//                 IPTU em cota única e matrícula) e fevereiro (material escolar,
//                 uniforme, aparelho ortodôntico e Carnaval).
//
// Período: 12 meses fechados (jun/25–mai/26) e o mês corrente até 12/06/2026, o
// `FIXED_NOW` do gerador. Agendamentos (`agenda.js`) e parcelas futuras do
// cartão sustentam a janela rolante de 12 meses da Projeção (jun/26–mai/27).
//
// Bancos, lojas, empresas e favorecidos são nomes de demonstração. Valores em
// centavos, como no Actual.

const { TODAY, MONTHS, OPENING_DATE, ACCOUNTS, EMPLOYER_A, EMPLOYER_B, addMonths, dateOf, businessDay, jitter } =
  require('./catalog.js');
const { payslips, monthlySlip, payDate } = require('./payroll.js');

/**
 * @typedef {{id: string, acct: string, amount: number, date: string, category?: string|null,
 *   payee?: string|null, notes?: string|null, transfer?: string, schedule?: string, opening?: boolean,
 *   split?: Array<{amount: number, category?: string, transfer?: string, notes?: string}>}} Entry
 */

/** Monta a lista de lançamentos com ids estáveis. */
function _book() {
  /** @type {Entry[]} */
  const entries = [];
  const seen = new Map();
  /** @param {Omit<Entry, 'id'> & {key?: string}} entry */
  const add = ({ key, ...entry }) => {
    const base = key || `${entry.acct}-${entry.date}-${entry.category || entry.transfer || 'x'}`;
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    entries.push({ id: n === 1 ? base : `${base}-${n}`, ...entry });
  };
  return { entries, add };
}

const SALARY_B = { 2025: 532000, 2026: 551000 };
/** Saldo do financiamento (SAC): amortização fixa, juros sobre o saldo. */
const FINANC = { amortization: 59000, monthlyRate: 0.0072, insurance: 3800 };
const LOAN = { installment: 48630, lastMonth: '2026-12', monthlyRate: 0.0189 };

/** Salários, 13º e férias. @param {ReturnType<typeof _book>['add']} add */
function _income(add) {
  for (const month of MONTHS) {
    const comp = addMonths(month, -1);
    const date = payDate(comp);
    if (date > TODAY) continue;
    add({ acct: 'aurora', date, amount: monthlySlip(comp).liquido, category: 'c_salario', payee: EMPLOYER_A,
      notes: `Salário ${comp}`, schedule: 'sal-a' });
    const bAmount = SALARY_B[month >= '2026-02' ? 2026 : 2025];
    add({ acct: 'coral', date, amount: bAmount, category: 'c_salario', payee: EMPLOYER_B, notes: 'Salário', schedule: 'sal-b' });
  }
  for (const slip of payslips().filter(s => s.tipo !== 'mensal')) {
    const notes = slip.tipo === 'ferias' ? 'Férias — 1/3 constitucional' : `13º salário — ${slip.parcela}ª parcela`;
    const schedule = slip.tipo === 'ferias' ? 'ferias-a' : `13-a-${slip.parcela}`;
    add({ acct: 'aurora', date: slip.disponibilidade, amount: slip.liquido, category: 'c_extra', payee: EMPLOYER_A, notes, schedule });
  }
  add({ acct: 'coral', date: '2025-07-01', amount: 178000, category: 'c_extra', payee: EMPLOYER_B, notes: 'Férias — 1/3 constitucional',
    schedule: 'ferias-b' });
  add({ acct: 'coral', date: '2025-11-28', amount: 266000, category: 'c_extra', payee: EMPLOYER_B, notes: '13º salário — 1ª parcela',
    schedule: '13-b-1' });
  add({ acct: 'coral', date: '2025-12-19', amount: 214000, category: 'c_extra', payee: EMPLOYER_B, notes: '13º salário — 2ª parcela',
    schedule: '13-b-2' });
  _sideIncome(add);
}

// Aluguel de uma sala comercial e o rendimento da conta remunerada, ambos
// agendados: o mês das capturas tem mais de uma fonte de receita, como uma casa
// real. O rendimento varia nos meses fechados; o do mês em andamento é o valor
// do agendamento (a Projeção usa o realizado no mês corrente e a agenda dali em
// diante, e o teste de renda compara as duas).
const RENT = 85000;
const YIELD = [18420, 18790, 19160, 18870, 19540, 20110, 19780, 20430, 21050, 20690, 21380, 21920, 22000];

/** Aluguel recebido e rendimentos. @param {ReturnType<typeof _book>['add']} add */
function _sideIncome(add) {
  MONTHS.forEach((month, i) => {
    const yieldDate = dateOf(month, 1);
    if (yieldDate <= TODAY) {
      add({ acct: 'aurora', date: yieldDate, amount: YIELD[Math.min(i, YIELD.length - 1)], category: 'c_rendimentos',
        payee: 'Banco Aurora', notes: 'Rendimento da conta', schedule: 'rendimento' });
    }
    const rentDate = businessDay(dateOf(month, 8));
    if (rentDate <= TODAY) {
      add({ acct: 'coral', date: rentDate, amount: RENT, category: 'c_aluguel', payee: 'Imobiliária Central',
        notes: 'Aluguel da sala comercial', schedule: 'aluguel' });
    }
  });
}

/** Moradia e contas da casa, pagas no débito. @param {ReturnType<typeof _book>['add']} add */
function _housing(add) {
  for (const month of MONTHS) {
    const due = businessDay(dateOf(month, 10));
    if (due <= TODAY) {
      const condo = month >= '2026-01' ? 72000 : 69000;
      add({ acct: 'aurora', date: due, amount: -condo, category: 'c_condominio', payee: 'Condomínio Residencial',
        notes: 'Taxa condominial', schedule: 'condominio' });
    }
    const summer = ['12', '01', '02', '03'].includes(month.slice(5));
    const bills = [
      ['c_energia', 18, 'Energia Local', summer ? 31000 : 24500, 3000, 'energia'],
      ['c_agua', 20, 'Saneamento Municipal', 10800, 1500, 'agua'],
      ['c_gas', 22, 'Gás Encanado', 7200, 1200, 'gas'],
    ];
    for (const [category, day, payee, base, spread, schedule] of bills) {
      const date = businessDay(dateOf(month, Number(day)));
      if (date > TODAY) continue;
      add({ acct: 'aurora', date, amount: -jitter(`${category}${month}`, Number(base), Number(spread)),
        category: String(category), payee: String(payee), schedule: String(schedule) });
    }
  }
}

/** Saúde, escola, natação, padaria e salão. @param {ReturnType<typeof _book>['add']} add */
function _family(add) {
  for (const month of MONTHS) {
    const fixed = [
      ['aurora', 10, -132000, 'c_plano', 'Saúde Integral', 'Plano de saúde familiar', 'plano'],
      ['coral', 10, month >= '2026-01' ? -136000 : -129000, 'c_escola', 'Colégio Horizonte', 'Mensalidade escolar', 'escola'],
      ['coral', 5, -18000, 'c_natacao', 'Clube Aquático', 'Natação', 'natacao'],
    ];
    for (const [acct, day, amount, category, payee, notes, schedule] of fixed) {
      const date = businessDay(dateOf(month, Number(day)));
      if (date > TODAY) continue;
      add({ acct: String(acct), date, amount: Number(amount), category: String(category), payee: String(payee),
        notes: String(notes), schedule: String(schedule) });
    }
    for (const day of [3, 10, 17, 24]) {
      const date = dateOf(month, day);
      if (date > TODAY) continue;
      add({ acct: 'coral', date, amount: -jitter(`padaria${date}`, 3300, 900), category: 'c_padaria',
        payee: 'Padaria Central', notes: 'Pix' });
    }
    const salon = dateOf(month, 9);
    if (salon <= TODAY) {
      add({ acct: 'coral', date: salon, amount: -jitter(`cabelo${month}`, 12000, 3000), category: 'c_cabelo',
        payee: 'Salão Bela Arte', notes: 'Pix' });
    }
    if (month >= '2026-03' && dateOf(month, 18) <= TODAY) {
      add({ acct: 'coral', date: dateOf(month, 18), amount: -18000, category: 'c_dentista', payee: 'Clínica Sorriso',
        notes: 'Manutenção do aparelho ortodôntico' });
    }
  }
}

/** Compras do dia a dia no Cartão Coral. @param {ReturnType<typeof _book>['add']} add */
function _card(add) {
  const daily = [
    [[2, 9, 16, 23, 30], 'c_mercado', ['Mercado Boa Compra', 'Mercado Estação'], 39000, 6000],
    [[7, 21], 'c_combustivel', ['Posto Norte', 'Posto Via Sul'], 22500, 3000],
    [[13], 'c_restaurantes', ['Cantina da Praça'], 14500, 5000],
    [[4, 11, 18, 25], 'c_delivery', ['Entrega Boa'], 7200, 2500],
    [[21], 'c_farmacia', ['Farmácia Central'], 9000, 4000],
    [[8], 'c_casa', ['Loja Online'], 8000, 5000],
  ];
  const fixed = [
    [2, 990, 'c_streaming', 'Nuvem Pessoal', 'nuvem'],
    [8, 4490, 'c_streaming', 'Vídeo Online', 'video'],
    [14, 2190, 'c_streaming', 'Música Online', 'musica'],
    [12, 10980, 'c_celular', 'Operadora Conecta', 'celular'],
    [15, 11990, 'c_internet', 'Internet residencial', 'internet'],
  ];
  for (const month of MONTHS) {
    for (const [days, category, payees, base, spread] of daily) {
      /** @type {number[]} */ (days).forEach((day, i) => {
        const date = dateOf(month, day);
        if (date > TODAY || Number(date.slice(8)) !== day) return;
        const list = /** @type {string[]} */ (payees);
        add({ acct: 'cartao', date, amount: -jitter(`${category}${date}`, Number(base), Number(spread)),
          category: String(category), payee: list[i % list.length] });
      });
    }
    for (const [day, amount, category, payee, schedule] of fixed) {
      const date = dateOf(month, Number(day));
      if (date > TODAY) continue;
      add({ acct: 'cartao', date, amount: -Number(amount), category: String(category), payee: String(payee), schedule: String(schedule) });
    }
  }
}

/** Compras miúdas do dia a dia (lanche, sorvete, utilidades, drogaria): de zero a duas
 * por dia, mais no fim de semana — o extrato de uma família tem dias sem gasto e dias
 * com várias compras. @param {ReturnType<typeof _book>['add']} add */
function _everyday(add) {
  const options = [
    ['coral', 'c_padaria', 'Padaria Central', 1900, 800],
    ['cartao', 'c_restaurantes', 'Lanchonete do Centro', 3800, 1500],
    ['cartao', 'c_passeios', 'Sorveteria da Praça', 2600, 1000],
    ['cartao', 'c_casa', 'Loja de Utilidades', 4200, 2200],
    ['cartao', 'c_farmacia', 'Drogaria Vila', 3100, 1400],
  ];
  for (let d = new Date(`${MONTHS[0]}-01T12:00:00Z`); d.toISOString().slice(0, 10) <= TODAY; d.setUTCDate(d.getUTCDate() + 1)) {
    const date = d.toISOString().slice(0, 10);
    const weekend = [0, 6].includes(d.getUTCDay());
    const count = Math.max(0, Math.round(jitter(`dia${date}`, weekend ? 110 : 40, 150) / 100));
    for (let i = 0; i < count; i++) {
      // `jitter` arredonda para múltiplos de 10: o índice sai da dezena, não da unidade.
      const pick = Math.abs(jitter(`op${date}${i}`, 0, 500)) / 10;
      const [acct, category, payee, base, spread] = options[pick % options.length];
      add({ acct: String(acct), date, amount: -jitter(`${payee}${date}${i}`, Number(base), Number(spread)),
        category: String(category), payee: String(payee) });
    }
  }
}

/** Programa de fim de semana: um passeio no sábado e um sorvete no domingo. Sem
 * isso a Análise de fins de semana mostraria vários R$ 0,00 seguidos, como se a
 * família não saísse — o que não é o caso. @param {ReturnType<typeof _book>['add']} add */
function _weekends(add) {
  for (const month of MONTHS) {
    const [y, m] = month.split('-').map(Number);
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    let saturday = 0;
    for (let day = 1; day <= days; day++) {
      const date = dateOf(month, day);
      if (date > TODAY) break;
      const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
      if (weekday === 6) {
        const even = saturday % 2 === 0;
        add({ acct: 'cartao', date, category: even ? 'c_passeios' : 'c_restaurantes',
          amount: -jitter(`sabado${date}`, even ? 12000 : 16000, even ? 3000 : 4000),
          payee: even ? 'Cinema da Praça' : 'Restaurante Jardim', notes: 'Fim de semana' });
        saturday++;
      } else if (weekday === 0) {
        add({ acct: 'cartao', date, amount: -jitter(`domingo${date}`, 2400, 800),
          category: 'c_passeios', payee: 'Sorveteria da Praça', notes: 'Fim de semana' });
      }
    }
  }
}

/** Compras parceladas: cada parcela é um lançamento na data da fatura, como o banco importa.
 * @param {ReturnType<typeof _book>['add']} add */
function _installments(add) {
  const plans = [
    ['2025-11-28', 10, 32900, 'c_casa', 'Loja Avenida', 'TV 55 polegadas'],
    ['2026-02-06', 6, 45000, 'c_material', 'Loja Online', 'Notebook escolar'],
  ];
  for (const [start, count, amount, category, payee, item] of plans) {
    for (let n = 1; n <= Number(count); n++) {
      const date = dateOf(addMonths(String(start).slice(0, 7), n - 1), Number(String(start).slice(8)));
      add({ acct: 'cartao', date, amount: -Number(amount), category: String(category), payee: String(payee),
        notes: `${item} ${String(n).padStart(2, '0')}/${String(count).padStart(2, '0')}`, key: `parc-${item}-${n}` });
    }
  }
}

/** Gastos que marcam a estação (festa junina, férias, Natal, volta às aulas).
 * @param {ReturnType<typeof _book>['add']} add */
function _seasonal(add) {
  /** [conta, data, valor, categoria, favorecido, nota, agendamento] */
  const once = [
    ['cartao', '2025-06-10', 18000, 'c_presentes', 'Loja Avenida', 'Dia dos Namorados'],
    ['cartao', '2025-06-14', 16000, 'c_passeios', 'Colégio Horizonte', 'Festa junina da escola'],
    ['cartao', '2025-07-14', 98000, 'c_viagens', 'Pousada Serra Azul', 'Férias de julho'],
    ['cartao', '2025-07-19', 26000, 'c_roupas', 'Loja Avenida', null],
    ['cartao', '2025-08-08', 18000, 'c_presentes', 'Loja Avenida', 'Dia dos Pais'],
    ['aurora', '2025-10-15', 318000, 'c_seguro', 'Seguradora Horizonte', 'Renovação do seguro do carro', 'seguro'],
    ['cartao', '2025-10-10', 26000, 'c_presentes', 'Loja de Brinquedos', 'Dia das Crianças'],
    ['cartao', '2025-10-22', 96000, 'c_manut', 'Auto Center Via Sul', 'Quatro pneus e alinhamento'],
    ['cartao', '2025-11-29', 42000, 'c_roupas', 'Loja Avenida', 'Black Friday'],
    ['cartao', '2025-12-13', 120000, 'c_presentes', 'Loja Avenida', 'Presentes de Natal'],
    ['cartao', '2025-12-23', 45000, 'c_mercado', 'Mercado Boa Compra', 'Ceia de Natal'],
    ['cartao', '2025-12-27', 60000, 'c_viagens', 'Pousada Mar Azul', 'Réveillon'],
    ['aurora', '2026-01-12', 238000, 'c_ipva', 'Secretaria da Fazenda', 'IPVA 2026 — cota única', 'ipva'],
    ['aurora', '2026-01-12', 16000, 'c_ipva', 'Secretaria da Fazenda', 'Licenciamento 2026', 'licenciamento'],
    ['aurora', '2026-01-15', 195000, 'c_iptu', 'Prefeitura Municipal', 'IPTU 2026 — cota única', 'iptu'],
    ['coral', '2026-01-08', 136000, 'c_escola', 'Colégio Horizonte', 'Matrícula 2026', 'matricula'],
    ['cartao', '2026-01-10', 60000, 'c_viagens', 'Pousada Serra Azul', 'Fim de semana na serra'],
    ['cartao', '2026-02-03', 135000, 'c_material', 'Papelaria Escolar', 'Lista de material e livros', 'material'],
    ['cartao', '2026-02-04', 32000, 'c_roupas', 'Loja Avenida', 'Uniforme escolar'],
    ['coral', '2026-02-10', 120000, 'c_dentista', 'Clínica Sorriso', 'Aparelho ortodôntico — entrada'],
    ['cartao', '2026-02-14', 45000, 'c_passeios', 'Bloco da Praça', 'Carnaval'],
    ['cartao', '2026-04-03', 15000, 'c_presentes', 'Chocolates da Serra', 'Páscoa'],
    ['cartao', '2026-05-08', 25000, 'c_presentes', 'Loja Avenida', 'Dia das Mães'],
    ['cartao', '2026-06-06', 17000, 'c_passeios', 'Colégio Horizonte', 'Festa junina da escola'],
    ['cartao', '2026-06-10', 19000, 'c_presentes', 'Loja Avenida', 'Dia dos Namorados'],
  ];
  for (const [acct, date, amount, category, payee, notes, schedule] of once) {
    add({ acct: String(acct), date: String(date), amount: -Number(amount), category: String(category),
      payee: String(payee), notes: notes ? String(notes) : null, ...(schedule ? { schedule: String(schedule) } : {}) });
  }
}

/**
 * Prestações das duas dívidas, como o Actual as registra: um split com o capital
 * transferido para a conta do empréstimo (patrimônio: a dívida cai) e os juros e o
 * seguro como despesa da categoria. Financiamento em SAC (amortização fixa);
 * crédito pessoal em Price (parcela fixa).
 * @param {ReturnType<typeof _book>['add']} add
 */
function _debts(add) {
  const plans = [
    { acct: 'aurora', loan: 'financ', day: 10, category: 'c_financ', payee: 'Banco Aurora', schedule: 'financ',
      notes: 'Prestação do financiamento habitacional', extra: FINANC.insurance,
      split: (/** @type {number} */ balance) => {
        const interest = Math.round(balance * FINANC.monthlyRate);
        return { amortization: FINANC.amortization, interest };
      } },
    { acct: 'coral', loan: 'credito', day: 5, category: 'c_emprestimo', payee: 'Banco Horizonte', schedule: 'credito',
      notes: 'Parcela do crédito pessoal', extra: 0,
      split: (/** @type {number} */ balance) => {
        const interest = Math.round(balance * LOAN.monthlyRate);
        return { amortization: Math.min(balance, LOAN.installment - interest), interest };
      } },
  ];
  for (const plan of plans) {
    let balance = -Number(ACCOUNTS.find(a => a[0] === plan.loan)?.[4]);
    for (const month of MONTHS) {
      const date = businessDay(dateOf(month, plan.day));
      if (date > TODAY || balance <= 0) continue;
      const { amortization, interest } = plan.split(balance);
      add({ acct: plan.acct, date, amount: -(amortization + interest + plan.extra), payee: plan.payee, notes: plan.notes,
        schedule: plan.schedule, key: `${plan.loan}-${month}`, split: [
          { amount: -amortization, transfer: plan.loan, notes: 'Amortização' },
          { amount: -(interest + plan.extra), category: plan.category, notes: plan.extra ? 'Juros e seguro' : 'Juros' },
        ] });
      balance -= amortization;
    }
  }
}

/** Saldo de uma conta no fim de `date`, com o saldo de abertura. @param {Entry[]} entries
 * @param {string} acct @param {string} date */
function balanceAt(entries, acct, date) {
  let total = 0;
  for (const e of entries) {
    if (e.date > date) continue;
    if (e.acct === acct) total += e.amount;
    if (e.transfer === acct) total -= e.amount;
    for (const part of e.split ?? []) if (part.transfer === acct) total -= part.amount;
  }
  return total;
}

/** Aportes mensais e o repasse entre as contas do casal. Em janeiro e fevereiro os
 * aportes param: o 13º que ficou na conta paga IPVA, IPTU, matrícula e material.
 * @param {ReturnType<typeof _book>['add']} add */
function _transfers(add) {
  for (const month of MONTHS) {
    const day6 = businessDay(dateOf(month, 6));
    if (day6 <= TODAY) {
      add({ acct: 'coral', date: day6, amount: -300000, transfer: 'aurora', notes: 'Repasse para a conta da casa', schedule: 'repasse' });
      if (month !== '2026-01') {
        add({ acct: 'aurora', date: day6, amount: -70000, transfer: 'longo', category: 'c_invest',
          notes: 'Aporte mensal — Tesouro e CDB', schedule: 'aporte-invest' });
      }
      if (!['2026-01', '2026-02'].includes(month)) {
        add({ acct: 'aurora', date: day6, amount: -50000, transfer: 'reserva', category: 'c_reserva',
          notes: 'Aporte da reserva', schedule: 'aporte-reserva' });
      }
    }
  }
}

/** Fatura do Cartão Coral: fecha no dia 28 e vence no dia 5, paga integralmente do
 * Banco Aurora. A fatura é transferência entre contas, nunca despesa.
 * @param {Entry[]} entries @param {ReturnType<typeof _book>['add']} add */
function _cardBills(entries, add) {
  for (const month of MONTHS) {
    const due = businessDay(dateOf(month, 5));
    if (due > TODAY) continue;
    const closing = dateOf(addMonths(month, -1), 28);
    const owed = -balanceAt(entries, 'cartao', closing);
    if (owed <= 0) continue;
    add({ acct: 'aurora', date: due, amount: -owed, transfer: 'cartao', notes: 'Pagamento da fatura do Cartão Coral',
      schedule: 'fatura', key: `fatura-${month}` });
  }
}

/** Rendimentos do mês (último dia) e depósitos do FGTS (dia 7).
 * @param {Entry[]} entries @param {ReturnType<typeof _book>['add']} add */
function _offBudget(entries, add) {
  const rates = [['longo', 0.0088], ['reserva', 0.0092], ['fgts', 0.0025]];
  for (const month of MONTHS) {
    const fgtsDate = businessDay(dateOf(month, 7));
    if (fgtsDate <= TODAY) {
      const slip = monthlySlip(addMonths(month, -1));
      add({ acct: 'fgts', date: fgtsDate, amount: slip.fgtsRecolher ?? 0, payee: 'Vértice Engenharia', notes: 'Depósito FGTS' });
    }
    const last = dateOf(month, 31);
    if (last >= TODAY) continue;
    for (const [acct, rate] of rates) {
      add({ acct: String(acct), date: last, amount: Math.round(balanceAt(entries, String(acct), last) * Number(rate)),
        payee: null, notes: 'Rendimento' });
    }
  }
  for (const slip of payslips().filter(s => s.tipo === 'decimoTerceiro')) {
    add({ acct: 'fgts', date: slip.disponibilidade, amount: slip.fgtsRecolher ?? 0, payee: 'Vértice Engenharia',
      notes: 'Depósito FGTS — 13º' });
  }
}

/** O livro inteiro: abertura em 31/05/2025, 12 meses fechados e junho até hoje. @returns {Entry[]} */
function buildLedger() {
  const { entries, add } = _book();
  for (const [acct, , , , opening] of ACCOUNTS) {
    add({ acct: String(acct), date: OPENING_DATE, amount: Number(opening), opening: true, notes: 'Saldo inicial',
      key: `abertura-${acct}` });
  }
  _income(add);
  _housing(add);
  _family(add);
  _card(add);
  _everyday(add);
  _weekends(add);
  _installments(add);
  _seasonal(add);
  _debts(add);
  _transfers(add);
  _cardBills(entries, add);
  _offBudget(entries, add);
  return entries.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

module.exports = { buildLedger, balanceAt, FINANC, LOAN };
