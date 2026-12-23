- Configuração: novo botão "Conectar banco" abre o widget Pluggy Connect (MeuPluggy), registra a
  conexão na lista própria do Actual+ (`pluggy.itemIds`) e abre a janela "Vincular contas", que liga
  cada conta Pluggy a uma conta do orçamento (`pluggy.vinculos`, só no Actual+). Cada conexão lista
  instituições, contas e estado, e pode ser removida da lista sem apagar o item na Pluggy. Saldo,
  faturas, dívidas e investimentos usam o vínculo do Actual+ primeiro e o do Actual como reserva.
  Em autorização a vencer, vencida ou "aguardando você", "Renovar" abre o widget em modo de
  atualização. A política de segurança libera o CDN e o iframe da Pluggy só nessa página.
