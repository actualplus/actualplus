- Pluggy: a leitura da lista de itens do Meu Pluggy repete 5xx e timeout até três vezes (5, 15 e 30 s);
  a espera por conexão é de até 240 s todos os dias; em dia não útil a janela crítica refaz a rodada a cada
  30 min e tem prazo de até 3 h (limitado pelo silêncio noturno, nunca menor que 60 min). Tentativa que
  termina com sucesso depois do prazo vale; sem sucesso, o prazo encerra.
- Alertas: a falha de sync, de importação das contas Pluggy, do Open Finance por erro de API e o fim da
  janela crítica viram um único aviso por queda (dia útil na primeira falha; dia não útil a partir de 6 h),
  com aviso de recuperação e duração; autorização pendente e contas que não são Pluggy seguem imediatos.
- Open Finance: com `/accounts` fora do ar, só os meses sem `.complete` contam como falha, e o aviso nomeia
  banco e mês.
- Integridade da importação: só achados novos geram alerta, o texto traz conta, data DD/MM, valor e descrição
  (sem UUID), e débito de conta bancária contabilizado depois de fim de semana ou feriado (até 3 dias úteis)
  deixa de alertar.
- Pluggy: a recuperação de conta ligada à Pluggy é registrada pelos dois caminhos do bank sync, também
  quando a conta não está marcada em `contas[].pluggy`; conta não tentada por nenhum caminho não é
  conferida nem recebe `ok`.
