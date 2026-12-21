#!/usr/bin/env python3
"""Quick check of the host catalogs (the cargo test host_i18n is the real gate)."""
import json, re, sys, pathlib
d = pathlib.Path(__file__).parent
msgs = json.load(open(d / 'messages.json', encoding='utf-8'))
ph = lambda s: sorted(re.findall(r'\{(\w+)\}', s))
bad = 0
for code in ['es','pt-BR','fr','de','it','nl','pl','tr','id','vi','ru','uk','hi','ja','ko','zh-CN','zh-TW']:
    p = d / f'{code}.json'
    if not p.exists(): print(code, 'MISSING FILE'); bad += 1; continue
    cat = json.load(open(p, encoding='utf-8'))
    for m in msgs:
        t = cat.get(m)
        if not isinstance(t, str) or not t.strip(): print(code, 'missing', repr(m)[:60]); bad += 1; continue
        if ph(t) != ph(m): print(code, 'placeholders', repr(m)[:60]); bad += 1
        if 'Cipherline' in m and 'Cipherline' not in t: print(code, 'lost Cipherline', repr(m)[:60]); bad += 1
    for k in cat:
        if k not in msgs: print(code, 'stale key', repr(k)[:60]); bad += 1
print('OK' if not bad else f'{bad} problems'); sys.exit(1 if bad else 0)
