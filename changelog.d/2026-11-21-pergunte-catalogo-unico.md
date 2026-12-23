- Pergunte: o laço de ferramentas passa a usar o mesmo catálogo único do conector MCP
  (`daemon/ferramentas/modulos/`). As ferramentas que não tinham bloco próprio no painel
  ganham um bloco genérico com tabela, valores na escala e na cor das listas e o link da
  tela de origem; `listar_contas` devolve saldo, moeda e total em BRL nos dois canais.
- Privacidade: o texto de consentimento do Pergunte sobe para a versão 4 e passa a listar
  saldos de contas e dívidas, holerites, IRPF, dados brutos do banco e da Pluggy,
  agendamentos, pendências, plano e regras entre o que pode ser enviado ao provedor.
- Testes: `tests/pergunte-paridade.test.js` reprova ferramenta (ou schema de saída) que
  exista no MCP e não no Pergunte, ou vice-versa.
