# Fixtures de teste

`netcheck-cert.pem` / `netcheck-key.pem` — par self-signed **descartável**
(CN=localhost, SAN `localhost` e `127.0.0.1`, RSA 2048, válido até 2126), gerado
só para os testes de `lib/netcheck.js` subirem um servidor TLS em `127.0.0.1:0`.

Não é segredo: nunca foi usado em produção, não protege nada e não tem
contraparte confiada em lugar nenhum. Ele existe para exercitar os dois lados do
gate de certificado do probe — aceito quando o alvo confia nele por `ca` (a
verificação continua ligada; o SAN de IP é o que deixa o nome conferir) e
**recusado** sem essa confiança, que é o caso do portal cativo.

Regerar, se um dia expirar:

```bash
openssl req -x509 -newkey rsa:2048 -days 36500 -nodes \
  -keyout netcheck-key.pem -out netcheck-cert.pem -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"
```

`actual-schema.sql` — snapshot estrutural do schema do Actual, **sem nenhum dado**
(tabelas, índices e views; `sqlite3 .schema --nosys`). Existe para que o
guardião `tests/um-assunto-um-numero.test.js` rode todas as consultas sobre o formato
real do banco: fixture de tabela recriada à mão com só as colunas usadas já passou verde
sobre bug de formato. Regerar depois de uma migração do Actual:

```bash
sqlite3 -readonly /var/lib/actualplus/actual-budget/Example-Budget/db.sqlite '.schema --nosys' > tests/fixtures/actual-schema.sql
```
