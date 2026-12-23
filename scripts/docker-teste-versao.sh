#!/usr/bin/env bash
# Só o Actual+ diante de um servidor em outra versão: o health e o log dizem as
# duas versões, o auto-reparo do SDK recusa e o container não reinicia.
#   scripts/docker-teste-versao.sh <imagem>
set -euo pipefail

image="$1" other=26.11.0
id="versao-$$"
app="$id-app" server="$id-server" data="$id-data"
base=http://127.0.0.1:18766
body="$(mktemp)"

cleanup() {
  status=$?
  if [ "$status" != 0 ]; then docker logs "$app" 2>&1 | tail -n 60 || true; fi
  docker rm -f "$app" "$server" >/dev/null 2>&1 || true
  docker volume rm "$data" >/dev/null 2>&1 || true
  docker network rm "$id" >/dev/null 2>&1 || true
}
trap cleanup EXIT

in_image() {
  docker run --rm -v "$data:/data" --entrypoint node "$image" "$@"
}

expected="$(in_image -p "require('/app/package.json').dependencies['@actual-app/api']")"
test "$expected" != "$other"
docker network create "$id" >/dev/null
docker run -d --name "$server" --network "$id" --network-alias actual \
  "actualbudget/actual-server:$other" >/dev/null

in_image -e '
  const { demoParameters } = require("/app/tools/demo/parametros.js");
  const parameters = demoParameters({ serverUrl: "http://actual:5006", password: "ficticia",
    budgetId: "00000000-0000-0000-0000-000000000000", budgetName: "Teste", accountIds: {} });
  parameters.actual.sdkAutoRepair = true;
  require("/app/lib/parameters.js").saveParameters(parameters);
'
hash="$(in_image -e '
  require("/app/daemon/session.js").hashPassword("senha-ficticia-123").then(h => console.log(h));
')"
# Com o servidor ainda subindo, a primeira consulta de versão sai inconclusiva e
# a próxima só vem 60 s depois: a espera abaixo passaria do ponto em que o
# daemon desiste do SDK (~135 s) e o container reinicia.
for _ in $(seq 1 60); do
  if docker exec "$server" node -e \
    "fetch('http://127.0.0.1:5006/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"; then
    break
  fi
  sleep 2
done
docker run -d --name "$app" --network "$id" --restart unless-stopped -p 127.0.0.1:18766:8765 \
  -v "$data:/data" -e FRONTEND_ENABLE=1 -e FRONTEND_HOST=0.0.0.0 \
  -e "FRONTEND_PASSWORD_HASH=$hash" "$image" >/dev/null

for _ in $(seq 1 60); do
  code="$(curl -s -o "$body" -w '%{http_code}' "$base/api/health" || true)"
  if grep -q sdk_version_mismatch "$body"; then break; fi
  sleep 2
done
cat "$body"
echo
test "$code" = 503
grep -qF "\"sdk\":{\"expected\":\"$expected\",\"found\":\"$other\"}" "$body"
docker logs "$app" 2>&1 | grep -F "esperada $expected, encontrada $other"

repair="$(docker exec "$app" node -e "
  require('/app/actual/version.js').repairSdkVersion('$other')
    .then(r => console.log('REPARO ' + JSON.stringify(r)));
" | sed -n 's/^REPARO //p')"
echo "auto-reparo no container: $repair"
grep -q '"ok":false.*sem permissão de escrita' <<<"$repair"

# Tempo de sobra para um laço de reinício aparecer.
sleep 90
test "$(docker inspect -f '{{.RestartCount}} {{.State.Running}}' "$app")" = '0 true'
