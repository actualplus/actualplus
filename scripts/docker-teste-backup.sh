#!/usr/bin/env bash
# Executa os blocos de backup e restauração do README.md numa instalação com as
# imagens :ci e confere que os volumes voltam byte a byte e o app os abre.
#   scripts/docker-teste-backup.sh compose.yaml|compose.completo.yaml
set -euo pipefail

file="$1"
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
base=http://127.0.0.1:8765
export COMPOSE_FILE="$file" COMPOSE_PROJECT_NAME="bkp-$$"
export ACTUALPLUS_VERSION=ci ACTUALPLUS_COMPLETO_IMAGE=actualplus-completo:ci

case "$file" in
compose.yaml) services=(actualplus actual) server=http://actual:5006 ;;
compose.completo.yaml) services=(actualplus) server=http://127.0.0.1:5006 ;;
*)
  echo "uso: $0 compose.yaml|compose.completo.yaml" >&2
  exit 2
  ;;
esac

cleanup() {
  status=$?
  if [ "$status" != 0 ]; then docker compose logs --tail 60 || true; fi
  docker compose down -v >/dev/null 2>&1 || true
}

readme_block() {
  awk -v mark="<!-- readme:$1 -->" '
    index($0, mark) { found = 1; next }
    found && /^ *```bash/ { code = 1; next }
    code && /^ *```/ { exit }
    code' "$root/README.md"
}

wait_for() {
  for _ in $(seq 1 90); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  echo "tempo esgotado: $*" >&2
  return 1
}

budget_ready() {
  curl -sf "$base/api/health" | grep -q '"budgetReady":true'
}

in_volume() {
  docker compose run --rm --no-deps -T --user root --entrypoint sh "$1" -c "$2"
}

digest() {
  for service in "${services[@]}"; do
    in_volume "$service" 'cd /data && find . -type f | LC_ALL=C sort | xargs -d "\n" sha256sum'
  done
}

# A instalação numa pasta própria, como a de quem baixou os compose da release.
cp "$root"/compose.yaml "$root"/compose.simples.yaml "$root"/compose.completo.yaml "$work/"
printf 'ACTUALPLUS_DEMO=1\n' >"$work/.env"
docker tag actualplus:ci ghcr.io/actualplus/actualplus:ci
cd "$work"
trap cleanup EXIT

docker compose up -d --pull never --no-build
wait_for curl -sf -o /dev/null "$base/login"
wait_for docker compose exec -T actualplus node -e \
  "fetch('$server/info').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
docker compose exec -T -e "DEMO_ACTUAL_URL=$server" actualplus node tools/demo/semear.js
wait_for budget_ready

eval "$(readme_block backup)"
backups=(backup-2*)
export backup="${backups[0]}"
# A restauração é exercitada com caminho absoluto, fora da instalação, e relativo.
if [ "$file" = compose.yaml ]; then
  outside="$(mktemp -d)"
  mv "$backup" "$outside/"
  backup="$outside/$backup"
fi
digest >before

for service in "${services[@]}"; do
  in_volume "$service" 'touch /data/depois-do-backup'
done
eval "$(readme_block restore)"

digest >after
diff before after
for service in "${services[@]}"; do
  test -f backup-before-restore-*/"$service"/depois-do-backup
  test -z "$(in_volume "$service" 'find /data ! -user 1000 -o ! -group 1000')"
done

docker compose up -d --pull never --no-build
wait_for budget_ready
echo "backup e restauração do README devolveram os dados ($file)"
