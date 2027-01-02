#!/usr/bin/env bash
# bash "$EMU/pust.sh" <name> <command …>: runs a scenario; keeps what it prints (<name>.log) and what the local database refused.
n=$1; shift
"$@" 2>&1 | tee -a "$OUT/$n.log"; r=${PIPESTATUS[0]}
grep -a -E 'PERMISSION_DENIED|evaluation error|false for' "$(cygpath -u "$RUNNER_TEMP")/emu/firestore-debug.log" 2>/dev/null | tail -60 | cut -c1-400 > "$OUT/$n-odmitnuto.log"
exit "$r"
