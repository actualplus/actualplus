- Transferências: o pagamento de fatura de cartão por boleto, pago da conta corrente da mesma
  instituição, passa a virar transferência conta → cartão. O débito em boleto só é candidato
  quando existe o crédito de pagamento no cartão (mesmo valor, até 2 dias); boletos comuns não
  aparecem em pendências. Os créditos repetidos do mesmo pagamento não são apagados: aparecem
  em pendências como "crédito duplicado do pagamento de fatura", para apagar à mão.
  Exceção: quando o débito está vinculado a um crédito PENDING de boleto e o crédito POSTED do
  mesmo pagamento chega (troca inequívoca: um débito, um POSTED, mesmo valor e conexão, até
  2 dias), o vínculo passa ao POSTED e o PENDING é apagado, porque o Actual apaga a outra ponta
  ao tirar o favorecido de transferência. A exclusão é registrada no log; o PENDING apagado não
  aparece como duplicado.
