- Topbar: um único botão "Dados do orçamento" substitui o menu Atualizar. Ele roda o bank sync do
  Actual Budget nas contas Pluggy vinculadas, grava no servidor e só então baixa o orçamento
  atualizado; com gravação pendente não baixa, e falhas por conta aparecem na mensagem.
- Sobre mostra a "Última importação do extrato" só a partir de importações bem-sucedidas.
- Atualização compatível com o rollback só de código: o esquema do banco e o documento de estado
  mantêm a versão que a versão anterior lê e grava.
