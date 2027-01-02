#!/usr/bin/env bash
# Local cloud on this machine: Auth (9099) and Firestore (8080) emulators on 127.0.0.1, a demo project, two or
# three made-up accounts with a verified e-mail. Nothing leaves the machine, no real account is used.
set -euo pipefail
OUT="${OUT:-$RUNNER_TEMP/out}"; mkdir -p "$OUT"
export JAVA_HOME="${JAVA_HOME_21_X64:-$JAVA_HOME}"; export PATH="$(cygpath -u "$JAVA_HOME")/bin:$PATH"
t0=$(date +%s); say() { echo "$(( $(date +%s) - t0 )) s  $*"; }
java -version 2>&1 | head -1
TMPU=$(cygpath -u "$RUNNER_TEMP"); FB="$TMPU/fb"; mkdir -p "$FB" "$TMPU/emu"
[ -x "$FB/node_modules/.bin/firebase" ] || npm install --prefix "$FB" --no-audit --no-fund --loglevel=error --ignore-scripts firebase-tools@15.38.1
say "firebase-tools $("$FB/node_modules/.bin/firebase" --version)"
cp "$EMU/firestore.rules" "$TMPU/emu/"
cat > "$TMPU/emu/firebase.json" <<'J'
{ "firestore": { "rules": "firestore.rules" },
  "emulators": { "auth": { "host": "127.0.0.1", "port": 9099 }, "firestore": { "host": "127.0.0.1", "port": 8080 },
    "ui": { "enabled": false }, "singleProjectMode": true } }
J
cd "$TMPU/emu"
nohup "$FB/node_modules/.bin/firebase" emulators:start --only auth,firestore --project demo-aidraft > "$OUT/emulatory.log" 2>&1 < /dev/null &
for i in $(seq 1 150); do
  if curl -s -o /dev/null -m 2 http://127.0.0.1:9099/ && curl -s -o /dev/null -m 2 http://127.0.0.1:8080/; then break; fi
  sleep 1; [ "$i" = 150 ] && { echo 'emulators did not start'; tail -40 "$OUT/emulatory.log"; exit 1; }
done
say 'emulators answer'
node "$EMU/ucty.mjs" "$(cygpath -m "$TMPU/ucty.json")"
echo "OKNO_ACC=$(cygpath -m "$TMPU/ucty.json")" >> "$GITHUB_ENV"
say 'accounts ready'
