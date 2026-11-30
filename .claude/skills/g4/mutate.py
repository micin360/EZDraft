"""Mutation runner for G4 (EZDraft): apply one mutation at a time, run the given test suites, restore
the file from a backup and check byte for byte that it is restored.

usage: python3 -I mutate.py <repo> <backupdir> <mutations.json>
mutations.json: [{"id": "...", "file": "src/x.ts", "old": "unique text", "new": "replacement", "suites": ["store"]}]
KILLED = a suite failed (the tests caught it); SURVIVED = all passed (a gap or an equivalent mutation).
"""
import hashlib, json, os, shutil, subprocess, sys

repo, bdir, mfile = sys.argv[1:4]
os.makedirs(bdir, exist_ok=True)
muts = json.load(open(mfile, encoding='utf-8'))
sha = lambda p: hashlib.sha256(open(p, 'rb').read()).hexdigest()
ok_all = True
for m in muts:
    f = os.path.join(repo, m['file'])
    bak = os.path.join(bdir, f"{m['id']}.bak")
    shutil.copyfile(f, bak)
    h0 = sha(f)
    s = open(f, encoding='utf-8').read()
    if s.count(m['old']) != 1:
        print(m['id'], 'PATTERN NOT UNIQUE/FOUND', s.count(m['old']))
        ok_all = False
        continue
    try:
        open(f, 'w', encoding='utf-8').write(s.replace(m['old'], m['new']))
        r = subprocess.run(['node', 'tests/run.mjs', *m['suites']], cwd=repo, capture_output=True, text=True)
        out = r.stdout + r.stderr
        killed = r.returncode != 0
        fails = [l.strip() for l in out.splitlines() if 'FAIL ' in l][:3]
    finally:
        shutil.copyfile(bak, f)
    restored = sha(f) == h0
    print(f"{m['id']}: {'KILLED' if killed else 'SURVIVED'} restored={restored} {fails}")
    ok_all &= restored
print('all restored' if ok_all else 'RESTORE PROBLEM')
