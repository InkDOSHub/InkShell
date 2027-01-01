#!/usr/bin/env python3
"""Downloads one Alpine v3.24 aarch64 package for a build script.

usage: python3 tools/alpine-get.py OUT.apk NAME VERSION SHA256

The pinned VERSION is used while the mirror has it, and its SHA256 must match. Alpine deletes a version when it publishes
the next one (HTTP 404); only then the same NAME is taken at the version of today's APKINDEX. That index must carry a
valid signature of the key next to this file, the package's control part must match the index checksum (C:), and its data
part must match the control part's datahash. Needs curl and openssl.
"""
import base64, hashlib, io, os, subprocess, sys, tarfile, tempfile, zlib

URL = 'https://dl-cdn.alpinelinux.org/alpine/v3.24/main/aarch64'
KEY = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'alpine-aarch64.rsa.pub')


def fetch(url):
    """The body, or None on 404; any other failure ends the build."""
    with tempfile.NamedTemporaryFile() as f:
        r = subprocess.run(['curl', '-sSL', '--retry', '3', '-o', f.name, '-w', '%{http_code}', url], stdout=subprocess.PIPE, text=True)
        if r.returncode == 0 and r.stdout == '404':
            return None
        if r.returncode != 0 or r.stdout != '200':
            sys.exit(f'alpine-get: {url}: HTTP {r.stdout}, curl exit {r.returncode}')
        return open(f.name, 'rb').read()


def segments(blob):
    """An .apk and APKINDEX.tar.gz are gzip streams one after the other: [(compressed, content)]."""
    out = []
    while blob:
        d = zlib.decompressobj(31)
        content = d.decompress(blob)
        if not d.eof:
            sys.exit('alpine-get: truncated gzip stream')
        out.append((blob[:len(blob) - len(d.unused_data)], content))
        blob = d.unused_data
    return out


def member(tar, prefix):
    """The first member of a (possibly unterminated) tar whose name starts with prefix: (name, bytes)."""
    with tarfile.open(fileobj=io.BytesIO(tar), mode='r:') as t:
        for m in t:
            if m.name.startswith(prefix):
                return m.name, t.extractfile(m).read()
    sys.exit(f'alpine-get: no {prefix} in the archive')


def current(name):
    """(version, checksum) of NAME in the signed APKINDEX."""
    blob = fetch(URL + '/APKINDEX.tar.gz') or sys.exit('alpine-get: APKINDEX not found')
    segs = segments(blob)
    signame, sig = member(segs[0][1], '.SIGN.RSA')
    digest = '-sha256' if signame.startswith('.SIGN.RSA256.') else '-sha1'
    signed = blob[len(segs[0][0]):]
    with tempfile.NamedTemporaryFile() as s:
        s.write(sig)
        s.flush()
        if subprocess.run(['openssl', 'dgst', digest, '-verify', KEY, '-signature', s.name], input=signed, stdout=subprocess.DEVNULL).returncode:
            sys.exit(f'alpine-get: APKINDEX signature ({signame}) does not match {KEY}')
    index = member(b''.join(c for _, c in segs[1:]), 'APKINDEX')[1].decode()
    for block in index.split('\n\n'):
        f = dict(line.split(':', 1) for line in block.splitlines() if ':' in line)
        if f.get('P') == name:
            return f['V'], f['C']
    sys.exit(f'alpine-get: {name} is not in the APKINDEX')


def main():
    out, name, version, sha = sys.argv[1:]
    blob = fetch(f'{URL}/{name}-{version}.apk')
    if blob is not None:
        if hashlib.sha256(blob).hexdigest() != sha:
            sys.exit(f'alpine-get: {name}-{version}: sha256 does not match the pin')
    else:
        new, checksum = current(name)
        blob = fetch(f'{URL}/{name}-{new}.apk') or sys.exit(f'alpine-get: {name}-{new} not found')
        segs = segments(blob)
        if len(segs) != 3:
            sys.exit(f'alpine-get: {name}-{new}: not a signed .apk')
        control, data = segs[1], segs[2]
        if 'Q1' + base64.b64encode(hashlib.sha1(control[0]).digest()).decode() != checksum:
            sys.exit(f'alpine-get: {name}-{new}: control part does not match the APKINDEX checksum')
        info = member(control[1], '.PKGINFO')[1].decode()
        if f'datahash = {hashlib.sha256(data[0]).hexdigest()}\n' not in info:
            sys.exit(f'alpine-get: {name}-{new}: data part does not match datahash')
        print(f'alpine-get: {name}-{version} is gone, using {name}-{new} (signed APKINDEX); update the pin', file=sys.stderr)
    with open(out, 'wb') as f:
        f.write(blob)


main()
