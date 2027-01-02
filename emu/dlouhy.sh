#!/bin/bash
# The same as ../run.sh, for scenarios longer than 15 minutes (the job may take 45); neither run.sh nor okno.yml is changed.
#   bash emu/dlouhy.sh <name> <folder of the scenario>      bash emu/dlouhy.sh --dal <name>
O=$(cd "$(dirname "$0")/.." && pwd -W); T=$(mktemp -d); M=$(cygpath -m "$T")
sed 's/timeout-minutes: 15/timeout-minutes: 45/' "$O/okno.yml" > "$T/okno.yml"
sed "s#\"\$O/okno.yml\"#\"$M/okno.yml\"#" "$O/run.sh" > "$T/run.sh"
if ! grep -q 'timeout-minutes: 45' "$T/okno.yml" || ! grep -q "$M/okno.yml" "$T/run.sh"; then echo 'run.sh nebo okno.yml vypadá jinak, než čekám'; exit 2; fi
CEKAT=${CEKAT:-2800} bash "$T/run.sh" "$@"; r=$?; rm -rf "$T"; exit $r
