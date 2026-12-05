#!/usr/bin/env python3
"""Test-only keyring fixture for scripts/oscrypt-duplicate-repair-repro.mjs.

Seeds and inspects Chromium os_crypt items in a SCRATCH Secret Service
(scripts/linux-scratch-keyring.sh), through python3-dbus: an implementation
independent of the app's own D-Bus client (electron/secret-service-client.ts),
so the repair is checked against a keyring it did not set up itself.

  seed  --store-key PATH --n N --wrap-with K [--app A]
        Delete every os_crypt item (active, quarantined, Chromium's dummy),
        create N items with random passwords in order 1..N, and write
        store.key = Chromium v11 wrap of a random 64-hex master key under item
        K's password (K = 0: under a password that is in NO item).
  state --store-key PATH [--app A]
        The order Service.SearchItems({application}) returns (what Chromium's
        sync client takes the first of), and per os_crypt item: its attributes,
        label, and whether store.key unwraps under its password.
  quarantine ITEM [--app A]  /  restore ITEM
        What electron/oscrypt-duplicate-repair.ts does to an item, by hand.

Secrets are never printed. Refuses to run outside the scratch keyring bus.
v11 = PBKDF2-HMAC-SHA1(password, "saltysalt", 1, 16 bytes), AES-128-CBC,
IV = 16 spaces, prefix "v11" (done with the openssl CLI, not python crypto).
"""
import argparse, base64, datetime, hashlib, json, os, subprocess, sys

if not os.environ.get('SCRATCH_KEYRING_HOME'):
    sys.exit('refusing: run under scripts/linux-scratch-keyring.sh (this deletes keyring items)')

import dbus  # noqa: E402

SCHEMA = 'chrome_libsecret_os_crypt_password_v2'
DUMMY = '_chrome_dummy_schema_for_unlocking'
FROM = 'cipherline:quarantined-from-application'
AT = 'cipherline:quarantined-at'

bus = dbus.SessionBus()
svc = dbus.Interface(bus.get_object('org.freedesktop.secrets', '/org/freedesktop/secrets'), 'org.freedesktop.Secret.Service')


def obj(path, iface):
    return dbus.Interface(bus.get_object('org.freedesktop.secrets', path), iface)


def session():
    return svc.OpenSession('plain', dbus.String('', variant_level=1))[1]


def search(attrs):
    u, l = svc.SearchItems(attrs)
    return [str(p) for p in u], [str(p) for p in l]


def attrs_of(path):
    return {str(k): str(v) for k, v in obj(path, 'org.freedesktop.DBus.Properties').Get('org.freedesktop.Secret.Item', 'Attributes').items()}


def set_attrs(path, attrs):
    obj(path, 'org.freedesktop.DBus.Properties').Set('org.freedesktop.Secret.Item', 'Attributes',
                                                    dbus.Dictionary(attrs, signature='ss', variant_level=1))


def v11_wrap(password, plaintext):
    key = hashlib.pbkdf2_hmac('sha1', password, b'saltysalt', 1, 16)
    ct = subprocess.run(['openssl', 'enc', '-aes-128-cbc', '-K', key.hex(), '-iv', '20' * 16],
                        input=plaintext, capture_output=True, check=True).stdout
    return b'v11' + ct


def v11_unwraps(password, blob):
    if not blob.startswith(b'v11'):
        return False
    key = hashlib.pbkdf2_hmac('sha1', password, b'saltysalt', 1, 16)
    r = subprocess.run(['openssl', 'enc', '-d', '-aes-128-cbc', '-K', key.hex(), '-iv', '20' * 16],
                       input=blob[3:], capture_output=True)
    pt = r.stdout
    return r.returncode == 0 and len(pt) == 64 and all(c in b'0123456789abcdef' for c in pt)


def all_os_crypt_items():
    u, l = search({'xdg:schema': SCHEMA})
    return u + l


def cmd_seed(a):
    for schema in (SCHEMA, DUMMY):
        u, l = search({'xdg:schema': schema})
        for p in u + l:
            obj(p, 'org.freedesktop.Secret.Item').Delete()
    s = session()
    coll = obj(svc.ReadAlias('default'), 'org.freedesktop.Secret.Collection')
    made, passwords = [], []
    for i in range(1, a.n + 1):
        pw = base64.b64encode(os.urandom(16))
        props = {
            'org.freedesktop.Secret.Item.Label': dbus.String(f'{a.app} Safe Storage', variant_level=1),
            'org.freedesktop.Secret.Item.Attributes': dbus.Dictionary(
                {'application': a.app, 'xdg:schema': SCHEMA}, signature='ss', variant_level=1),
        }
        item, _prompt = coll.CreateItem(props, dbus.Struct((s, dbus.ByteArray(b''), dbus.ByteArray(pw), 'text/plain')), False)
        made.append({'n': i, 'path': str(item)})
        passwords.append(pw)
    master = os.urandom(32).hex().encode()
    pw = passwords[a.wrap_with - 1] if a.wrap_with > 0 else base64.b64encode(os.urandom(16))
    os.makedirs(os.path.dirname(a.store_key), exist_ok=True)
    with open(a.store_key, 'wb') as f:
        f.write(v11_wrap(pw, master))
    os.chmod(a.store_key, 0o600)
    print(json.dumps({'items': made, 'wrappedWith': made[a.wrap_with - 1]['path'] if a.wrap_with > 0 else None}))


def cmd_state(a):
    blob = open(a.store_key, 'rb').read() if a.store_key and os.path.exists(a.store_key) else b''
    paths = all_os_crypt_items()
    secrets = svc.GetSecrets(paths, session()) if paths else {}
    items = []
    for p in paths:
        props = obj(p, 'org.freedesktop.DBus.Properties')
        sec = bytes(secrets[p][2]) if p in secrets else None
        items.append({
            'path': p,
            'label': str(props.Get('org.freedesktop.Secret.Item', 'Label')),
            'attributes': attrs_of(p),
            'unwrapsStoreKey': bool(sec is not None and v11_unwraps(sec, blob)),
        })
    u, l = search({'application': a.app})
    print(json.dumps({'searchOrder': u + l, 'items': sorted(items, key=lambda i: i['path'])}))


def cmd_quarantine(a):
    at = attrs_of(a.item)
    at.update({'application': f'{a.app} (quarantined duplicate key)', FROM: a.app,
               AT: datetime.datetime.now(datetime.timezone.utc).isoformat()})
    set_attrs(a.item, at)
    print(json.dumps({'quarantined': a.item}))


def cmd_restore(a):
    at = attrs_of(a.item)
    at['application'] = at.pop(FROM)
    at.pop(AT, None)
    set_attrs(a.item, at)
    print(json.dumps({'restored': a.item}))


p = argparse.ArgumentParser()
sub = p.add_subparsers(dest='cmd', required=True)
s1 = sub.add_parser('seed'); s1.add_argument('--store-key', required=True); s1.add_argument('--n', type=int, default=2)
s1.add_argument('--wrap-with', type=int, required=True); s1.add_argument('--app', default='Cipherline')
s2 = sub.add_parser('state'); s2.add_argument('--store-key'); s2.add_argument('--app', default='Cipherline')
s3 = sub.add_parser('quarantine'); s3.add_argument('item'); s3.add_argument('--app', default='Cipherline')
s4 = sub.add_parser('restore'); s4.add_argument('item')
args = p.parse_args()
{'seed': cmd_seed, 'state': cmd_state, 'quarantine': cmd_quarantine, 'restore': cmd_restore}[args.cmd](args)
