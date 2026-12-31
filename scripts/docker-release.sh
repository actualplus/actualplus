#!/usr/bin/env bash
# Completa a release de uma tag: acrescenta às notas a versão do Actual Budget
# exigida, anexa os compose com a versão da release como padrão e, só depois e
# só se a tag for a maior, marca a release como Latest.
#   scripts/docker-release.sh v<versão>
set -euo pipefail

tag="$1"
version="${tag#v}"
root="$(cd "$(dirname "$0")/.." && pwd)"
api="$(node -p "require('$root/package.json').dependencies['@actual-app/api']")"
out="$(mktemp -d)"

# A release pode ser criada um pouco depois do push da tag.
tries="${RELEASE_TRIES:-20}"
until gh release view "$tag" --json body --jq .body >"$out/notes.md"; do
  tries=$((tries - 1))
  if [ "$tries" -le 0 ]; then
    echo "release $tag não encontrada: notas e compose não foram anexados" >&2
    exit 1
  fi
  sleep 30
done

line="Exige o Actual Budget $api (a imagem completa já o inclui)."
if ! grep -qF "$line" "$out/notes.md"; then
  printf '\n%s\n' "$line" >>"$out/notes.md"
  gh release edit "$tag" --notes-file "$out/notes.md"
fi

files=()
for name in compose.yaml compose.simples.yaml compose.completo.yaml; do
  sed "s/\${ACTUALPLUS_VERSION:-latest}/\${ACTUALPLUS_VERSION:-$version}/g" \
    "$root/$name" >"$out/$name"
  files+=("$out/$name")
done
gh release upload "$tag" "${files[@]}" --clobber

decision="$(cd "$root" && scripts/docker-maior-tag.sh "$tag")"
echo "$decision"
if [ "$decision" = latest=true ]; then
  gh release edit "$tag" --latest
fi
