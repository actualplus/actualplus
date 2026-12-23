- Pluggy: a atualização é pedida uma vez por conexão (clique no Meu Pluggy) e acompanhada pela API oficial
  (`GET /items/{id}`, a cada ~20 s por até 6 min, em paralelo). O pedido fica gravado antes do clique e não
  é repetido por 60 min; conexão em `UPDATING` não é clicada. Conclusão tardia entra no ciclo seguinte (cheio
  ou leve), sem repetir e-mail, push diário ou LLM. A escada de três tentativas em série, as rodadas e o prazo
  da janela crítica foram removidos.
- Pluggy: só o pedido sem resposta há 6 h (dia útil) ou 24 h (dia não útil) vira falha e entra na queda única
  sem segundo atraso; autorização ou credencial pendente avisa na hora, uma vez por episódio. API oficial
  fora (5xx, timeout, 429) deixa o estado desconhecido e não conta como erro nem recuperação.
- Sync manual e por conta respondem que o pedido foi aceito ou já está em andamento, sem esperar o resultado.
