# Princípios de design

Vale para app, landing, e-mails e ícones. Cada regra aponta a sua fonte única: reutilize-a em vez
de criar outra. Rótulos seguem o [CONTEXT.md](../CONTEXT.md).

## Onde conferir

- **Larguras: 360, 390, 412, 440 e 1440.** Ajuste pequeno: 390 e 1440 com cenário cheio. Telefone
  se prova em WebKit, não em Chromium estreito.
- **Três volumes de dados**: início do mês (vazio ou pouco), meio e dia do salário ou fim do mês
  (cheio), com calendário e estado coerentes. Ver alturas, vazios, quebras, rolagem, legendas,
  totais e expansores.
- **Fixture com nomes longos**: nome curto de categoria esconde corte e linha dobrada
  (`CATEGORIA_LONGA` nos testes de navegador).

## Vocabulário e texto

- Um conceito, um nome: [CONTEXT.md](../CONTEXT.md), guardado por `tests/vocabulario.test.js` e
  `tests/rotulos-canonicos.test.js`.
- Texto novo entra em `locales/en/` e `locales/pt-BR/` juntos (`npm run i18n:check`).
- `text-note` (nota curta) usa a largura do componente; `text-prose` (explicação) limita a medida
  de leitura. Nunca `nowrap` para forçar uma linha (`web/app.css`).

## Dinheiro

| Nível | Uso | Token (`web/app.css`) | Desktop / telefone |
|---|---|---|---|
| 1 | cabeçalho da página | `--type-balance` | 28 / 22 |
| 2 | card ou KPI | `--type-value-kpi` | 22 / 18 |
| 3 | faixa de resumo | `--type-value-summary` | 18 / 15 |
| 4 | listas e tabelas | `--type-body`, `--type-secondary` | 14–12 / 13–11 |

- Nenhum card passa do nível 1. Nenhum `font-size` em px literal fora do `:root`.
- Sinal, texto e cor vêm de `Fmt.signedValue` (`lib/format-shared.js`).
- **Lançamento, em toda lista**: entrada `val-pos`, saída `val-out`, transferência sem cor. Na
  página Transações a mesma regra é `flowValueClass` (`web/transacoes-model.js`). Nunca
  `amount < 0 ? …` solto numa tela. Saldo, total e desvio não seguem essa regra.
- Privacidade: `web/privacy.js` é o único dono da máscara. Dinheiro sem `R$`/`US$` leva `.prv`;
  atributos e canvas também são mascarados.

## Tooltip

- Explica para leigo o que é, o que entra e o que fica de fora (transferências, aportes,
  empréstimos; realizado, agendado ou projetado; período). Número ambíguo exige um.
- Não repete número, rótulo nem frase visível. Sem nada a acrescentar, não existe. Painel de
  detalhe segue a mesma regra.
- Use `data-tooltip` (`initTooltip`, `web/app.js`) ou `mountPageHead({tooltip})`, nunca `<title>`.

## Tabelas e listas

- `.dtable` é o componente de tabela (`web/app.css`); `fc-grade` (N colunas) é a única exceção.
- Coluna compartilhada entre linhas não usa `max-content`: cada linha é um grid próprio.
- Número leva `.num` e nunca trunca; texto leva `.trunc` e pode truncar. Coluna identificadora tem
  piso de 95px e nunca `minmax(0, …)`.
- Não coube em 390px: primeiro `.cell-drop` em texto secundário, depois colunas fixas menores,
  por fim `.tscroll` com identificador fixo e tracks em px. Nunca esconda coluna de dinheiro.
- Compressão de tabela só em 480px. Largura disponível (a barra lateral muda) pede `@container`
  (ratchet T31 em `tests/frontend-design-system.test.js`).
- Barra lateral: sem escolha do usuário, nasce recolhida entre 769 e 1199px (`web/boot.js`). Nenhuma
  caixa estoura na horizontal entre 1024 e 1920px, nem por alvo de toque ou sangria de linha.
- Vazio é `emptyState` (`web/components.js`); par rótulo–valor é `.kv-row`; barra de progresso é
  `.meter`.
- Todo `<select>` leva `.sel` e campo usa `--type-input` (menos de 16px dá zoom no iOS). Seletor
  solto no meio do conteúdo usa `compactSelect` (`web/components.js`).

## Gráficos

- Só tema escuro. Cor nova é validada contra `--surface2` (skill de dataviz, modo escuro).
- Forma pelo trabalho do dado: série no tempo é linha da esquerda para a direita; tabela é forma
  legítima; nunca dois eixos y.
- **Cor segue a entidade** (`--seg-*`) em todas as telas. Status não vira cor de série: alerta é
  `--amber-l`, falha `--red-h`; meio-termo nunca é cinza.
- Verde e vermelho sempre com segunda pista (posição, valor impresso ou marcador).
- Legenda em HTML (não a do Chart.js); uma série, sem legenda. Todo canvas tem `role="img"` e
  `aria-label`, e fica sozinho no `.chart-card` (senão cresce sem limite).
- Texto sobre cor cheia escolhe a tinta por contraste (`inkOn`, `legibleTint` em
  `web/charts.js`). O gráfico cabe no card, sem rolagem horizontal.

## Identidade

- Plus Jakarta Sans local; a mesma pilha em `web/app.css`, `site/site.css` e `Fmt.FONT_STACK`
  (`tests/frontend-tipografia.test.js`).
- Cores iguais entre app e site (`tests/site-theme.test.js`). A escala tipográfica difere de
  propósito com os mesmos nomes: não copie regra de um para o outro.
- Caixa alta só em título de card ou seção e cabeçalho de tabela. Ação pendente é accent;
  vermelho é falha.
- Ícone de app é opaco, sem cantos arredondados: o sistema arredonda.
