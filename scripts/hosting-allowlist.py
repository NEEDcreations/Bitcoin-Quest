#!/usr/bin/env python3
"""Build a clean hosting output that holds only files the site serves.

Usage: hosting-allowlist.py SRC OUT [--target pages|firebase]

The kept set is:
  * public entry files (HTML pages, sw.js, manifest, robots, sitemap, llms.txt,
    ads.txt, favicon, CNAME, .nojekyll, _headers, .well-known/),
  * every file those reach by name (script/link/img/src/fetch/lazy loads,
    including ?v= cache-busters), followed transitively through text files,
  * whole asset folders that the app loads by constructed names
    (assets/, images/, data/, og/, icons/, auth-icons/, sfx/, raid-bosses/,
    needisbored/),
  * a few files fetched by a fixed name that the scan cannot see otherwise.
Always dropped, even when referenced: *.src and *.src.*, bundle.src.js,
tools/, githooks/, dev/, docs/, functions/, workers/, scripts/, tests/,
dotfiles other than .nojekyll and .well-known, *.md, reports, legacy workers,
draft/preview pages, shell/python scripts, rules and Firebase config.

admin-panel.js and kill-switch.js are kept on purpose: the app lazy-loads
admin-panel.js for admins and index.html loads kill-switch.js for everyone.
"""
import os, re, shutil, sys, fnmatch

args = [a for a in sys.argv[1:] if not a.startswith('--')]
if len(args) != 2:
    sys.exit('usage: hosting-allowlist.py SRC OUT [--target pages|firebase]')
src, out = (os.path.realpath(a) for a in args)
if out == src or src.startswith(out + os.sep) or out == '/':
    sys.exit('REFUSING: OUT must not be SRC, contain SRC, or be /')

ASSET_DIRS = ('assets/', 'images/', 'data/', 'og/', 'icons/', 'auth-icons/', 'sfx/', 'raid-bosses/', 'needisbored/')
NEVER_DIRS = ('functions/', 'workers/', 'scripts/', 'tests/', 'docs/', 'tools/', 'githooks/', '.githooks/', 'dev/', 'node_modules/', '.github/', '.oss-scanner/')
ENTRY = ['index.html', '404.html', 'sw.js', 'manifest.json', 'robots.txt', 'sitemap.xml', 'llms.txt',
         'ads.txt', 'favicon.ico', 'firebase-config.js', 'CNAME', '.nojekyll', '_headers', 'newsletter-data.json',
         'firebase-messaging-sw.js', 'security-pgp-key.asc']
# Public pages that are entry points even if nothing links to them.
PUBLIC_HTML_SKIP = {'weekly_signal_draft.html', 'assets/icons/preview.html'}
KEEP_EXTRA = {'newsletter-data.json'}
DENY_FILES = {'bundle.src.js', 'sw-old.js', 'sw-v2.js', 'dead_images_report.json', 'dead_links_report.json',
              'weekly_signal_draft.html', 'assets/icons/preview.html', 'firebase.json', 'firestore.indexes.json',
              'staging-build.txt'}
DENY_GLOBS = ('*.src', '*.src.*', '*.md', '*.sh', '*.py', '*.mjs', '*.rules', '*.bak*', '*.map', 'firebase.*.json', '.env*', '*.log')

def denied(p):
    if p in DENY_FILES or p in PUBLIC_HTML_SKIP:
        return True
    if p.startswith(NEVER_DIRS):
        return True
    parts = p.split('/')
    if any(x.startswith('.') for x in parts[:-1]) and not p.startswith('.well-known/'):
        return True
    if parts[-1].startswith('.') and p != '.nojekyll':
        return True
    return any(fnmatch.fnmatch(parts[-1], g) for g in DENY_GLOBS)

allfiles = []
for root, dirs, fs in os.walk(src):
    dirs[:] = [d for d in dirs if d not in ('.git', 'node_modules')]
    for f in fs:
        allfiles.append(os.path.relpath(os.path.join(root, f), src))
fset = set(allfiles)

roots = set(e for e in ENTRY if e in fset)
for f in allfiles:
    if f.endswith('.html') and not denied(f):
        roots.add(f)
    if f.startswith('.well-known/'):
        roots.add(f)
    if f.startswith(ASSET_DIRS) and not denied(f):
        roots.add(f)

pat = re.compile(r'''[A-Za-z0-9_./@%+\-]+\.(?:js|mjs|css|json|png|jpe?g|webp|svg|gif|ico|mp3|ogg|wav|m4a|mp4|webm|html|txt|xml|woff2?|ttf|pdf|webmanifest|avif|asc)''')
TEXT = ('.html', '.js', '.json', '.css', '.txt', '.xml', '.svg', '.webmanifest')
keep = set()
stack = list(roots)
while stack:
    f = stack.pop()
    if f in keep:
        continue
    keep.add(f)
    if not f.endswith(TEXT):
        continue
    try:
        s = open(os.path.join(src, f), encoding='utf-8', errors='ignore').read()
    except OSError:
        continue
    base = os.path.dirname(f)
    for m in pat.findall(s):
        m2 = m.lstrip('/')
        if m2.startswith('./'):
            m2 = m2[2:]
        for c in (m2, os.path.normpath(os.path.join(base, m2))):
            if c in fset and c not in keep:
                stack.append(c)
keep |= set(k for k in KEEP_EXTRA if k in fset)
keep = set(k for k in keep if not denied(k))

if os.path.isdir(out):
    shutil.rmtree(out)
for k in sorted(keep):
    dst = os.path.join(out, k)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.copy2(os.path.join(src, k), dst, follow_symlinks=False)

for must in ('index.html', '404.html', 'sw.js'):
    if must in fset and must not in keep:
        sys.exit('REFUSING: %s missing from hosting output' % must)
leaks = [k for k in keep if denied(k)]
if leaks:
    sys.exit('REFUSING: denied files in output: %s' % leaks[:5])
print('hosting allowlist: kept %d of %d files in %s' % (len(keep), len(allfiles), out))
