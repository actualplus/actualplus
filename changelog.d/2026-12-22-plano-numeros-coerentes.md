### Corrigido

- Plano: "Não alocado" é o mesmo na barra, na Evolução do plano e no e-mail.
- Investimentos mede só a folha regular; a previdência de folha extraordinária sai do pilar, da
  composição, de Relatórios e do fecho dos descontos, e segue como campo informativo.
- Plano: a frase do déficit compara os usos com o que entrou; o cabeçalho compara o pago pela conta
  com o orçado; o tooltip da receita-base explica o que entra sem afirmar que não há orçado.
- MCP `plano`: `composicao.receitaExtraordinaria` traz só `valor` e `natureza` (saem `liquido` e
  `previdencia`); a previdência fica em `pilares.investimentos.previdenciaExtraordinaria`.
- Dicas da Poupança e da Taxa de aporte mostram a previdência de folha extraordinária como termo
  próprio, para a conta fechar; `taxaDeAportes` do MCP segue igual à Taxa de aporte de Relatórios.
- Grade: as linhas das folhas extraordinárias passam a se chamar "creditadas" (13º, férias, PLR,
  rescisão e outra folha).
- Efeitos: o Caixa do mês sobe no valor da previdência extraordinária (antes subtraída sem ter entrado
  na receita); a folga diária pode diminuir enquanto a meta de Investimentos estiver aberta, porque
  essa previdência não abate mais a meta; o Não alocado também muda em mês com folha extraordinária e
  sem folha regular conciliada.
