#!/usr/bin/env bash
# One-shot CDS project check, separate from the production release target.
# Both container calls run the committed, digest-pinned read-only query.
set -euo pipefail
exec </dev/null
cd "$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd)"
checker=apps/web/scripts/check-studio-release.cjs
checksum=6c56f8f0dd9bf83c6291f98d49971730cd1b7268682ff76cb791aba9509ee5e3
project=brandai-prod
registry=ghcr.io/nickzhang2999-dev/brandai-platform/novart-product

stop() { printf 'STOP %s\n' "$1" >&2; exit 1; }
[[ $# == 1 ]] || stop 'expected one action'
[[ $(sha256sum "$checker" | cut -d' ' -f1) == "$checksum" ]] || stop 'check source mismatch'
git cat-file -e HEAD:deploy/novart/production/check-running.sh || stop 'missing committed check'
git diff --quiet HEAD -- "$checker" deploy/novart/production/check-running.sh || stop 'checkout changed'
case $1 in
  check) printf 'Read-only check source verified.\n'; exit 0 ;;
  deploy) ;; # CDS calls its second step deploy, even for inspection-only targets.
  *) stop 'unsupported action' ;;
esac
sha=${CDS_COMMIT_SHA:-}
[[ $sha =~ ^[0-9a-f]{40}$ && $sha == "$(git rev-parse HEAD)" ]] || stop 'incorrect source commit'
[[ ${CDS_BRANCH_NAME:-} == main && ${CDS_RELEASE_ID:-} =~ ^rel_[a-z0-9]+$ ]] || stop 'invalid CDS identity'
[[ ${CDS_TARGET_ID:-} == "brandai-role-check-${sha:0:12}" ]] || stop 'expected dedicated inspection target'

container() {
  local id
  id=$(docker ps -q --no-trunc --filter status=running \
    --filter "label=com.docker.compose.project=$project" \
    --filter "label=com.docker.compose.service=$1") || return 1
  [[ $id =~ ^[0-9a-f]{64}$ ]] || return 1
  printf '%s' "$id"
}
verify_volume() {
  local id mounts
  id=$(container "$1") || stop "missing or ambiguous $1"
  mounts=$(docker inspect --format '{{range .Mounts}}{{printf "%s %s\n" .Name .Destination}}{{end}}' "$id")
  grep -Fqx "${project}_$2 $3" <<<"$mounts" || stop "unexpected $1 volume"
  printf 'verified %s %s_%s\n' "$1" "$project" "$2"
}
verify_image() {
  local tag image_id refs repo="$registry-$3"
  tag=$(docker inspect --format '{{.Config.Image}}' "$1")
  [[ $tag == "$repo:sha-$running" ]] || stop "unexpected $2 build"
  image_id=$(docker inspect --format '{{.Image}}' "$1")
  [[ $image_id =~ ^sha256:[0-9a-f]{64}$ ]] || stop "invalid $2 image"
  refs=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$image_id" \
    | grep -F "$repo@" | sort -u) || stop "missing $2 digest"
  [[ $refs == "$repo@"* && ${refs#*@} =~ ^sha256:[0-9a-f]{64}$ ]] || stop "ambiguous $2 digest"
  printf 'image=%s digest=%s\n' "$2" "${refs#*@}"
}

web=$(container web) || stop 'missing or ambiguous web'
worker=$(container worker) || stop 'missing or ambiguous worker'
ai=$(container ai) || stop 'missing or ambiguous ai'
[[ $web != "$worker" && $web != "$ai" && $worker != "$ai" ]] || stop 'duplicate service identity'
running=$(docker inspect --format '{{.Config.Image}}' "$web")
running=${running##*:sha-}
[[ $running =~ ^[0-9a-f]{40}$ ]] || stop 'unversioned production image'
printf 'project=%s commit=%s time=%s\n' "$project" "$running" "$(date -u +%FT%TZ)"
verify_image "$web" web web
verify_image "$worker" worker web
verify_image "$ai" ai ai
verify_volume postgres pgdata /var/lib/postgresql/data
verify_volume redis redisdata /data

failed=0
shape='^\{"event":"studio-release-check","session_timezone":"[a-zA-Z0-9._/+: -]+","utc_offset_now":(true|false),"lease_column":"[a-z ]+","new_lease_valid":(true|false),"expired_lease_rejected":(true|false),"prior_image26_success":(true|false)\}$'
for role in web worker; do
  id=$web
  if [[ $role == worker ]]; then id=$worker; fi
  printf 'role=%s\n' "$role"
  code=0
  output=$(docker exec -i "$id" pnpm -F web exec node - < "$checker" 2>/dev/null) || code=$?
  row=$(grep -E "$shape" <<<"$output" || true)
  if [[ -n $row && $row != *$'\n'* ]]; then
    printf '%s\n' "$row"
    [[ $row == *'"lease_column":"timestamp without time zone","new_lease_valid":true,"expired_lease_rejected":true,"prior_image26_success":true}' ]] || failed=1
  else
    printf 'Missing or ambiguous check output.\n'
    failed=1
  fi
  printf 'exit=%d\n' "$code"
  [[ $code == 0 ]] || failed=1
done
[[ $web == "$(container web)" && $worker == "$(container worker)" && $ai == "$(container ai)" ]] || stop 'current services changed'
[[ $failed == 0 ]] || stop 'read-only checks failed'
printf 'PASS two current-role checks. No release started.\n'
