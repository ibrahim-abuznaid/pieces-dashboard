#!/usr/bin/env bash
# Refetches all data sources into output-schema/data/.
# Needs: curl, jq, gh (authed). Takes ~2-3 min (756 metadata fetches).
set -euo pipefail
cd "$(dirname "$0")/../output-schema"

echo "1/3 cloud catalog…"
# --retry, because this single unprotected call cost a week. On 2026-08-29 it
# blipped at 09:00:06, `set -e` took the whole job down, nothing retried, and
# W35 does not exist -- every collector here reads NOW-state, so a week missed
# is a week gone. --retry-all-errors covers the transient 5xx as well as the
# connection failures that --retry alone handles.
curl -sf --retry 3 --retry-delay 2 --retry-all-errors --max-time 120 \
  "https://cloud.activepieces.com/api/v1/pieces" > data/cloud-catalog.json
echo "  $(jq length data/cloud-catalog.json) pieces"

echo "2/3 per-piece cloud metadata (outputSchema coverage)…"
# Piece name is passed as a positional param ($1) — NOT xargs -I{}, which would
# also substitute the name into every {} inside the jq program below.
jq -r '.[].name' data/cloud-catalog.json | xargs -P10 -n1 sh -c '
  n="$1"
  # Retried on EMPTINESS was not enough. On 2026-09-19 the API returned a body
  # truncated mid-string at exactly 4096 bytes: non-empty, so the old guard
  # passed it straight to jq, which died with "Unfinished string at EOF" and
  # took the whole fetch down with exit 123. A partial read is the normal shape
  # of a dropped connection, so the check has to be "does this parse", not "is
  # this there".
  #
  # --retry covers the transport; the parse check covers a body that arrived
  # looking fine and was not. Three curl attempts inside each of two rounds.
  fetch_one() {
    curl -sf --retry 3 --retry-delay 1 --retry-all-errors --max-time 30 \
      "https://cloud.activepieces.com/api/v1/pieces/$1?audience=all" 2>/dev/null || echo ""
  }
  valid() { [ -n "$1" ] && printf "%s" "$1" | jq -e . >/dev/null 2>&1; }

  m=$(fetch_one "$n")
  valid "$m" || m=$(fetch_one "$n")
  if ! valid "$m"; then printf "{\"name\":\"%s\",\"error\":true}\n" "$n"; else
    # printf, not echo: dash echo mangles the \n escapes inside JSON strings
    # `custom_api_call` is EXCLUDED from the two ui* counts and from nothing else.
    # It is one shared action injected into ~500 pieces from pieces-common, and
    # #15248 gave its form four `advanced` props — so counting it would report 10
    # pieces as having adopted the new property UI when what they share is one
    # generic form nobody on this team authored. The outputSchema counts above
    # deliberately keep it: a schema on the shared action is still a schema that
    # piece publishes.
    # audience=all: by default the API hides agent-only actions, and seven pieces whose
    # schemas sit only on those read as "merged but not live" from W45 to W52. The agent-only
    # ones are counted apart (aiActionsWithSchema); every other field leaves them out, as before.
    # custom_action is the name coupa gives the shared custom API call, left out of the UI counts too.
    # oauth2 / connIdHook feed connection-identifier/build.mjs. `auth` is one
    # object or an array of them (multi-auth pieces), so both are flattened.
    # connIdHook is the flag the framework itself sets for a getConnectionIdentifier hook
    # on ANY of the auths -- the hook works on API-key auths too.
    printf "%s" "$m" | jq -c "((.actions // {}) | map_values(select(.audience == \"ai\"))) as \$ai
      | .actions = ((.actions // {}) | map_values(select(.audience != \"ai\")))
      | {name:.name, version:.version,
      oauth2: ([.auth]|flatten|map(select(. != null))|any(.type == \"OAUTH2\")),
      connIdHook: ([.auth]|flatten|map(select(. != null))|any(.hasConnectionIdentifier == true)),
      totalActions: ((.actions // {})|length), totalTriggers: ((.triggers // {})|length),
      actionsWithSchema: ([(.actions // {})|to_entries[]|select(.value.outputSchema != null)]|length),
      aiActionsWithSchema: ([\$ai|to_entries[]|select(.value.outputSchema != null)]|length),
      maxFields: ([((.actions // {})|to_entries[]), ((.triggers // {})|to_entries[])]
        |map(select(.key != \"custom_api_call\" and .key != \"custom_action\"))
        |map((.value.props // {})|map(select(.type != \"MARKDOWN\"))|length)|max // 0),
      triggersWithSchema: ([(.triggers // {})|to_entries[]|select(.value.outputSchema != null)]|length),
      uiGrouped: ([((.actions // {})|to_entries[]), ((.triggers // {})|to_entries[])]
        |map(select(.key != \"custom_api_call\" and .key != \"custom_action\"))|map(select(.value.propertyGroups != null))|length),
      uiAdvanced: ([((.actions // {})|to_entries[]), ((.triggers // {})|to_entries[])]
        |map(select(.key != \"custom_api_call\" and .key != \"custom_action\"))
        |map((.value.props // {})|to_entries|map(select(.value.advanced == true))|length)|add // 0)}"
  fi' _ > data/.coverage.jsonl
jq -s '.' data/.coverage.jsonl > data/cloud-coverage.json && rm data/.coverage.jsonl
echo "  $(jq length data/cloud-coverage.json) fetched, $(jq '[.[]|select(.error)]|length' data/cloud-coverage.json) errors"
ERRS=$(jq '[.[]|select(.error)]|length' data/cloud-coverage.json)
if [ "$ERRS" -gt 0 ]; then
  echo "✗ $ERRS piece metadata fetches failed — aborting (fail-loud: partial coverage would silently demote live pieces)" >&2
  exit 1
fi

echo "3/3 upstream repo tree (pieces + output-schemas.ts files)…"
# Same exposure as the catalog above: one call, no retry, and the whole job
# rides on it. gh retries 5xx itself but not a dropped connection.
for attempt in 1 2 3; do
  gh api "repos/activepieces/activepieces/git/trees/main?recursive=1" --paginate \
    | jq -r '.tree[].path' > data/.tree.txt && break
  echo "  tree fetch attempt $attempt failed — retrying" >&2; sleep 2
done
[ -s data/.tree.txt ] || { echo "✗ repo tree fetch failed after 3 attempts" >&2; exit 1; }
grep -E '^packages/pieces/community/[^/]+$' data/.tree.txt \
  | sed 's|packages/pieces/community/||' | jq -R -s 'split("\n")|map(select(length>0))' > data/repo-pieces.json
echo "  $(jq length data/repo-pieces.json) repo pieces"
SCHEMA_PIECES=$(grep -E '^packages/pieces/community/[^/]+/src/lib/output-schemas\.ts$' data/.tree.txt \
  | sed -E 's|packages/pieces/community/([^/]+)/.*|\1|' | sort)
rm data/.tree.txt
# Tree-detected schema files → merged-not-live detection works automatically even
# before someone enriches data/repo-schemas.json with repoVersion/wiredRepo detail.
printf '%s\n' $SCHEMA_PIECES | jq -R -s 'split("\n")|map(select(length>0))' > data/repo-schema-files.json
echo "  pieces with output-schemas.ts in repo:"; echo "$SCHEMA_PIECES" | sed 's/^/    /'
for p in $SCHEMA_PIECES; do
  if ! jq -e --arg p "$p" '.pieces[$p]' data/repo-schemas.json > /dev/null; then
    echo "  ⚠ NEW schema piece not in data/repo-schemas.json: $p — add it (repoVersion + wiredRepo) so merged-not-live detection stays correct"
  fi
done
