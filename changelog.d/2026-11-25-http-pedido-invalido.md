- API HTTP: pedido com URL/Host inválido recebe 400 e a conexão é encerrada, em
  vez de ficar aberta sem resposta.
- Corpo de pedido com caractere acentuado cortado entre blocos é lido sem
  corromper o texto (descrições e avisos salvos voltam corretos).
- Sino: avisar pela interface e marcar notificações como lidas deixam de
  descartar as respostas guardadas das telas.
