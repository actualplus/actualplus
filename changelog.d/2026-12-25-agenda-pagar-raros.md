- Agenda: a pendente de uma série já encerrada continua na lista e pode ser paga, pulada ou marcada
  como paga; o **Pagar** também aparece para a pendente vista no fim de semana. Uma tentativa que
  falhou não oferece mais o lançamento da ocorrência seguinte como se fosse o dela. Sincronização
  parada recusa o pagamento depois de 20 segundos, sem lançar.
  Repetir reconhece o lançamento já criado mesmo quando uma regra mudou a data dele, e uma
  tentativa gravada pela versão anterior não impede mais a confirmação nem o pagamento.
  Pagar a pendente de uma série encerrada não cria vencimentos novos, e, se o app parar no meio
  do envio e não der para saber de quem é o lançamento, a repetição responde “não confirmado”.
