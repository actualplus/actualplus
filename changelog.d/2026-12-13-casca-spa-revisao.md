- Casca da SPA: sair (ou ter a sessão revogada) só dá a limpeza por concluída quando o
  IndexedDB confirma a exclusão; as outras abas são avisadas e param de gravar no cache, e as
  respostas em voo são descartadas.
- Casca da SPA: logout interrompido (aba fechada no meio ou POST que falhou) é retomado na
  próxima abertura ou login; o cache só volta depois da exclusão local confirmada, sem
  repovoar a sessão anterior nem encerrar a sessão nova.
- Casca da SPA: a reconexão e a atualização automática usam a recarga da própria página, então um
  rascunho da Configuração não é mais descartado nem navegação por teclado perde o foco do conteúdo novo.
- Casca da SPA: cada gatilho é acompanhado pelo próprio ID, candidatos de pagamento em conta USD
  aparecem em dólar no diálogo de vincular, a navegação offline sem cache mantém a tela e oferece
  nova tentativa, o Chart.js reusa a URL versionada do precache e o boot pede a resposta enxuta.
- Casca da SPA: abas abertas antes da atualização continuam acompanhando o gatilho pelo polling
  antigo (sem `id`), que responde sem cache durante a transição; `id` inválido segue rejeitado.
