#!/bin/bash
# Runs every browser check against the TEST instance (app :3200, API :3201 — never the real one on 3000/3001) and prints a summary.
#   ./run-all.sh            all scenarios, headless (touch layout of the boards dialog: card actions always visible)
#   ./run-all.sh --mouse    the same in a real Chrome window on a throw-away X display (mouse layout: card actions on hover)
#   ./run-all.sh s17 s9     only these
# Output of each script: /tmp/e2e-out/<name>.txt ; screenshots: /tmp/e2e-shots (override with SHOTS=dir)
# s29 (share links on a server with a password, built app) starts a server of its own on port 3301, s39 (live, same) on 3302;
# their browser half needs a build in /tmp/selfhost-build-verify (see the top of s29.mjs) and is skipped without one.
# s38 leaves a tab in the background for 7 minutes (MINUTES=n to change).
cd "$(dirname "$0")" || exit 1
RUN=(node)
if [ "$1" = "--mouse" ]; then shift; export E2E_HEADED=1; RUN=(xvfb-run -a -s "-screen 0 1600x1200x24" node); fi
LIST=("$@"); [ ${#LIST[@]} -eq 0 ] && LIST=(s1 s2 s2c s4 s5 s6 s7 s8 s9 s11 s12 s13 s14 s15 s17 s18 s19 s20 s21 s22 s24 s25 s26 s27 s28 s30 s31 s32 s33 s35 s36 s37 s38 s16 s10 s34 s23 s29 s39)
curl -sf "${API:-http://localhost:3201/api}/boards" > /dev/null || { echo "the test API is not answering on ${API:-http://localhost:3201/api} — see README.txt"; exit 1; }
mkdir -p /tmp/e2e-out; pass=0; fail=0; broken=()
for s in "${LIST[@]}"; do
  t=420; [ "$s" = s38 ] && t=$(( ${MINUTES:-7} * 60 + 240 ))
  timeout $t "${RUN[@]}" "$s.mjs" > "/tmp/e2e-out/$s.txt" 2>&1; code=$?
  p=$(grep -c '^PASS' "/tmp/e2e-out/$s.txt"); f=$(grep -c '^FAIL' "/tmp/e2e-out/$s.txt")
  pass=$((pass + p)); fail=$((fail + f))
  note=""; [ $code -ne 0 ] && { note="  (script stopped early, exit $code)"; broken+=("$s"); }
  printf '%-5s %3d pass %3d fail%s\n' "$s" "$p" "$f" "$note"
  grep '^FAIL' "/tmp/e2e-out/$s.txt" | sed 's/^/      /' | cut -c1-300
done
echo "total: $pass pass, $fail fail${broken:+, stopped early: ${broken[*]}}"
[ $fail -eq 0 ] && [ ${#broken[@]} -eq 0 ]
