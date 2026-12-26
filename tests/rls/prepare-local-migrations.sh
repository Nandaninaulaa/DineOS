#!/usr/bin/env bash
set -euo pipefail
# Only operate on a disposable copy outside the repository.
workspace="$(realpath "${1:?temporary workspace required}")"
case "$workspace" in /tmp/*|/home/runner/work/_temp/*) ;; *) echo "Expected disposable workspace" >&2; exit 1;; esac
dir="$workspace/supabase/migrations"
test -d "$dir"
# Preserve lexical order of the two 00015 migrations by assigning both
# distinct temporary versions, before 00016. Renumber every migration
# sequentially in lexical order so dependencies remain unchanged.
mapfile -t migrations < <(find "$dir" -maxdepth 1 -type f -name '*.sql' | LC_ALL=C sort)
test "${#migrations[@]}" -gt 0
stage="$(mktemp -d "$workspace/migrations.XXXXXX")"
i=0
for file in "${migrations[@]}"; do
  name="$(basename "$file")"
  [[ "$name" =~ ^[0-9]+_.+\.sql$ ]] || { echo "Unexpected migration: $name" >&2; exit 1; }
  i=$((i+1))
  printf -v version '%014d' "$i"
  cp "$file" "$stage/${version}_${name#*_}"
  echo "$name -> ${version}_${name#*_}"
done
mv "$dir" "$workspace/original-migrations"
mv "$stage" "$dir"
