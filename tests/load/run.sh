#!/usr/bin/env bash
# Run one participant load scenario with Artillery.
#
#   tests/load/run.sh <scenario> <target-base-url> <room-id>
#     scenario: staggered | burst | resubmit | retry
#
# Optional env (see processor.cjs for the full list):
#   USERS=20 STAGGER_MS=300 LEAD_MS=15000 RESULTS_FILE=... IDS_FILE=... NAME_PREFIX=負荷
#   RESUBMIT_USERS=2,5,11 RETRY_USERS=3,8 REVEAL_TIMEOUT_MS=600000
#   ARTILLERY="pnpm dlx artillery@2.0.34"   (default; artillery is not a project dependency)
set -euo pipefail

if [ $# -ne 3 ]; then
  echo "usage: $0 <staggered|burst|resubmit|retry> <target-base-url> <room-id>" >&2
  exit 2
fi
here="$(cd "$(dirname "$0")" && pwd)"

export SCENARIO="$1"
export TARGET="${2%/}"
export ROOM_ID="$3"
export USERS="${USERS:-20}"
export RUN_ID="${RUN_ID:-${SCENARIO}-$(date +%Y%m%d-%H%M%S)}"
export RESULTS_FILE="${RESULTS_FILE:-${TMPDIR:-/tmp}/hayaoshi-load/results.jsonl}"
export IDS_FILE="${IDS_FILE:-$(dirname "$RESULTS_FILE")/ids-${ROOM_ID}.json}"
# All VUs share one start time: joins happen during LEAD_MS, the first submit is sent at START_AT
LEAD_MS="${LEAD_MS:-15000}"
export START_AT="$(node -e "console.log(Date.now() + ${LEAD_MS})")"
ARTILLERY="${ARTILLERY:-pnpm dlx artillery@2.0.34}"
# One Artillery worker: processor.cjs numbers VUs (負荷01…) with a module-level counter
export WORKERS=1

echo "run=${RUN_ID} scenario=${SCENARIO} target=${TARGET} room=${ROOM_ID} users=${USERS}"
echo "first submit at $(node -e "console.log(new Date(${START_AT}).toISOString())"); results -> ${RESULTS_FILE}"

overrides="$(node -e '
  const u = Number(process.env.USERS);
  console.log(JSON.stringify({ config: { target: process.env.TARGET, phases: [{ name: "join", duration: Math.max(1, Math.ceil(u / 10)), arrivalCount: u }] } }));
')"

# shellcheck disable=SC2086
$ARTILLERY run --overrides "$overrides" "$here/participants.yml"

node "$here/summarize.mjs" "$RESULTS_FILE" "$RUN_ID"
