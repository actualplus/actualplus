'use strict';
// Conjunto PÚBLICO das capturas: as imagens do README e do site.
//
// Os números saem de um livro de lançamentos de 12 meses (persona e livro em
// `demo/ledger.js`), gravado num banco com o schema real do Actual e lido pelas
// funções de produção (`demo/build.js`): patrimônio, receita, despesa,
// agendamentos, fatura e holerite batem entre páginas e e-mails porque vêm do
// mesmo livro, e não de números escritos à mão por tela.
//
// O livro roda em processo próprio: ele monta ambiente de teste, configuração,
// relógio fixo (12/06/2026) e banco, e nada disso pode vazar para quem importa
// este módulo (o gerador e os testes). `fixtures.js` continua sendo a base dos
// testes de navegador e não entra nas imagens publicadas, exceto `mercado` (dado
// oficial do Banco Central, não do usuário) e o bloco de viagens do Executivo,
// cenário sintético enquanto o livro público não tem lançamentos de viagem.

const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fixtures = require('./fixtures.js');

const BUILD = path.join(__dirname, 'demo', 'build.js');

/** Leitura editorial de cada e-mail nas duas línguas (sem números: os valores
 * saem do livro, e os testes validam o texto contra os fatos da própria captura). */
const READINGS = {
  'pt-BR': {
    weekly: 'A semana gastou mais que a anterior, puxada pela parcela do notebook escolar e pela festa junina. '
      + 'O Gasto livre segue bem abaixo do teto, e Reserva e Investimentos já cumpriram o alvo do mês.',
    executive: 'Maio fechou no azul e o patrimônio avançou no mês. O Gasto livre e os Fixos fecharam dentro do '
      + 'teto; a Reserva, ainda abaixo do alvo de seis meses, é a prioridade antes de ampliar os aportes em '
      + 'Investimentos.',
  },
  en: {
    weekly: 'The week cost more than the previous one, lifted by the school laptop installment and the June festival. '
      + 'Guilt-free spending stays well below the cap, and the Emergency fund and Investments already met '
      + 'this month\'s target.',
    executive: 'May closed in the black and net worth advanced during the month. Guilt-free spending and Fixed '
      + 'costs closed within the cap; the Emergency fund, still short of the six-month target, is the priority '
      + 'before increasing Investments.',
  },
};

/** Executa o livro num processo novo, com ambiente de teste próprio. */
function buildPublicFixtures() {
  const env = { ...process.env };
  delete env.ACTUALPLUS_CACHE_DIR;
  delete env.NODE_TEST_CONTEXT;
  let out;
  try {
    out = execFileSync(process.execPath, [BUILD], {
      env, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    throw new Error(`dataset público das capturas falhou (${BUILD}):\n${error.stderr || error.message}`);
  }
  const dataset = JSON.parse(out);
  // A leitura dos e-mails é escrita pelo LLM em produção; na captura ela é
  // editorial, sem números (os números continuam vindo só do livro, e os testes
  // de coerência os conferem). O validador de leitura roda sobre ela.
  return {
    ...dataset,
    weekly: { ...dataset.weekly, reading: READINGS['pt-BR'].weekly },
    executive: { ...dataset.executive, workTrips: fixtures.executive.workTrips, reading: READINGS['pt-BR'].executive },
    mercado: fixtures.mercado,
    daily: { ...dataset.daily, mercado: fixtures.mercado },
  };
}

const publicFixtures = buildPublicFixtures();

module.exports = { publicFixtures, READINGS };
