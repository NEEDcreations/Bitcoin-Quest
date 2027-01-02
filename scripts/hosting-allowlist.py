#!/usr/bin/env python3
"""Build the public hosting output from an explicit allowlist (fail closed).

Usage: hosting-allowlist.py SRC OUT [--target pages|firebase|staging]

Lists (next to this script):
  hosting-allowlist.txt  every file the public site serves
  hosting-denylist.txt   every repo file that is never published

Rules:
  * Only files in hosting-allowlist.txt are copied. Nothing else is published.
  * Any file in SRC that is in neither list fails the build. A new file must be
    reviewed and added to one list on purpose.
  * admin-panel.js is shipped as the minified, comment-free copy in
    scripts/admin-panel.nomin.js (stopgap until it is served from an
    admin-only endpoint). The build fails if that copy is stale.
"""
import hashlib, os, shutil, sys

HERE = os.path.dirname(os.path.realpath(__file__))
args = [a for a in sys.argv[1:] if not a.startswith('--')]
if len(args) != 2:
    sys.exit('usage: hosting-allowlist.py SRC OUT [--target pages|firebase|staging]')
src, out = (os.path.realpath(a) for a in args)
if out == src or src.startswith(out + os.sep) or out == '/':
    sys.exit('REFUSING: OUT must not be SRC, contain SRC, or be /')

def read_list(name):
    items = []
    for line in open(os.path.join(HERE, name), encoding='utf-8'):
        line = line.strip()
        if line and not line.startswith('#'):
            items.append(line)
    return set(items)

allow = read_list('hosting-allowlist.txt')
deny = read_list('hosting-denylist.txt')
both = allow & deny
if both:
    sys.exit('REFUSING: in both allowlist and denylist: %s' % sorted(both)[:5])

SKIP_DIRS = {'.git', 'node_modules', '__pycache__', '.firebase'}
present = set()
for root, dirs, fs in os.walk(src):
    # OUT may sit inside SRC (firebase.json predeploy builds $PROJECT_DIR/_site);
    # an earlier build there is our own output, not unreviewed source files.
    dirs[:] = [d for d in dirs if d not in SKIP_DIRS and os.path.join(root, d) != out]
    for f in fs:
        if f == '.git':
            continue
        present.add(os.path.relpath(os.path.join(root, f), src))

unlisted = sorted(p for p in present if p not in allow and p not in deny)
if unlisted:
    sys.exit('REFUSING: %d file(s) not in scripts/hosting-allowlist.txt or scripts/hosting-denylist.txt: %s'
             % (len(unlisted), ', '.join(unlisted[:10])))

keep = sorted(p for p in allow if p in present)
for must in ('index.html', '404.html', 'sw.js'):
    if must in present and must not in keep:
        sys.exit('REFUSING: %s missing from hosting output' % must)

if os.path.isdir(out):
    shutil.rmtree(out)
for k in keep:
    dst = os.path.join(out, k)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.copy2(os.path.join(src, k), dst, follow_symlinks=False)

if 'admin-panel.js' in keep:
    nomin = os.path.join(HERE, 'admin-panel.nomin.js')
    want = open(os.path.join(HERE, 'admin-panel.nomin.sha256'), encoding='utf-8').read().strip()
    have = hashlib.sha256(open(os.path.join(src, 'admin-panel.js'), 'rb').read()).hexdigest()
    if have != want:
        sys.exit('REFUSING: admin-panel.js changed; regenerate scripts/admin-panel.nomin.js (terser --compress --mangle --comments false)')
    shutil.copyfile(nomin, os.path.join(out, 'admin-panel.js'))

extra = []
for root, dirs, fs in os.walk(out):
    for f in fs:
        rel = os.path.relpath(os.path.join(root, f), out)
        if rel not in allow:
            extra.append(rel)
if extra:
    sys.exit('REFUSING: unlisted files in output: %s' % extra[:5])
print('hosting allowlist: kept %d of %d files in %s' % (len(keep), len(present), out))
