# PY-PROC: subprocess of the catalog's python3 in the guest (tests/py-proc.mjs runs it). Each line: OK/FAIL name.
import os, select, subprocess as sp, sys, tempfile, time
bad = 0


def t(name, f, want=True, limit=30):
    global bad
    s = time.monotonic()
    try:
        r = f()
    except BaseException as e:
        r = 'raised %s: %s' % (type(e).__name__, e)
    ok = r == want and time.monotonic() - s < limit
    bad += not ok
    print(('OK   ' if ok else 'FAIL ') + name + ('' if ok else ' -> %.200r in %.1f s (want %.100r)' % (r, time.monotonic() - s, want)), flush=True)


os.chdir(tempfile.mkdtemp())
W = 'python3', '-c'


def rd(p):
    with open(p) as f:
        return f.read()


def to_file():
    with open('o', 'w') as f:
        f.write('head\n'); f.flush()
        sp.run(['echo', 'hi'], stdout=f)
        f.write('tail\n')
    return rd('o')


def both():
    with open('o2', 'wb') as f:
        sp.run('echo a; echo b >&2', shell=True, stdout=f, stderr=sp.STDOUT)
        sp.run('echo c >&2', shell=True, stderr=f)
    return rd('o2')


def from_file():
    with open('i', 'w') as f:
        f.write('abc\n')
    with open('i') as f, open('o', 'w') as g:  # another open file between: the right one is used
        return sp.run(['cat'], stdin=f, stdout=sp.PIPE).stdout


def rest():
    with open('i2', 'wb') as f:
        f.write(b'one\ntwo\n')
    with open('i2', 'rb', buffering=0) as f:
        f.read(4)
        return sp.check_output(['cat'], stdin=f)


def inner(*cmd):  # a file inside python itself: the host has no number for it, and must not take an earlier file's
    import json
    with open('secret', 'w+') as f:
        f.write('secret\n'); f.flush(); f.seek(0)
        with open(json.__file__, 'rb') as g:
            try:
                r = sp.run(cmd, stdin=g, capture_output=True).stdout
            except OSError as e:
                r = e.errno
        return r, rd('secret')


def after_write():
    p = sp.Popen(['cat'], stdin=sp.PIPE, stdout=sp.PIPE)
    p.stdin.write(b'first ')
    return p.communicate(b'second')[0]


def unnamed():
    with tempfile.TemporaryFile() as f:
        sp.check_call(['echo', 'x'], stdout=f)
        f.seek(0)
        return f.read()


def pipeline():
    a = sp.Popen(['printf', 'b\\na\\n'], stdout=sp.PIPE)
    b = sp.Popen(['busybox', 'sort'], stdin=a.stdout, stdout=sp.PIPE)
    a.stdout.close()
    return b.communicate()[0], a.wait()


t('stdout=FILE: after what python wrote, before what it writes next', to_file, 'head\nhi\ntail\n')
t('stdout=FILE stderr=STDOUT, stderr=FILE', both, 'a\nb\nc\n')
t('stdin=FILE', from_file, b'abc\n')
t('stdin=FILE already read in part: the child gets the rest', rest, b'two\n')
t('stdin=a file inside python: an error, not another file', lambda: inner('head', '-c', '20'), (8, 'secret\n'))
t('the same, the child writes to it: the other file is not touched', lambda: inner('/bin/sh', '-c', 'echo CLOBBER >&0'), (8, 'secret\n'))
t('stdin.write(a), communicate(b): a, then b', after_write, b'first second')
t('communicate(text) without stdin=PIPE: ignored', lambda: sp.Popen(['echo', 'x'], stdout=sp.PIPE, text=True).communicate('y')[0], 'x\n')
t('stdout=TemporaryFile()', unnamed, b'x\n')
t('stdin=OTHER.stdout: a pipeline of two programs', pipeline, (b'a\nb\n', 0))
t('stdout=a closed descriptor: OSError', lambda: sp.run(['echo'], stdout=99), 'raised OSError: [Errno 8] Bad file descriptor')

BIG = b'0123456789abcde\n' * 65536 * 3  # 3 MB: far more than a pipe holds
t('3 MB in and out', lambda: sp.run(['cat'], input=BIG, capture_output=True, timeout=25).stdout == BIG)
t('3 MB on stderr, then stdout', lambda: [len(x) for x in sp.Popen('head -c 3000000 /dev/zero >&2; head -c 2000000 /dev/zero', shell=True, stdout=sp.PIPE, stderr=sp.PIPE).communicate(timeout=25)], [2000000, 3000000])
# not here: input that the program does not read (sp.run(['true'], input=BIG)) kills python with SIGPIPE, before and after PY-PROC
t('text: input, accents over a chunk border, \\r\\n', lambda: sp.run(['cat'], input='aé\r\nb' * 40000, capture_output=True, text=True).stdout == 'aé\nb' * 40000)
t('stdout only (one pipe)', lambda: sp.check_output(['echo', 'é'], text=True), 'é\n')


def late(**kw):
    s = time.monotonic()
    try:
        sp.run('echo part; sleep 6', shell=True, timeout=1, **kw)
    except sp.TimeoutExpired as e:
        return e.output, time.monotonic() - s < 4
    return 'no TimeoutExpired'


def again():
    p = sp.Popen('echo 1; sleep 2; echo 2', shell=True, stdout=sp.PIPE)
    try:
        p.communicate(timeout=0.5)
    except sp.TimeoutExpired:
        return p.communicate()[0]


t('timeout with captured output: TimeoutExpired at once, with the output so far', lambda: late(capture_output=True), (b'part\n', True))
t('timeout with check_output(stdout only)', lambda: late(stdout=sp.PIPE), (b'part\n', True))
t('communicate() again after a timeout: nothing lost', again, b'1\n2\n')
t('shell=True, no such command: exit 127', lambda: (lambda r: (r.returncode, b'not found' in r.stderr))(sp.run('nosuchcmd_x', shell=True, capture_output=True)), (127, True))
t('no such command: its name in the error', lambda: sp.run(['nosuchcmd_x']), "raised FileNotFoundError: [Errno 44] No such file or directory: 'nosuchcmd_x'")
t('cwd that does not exist: its name in the error', lambda: sp.run(['true'], cwd='/nodir'), "raised FileNotFoundError: [Errno 44] No such file or directory: '/nodir'")
t('CompletedProcess[str], Popen[bytes]', lambda: bool(sp.CompletedProcess[str]) and bool(sp.Popen[bytes]))
t('an unknown argument: TypeError', lambda: sp.Popen(['true'], foo=1), "raised TypeError: Popen.__init__() got an unexpected keyword argument 'foo'")
s = time.monotonic()
for i in range(40):
    sp.run(['/bin/busybox', 'true'], capture_output=True)
print('INFO 40 x run(capture_output=True): %d ms' % ((time.monotonic() - s) * 1000))
s = time.monotonic()
n = len(sp.run(['cat', '/bin/busybox'] * 1 + ['/bin/busybox'] * 19, capture_output=True).stdout)
print('INFO capture %.1f MB: %d ms' % (n / 1e6, (time.monotonic() - s) * 1000))
print('DONE')
