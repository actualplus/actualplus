# Ferramenta: auditoria_fechamento

| Ferramenta | O que devolve |
|---|---|
| `auditoria_fechamento` | A fotografia do mês fechado contra o razão atual: diferença total e por categoria, o que a trilha explica e o que não |

- `mes` (`YYYY-MM`) é obrigatório; `incluirAlteracoes` (padrão `false`) traz `rows` paginadas por cursor
  assinado, válido por 15 minutos e preso ao orçamento, ao mês e à fotografia.
- **Fotografia.** O ciclo do Actual+ a grava uma vez, depois de a importação concluir, só para o mês
  imediatamente anterior e a partir do dia 10 (fuso de Brasília). Origem `regular` no dia 10, `tardia`
  depois. A primeira válida não é regravada; meses anteriores à publicação não são reconstruídos.
  Guarda id, data, conta, categoria e grupo, receita ou despesa e valor, e a configuração das
  categorias na mesma transação (para onde cada id aponta, grupo, se é de receita ou de
  transferência) — sem nomes, favorecido, nota ou descrição — e segue a retenção fiscal da trilha.
- **Perímetro**: contas em USD, contas fora do orçamento e transferências do grupo de transferência
  ficam fora. Diferente do `resumo_mes`, que também exclui saldo inicial de conta e categorias de
  aporte configuradas fora do grupo de transferência, a fotografia inclui os dois.
- `status`: `unchanged`, `changed`, `partial` (`motivo` `diferenca_sem_evento` ou `trilha_incompleta`)
  ou `unavailable` (`sem_fotografia`, `mes_nao_fechado`, `fonte_indisponivel`, `orcamento_ambiguo`).
  `unavailable` nunca traz zeros.
- `diferenca` é atual menos fotografia: `receita`, `despesa` (positiva: 100 para 120 é `+20`) e `saldo`
  (receita menos despesa). `porCategoria` lista as categorias tocadas, mesmo com total zero.
- **Atribuição.** Um lançamento só é `atribuida` quando passa em duas camadas. Lançamento: data, conta, categoria gravada, valor, vínculo de
  transferência e exclusão, da fotografia aos atuais, explicados por eventos confirmados e
  posteriores à captura, sem salto. Configuração: a categoria gravada atual, resolvida com a
  configuração da fotografia e com a atual, dá o mesmo resultado; senão é `escopo_configuracao`,
  nunca atribuído (inclui categoria criada depois da captura). Não há
  rateio. Edição feita em outro cliente do Actual não gera evento e fica em `naoAtribuida`.
- **Prova por tipo.** Criação só explica a entrada se data, conta, categoria e valor, seguidos dos
  eventos posteriores, chegam aos atuais, e se o vínculo de transferência da criação, seguido dos
  eventos de vínculo, chega a desfeito. Quem saiu de uma categoria de transferência (na configuração
  da fotografia) entra como `transferencia` e exige a cadeia de eventos de categoria até a atual.
  Transferência por vínculo exige `transfer_id` antes e depois ou
  favorecido de destino conhecido (de transferência para virar, comum para desfazer). Exclusão tem de
  ser o último evento. Na dúvida, fica em `naoAtribuida`.
- Tipos: `incluido`, `excluido`, `valor_alterado`, `data_movida` (para dentro ou fora do mês),
  `categoria_alterada`, `transferencia` (virou ou deixou de ser) e `escopo_configuracao` (a
  configuração mudou para o lançamento, ou ele mudou de conta ou de perímetro; só a troca de conta
  registrada, com a configuração intacta, é atribuível). Sem evento, o que entrou no mês aparece como `incluido`.
- Data trocada dentro do mesmo mês ou configuração de categorias que não afeta o mês mudam a
  impressão digital, mas não são alteração.

## Limites conhecidos

- Categoria criada depois da fotografia nunca é atribuída.
- A configuração das contas não é guardada: só a troca de conta do lançamento, registrada na trilha,
  é atribuível.
- Mudança de configuração (categoria, grupo ou conta) nunca é atribuída.
