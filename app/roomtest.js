// What: the command `roomtest`, and the page's part of the room lab.
// Never: take memory without the command or the room lab: it can close the tab.
/* The command `roomtest`: how much memory the browser still gives this page. Also the page's part of the room lab (roomlab.js).
   Uses `ask()` (mac-commands.js), `w`, `send` and `term` (terminal.js). */
'use strict';

/* ROOMTEST (owner 16/12): how much memory the browser still gives this page, from the terminal and with nothing written to the
   disk (the room probe of Settings > Test memory runs only after ~9 GB of memtest). probe-worker.js grows a WebAssembly memory
   128 MB at a time with random data until the browser refuses; every step is saved, so when the tab is closed instead the next
   roomtest says how far it got. The tab's limit minus this room = what the page itself was using. */
const ROOM_KEY = 'inkshell-roomtest';
const roomGet = () => {
  try {
    return JSON.parse(localStorage.getItem(ROOM_KEY) || 'null');
  } catch (e) {
    return null;
  }
};
const roomSet = (v) => {
  try {
    localStorage.setItem(ROOM_KEY, JSON.stringify(v));
  } catch (e) {}
};
const roomSay = (t) => term.write('\r\n\x1b[33m[roomtest: ' + t + ']\x1b[0m\r\n');
let roomBusy = false;
function roomAsk(trim) {
  const last = roomGet();
  if (last && last.running) {
    roomSay(
      'the last run closed the tab after the page had taken ' +
        last.mb +
        ' MB more (' +
        new Date(last.at).toLocaleString() +
        ')',
    );
    if (last.label) roomAutoPut(last.label, last.mb, 'tab closed');
    roomSet({ ...last, running: false });
  }
  if (roomBusy) return;
  ask(
    'roomtest' +
      (trim ? ' --trim' : '') +
      ': take memory until the browser says no (the tab may close; nothing is lost)',
    'Start',
    () => roomRun(trim),
  );
}
async function roomRun(trim, label) {
  {
    // ROOM-AUTO: the Start action of roomAsk, also run without a tap by roomAuto
    if (trim && w) {
      w.postMessage({ type: 'trim' });
      roomSay('let go of the spare program Workers and the compiled programs; waiting 3 s');
      await new Promise((r) => setTimeout(r, 3000));
    }
    roomBusy = true;
    roomSet({ at: Date.now(), mb: 0, running: true, label });
    roomSay('started');
    const c = new Worker('probe-worker.js?v=4'),
      t0 = Date.now();
    const end = (mb, why) => {
      c.terminate();
      roomBusy = false;
      roomSet({ at: Date.now(), mb, running: false, label });
      if (label) {
        roomAutoPut(label, mb, why);
        setTimeout(() => location.reload(), 3000);
      } // ROOM-AUTO: the tab stayed open: a fresh page for the next step
      roomSay(
        'the page took ' +
          mb +
          ' MB more, then ' +
          why +
          ' (' +
          ((Date.now() - t0) / 1000).toFixed(0) +
          ' s). Tab limit minus ' +
          mb +
          ' MB = what this page was using (iPhone 17 Pro Max limit: 1984 MB).',
      );
    };
    const to = setTimeout(() => end(roomGet().mb || 0, 'it stopped (no answer in 5 min)'), 300000);
    c.onmessage = (ev) => {
      const d = ev.data;
      if (d.type !== 'calib') return;
      const mb = Math.max(0, (d.mb || 1) - 1);
      if (d.done) {
        clearTimeout(to);
        end(mb, d.capped ? 'the test cap (4 GB)' : 'the browser refused more');
      } else roomSet({ at: Date.now(), mb, running: true, label });
    };
    c.onerror = () => {
      clearTimeout(to);
      end(roomGet().mb || 0, 'the probe failed');
    };
    c.postMessage({ type: 'calibrate', maxMb: 4096, mode: 'chunks' }); // ROOM-LAB2 (iPad 16/12): one growing memory gave half the room 1 time in 3
  }
}
/* ROOM-LAB (roomlab.js): with ?roomlab=1 this page is the "InkShell" step of the lab: a probe that killed the tab is recorded,
   any other step goes back to roomlab.html, and on the InkShell step the probe runs 10 s after the Linux prompt, with no tap. */
const ROOMLAB = !!self.RoomLab && new URLSearchParams(location.search).has('roomlab');
let roomLabOn = false;
if (ROOMLAB) {
  RoomLab.closed();
  const s = RoomLab.step();
  if (!RoomLab.isShell(s)) setTimeout(RoomLab.go, 500);
}
function roomLabBoot() {
  if (!ROOMLAB || roomLabOn || !RoomLab.isShell(RoomLab.step())) return;
  roomLabOn = true;
  roomSay('room lab: InkShell step, taking memory in 10 s; do not touch (the tab will close)');
  if (RoomLab.step() === 'shell-python') {
    setTimeout(() => {
      RoomLab.progStart();
      send(
        'command -v python3 > /dev/null || apk add -q python3; echo ' +
          ('aW1wb3J0IHN5cywgb3MsIGJhc2U2NApkZWYgb3NjKHQpOgogICAgc3lzLnN0ZG91dC53cml0ZSgnXDAzM10xMzM3O0lua1Jvb209' +
            'JyArIGJhc2U2NC5iNjRlbmNvZGUodC5lbmNvZGUoKSkuZGVjb2RlKCkgKyAnXGEnKTsgc3lzLnN0ZG91dC5mbHVzaCgpCmJsaywg' +
            'a2VlcCwgbWIgPSBvcy51cmFuZG9tKDEgPDwgMjApLCBbXSwgMAp0cnk6CiAgICB3aGlsZSBtYiA8IDQwOTY6CiAgICAgICAga2Vl' +
            'cC5hcHBlbmQoYmxrICogMTI4KTsgbWIgKz0gMTI4OyBvc2MoJ3Byb2c6JWQnICUgbWIpCiAgICBvc2MoJ3Byb2dlbmQ6JWQnICUg' +
            'bWIpCmV4Y2VwdCBNZW1vcnlFcnJvcjoKICAgIGtlZXAgPSBOb25lOyBvc2MoJ3Byb2dlbmQ6JWQnICUgbWIpCg== ') +
          '| base64 -d > /tmp/roomlab.py && python3 /tmp/roomlab.py\r',
      );
    }, 10000);
    return;
  } // ROOM-LAB3: a real WebAssembly program grows its memory
  setTimeout(
    () =>
      RoomLab.probe(
        () => {},
        () => {
          roomSay('room lab: the browser refused more; next step');
          setTimeout(RoomLab.go, 1500);
        },
      ),
    10000,
  );
}
/* ROOM-AUTO (owner 16/12: measure it all in sequence without touching): roomtest --auto drives the steps from the guest
   (~/.roomauto, run by the login shell after every reload or closed tab); the page only runs each probe after 10 s of idle and
   keeps one result per label. A tab closed by the probe is saved at the next roomtest call or the next probe. */
const ROOMAUTO_KEY = 'inkshell-roomauto';
const roomAutoGet = () => {
  try {
    return JSON.parse(localStorage.getItem(ROOMAUTO_KEY) || '[]');
  } catch (e) {
    return [];
  }
};
const roomAutoSet = (v) => {
  try {
    localStorage.setItem(ROOMAUTO_KEY, JSON.stringify(v));
  } catch (e) {}
};
function roomAutoPut(label, mb, why) {
  const r = roomAutoGet().filter((x) => x.label !== label);
  r.push({ label, mb, why, at: Date.now() });
  roomAutoSet(r);
}
function roomAutoClosed() {
  const last = roomGet();
  if (last && last.running) {
    if (last.label) roomAutoPut(last.label, last.mb, 'tab closed');
    roomSet({ ...last, running: false });
  }
}
function roomAuto(label) {
  roomAutoClosed();
  if (roomBusy) return;
  roomSay('automatic run "' + label + '": taking memory in 10 s; do not touch the screen');
  setTimeout(() => roomRun(false, label), 10000);
}
function roomReport() {
  roomAutoClosed();
  const r = roomAutoGet();
  if (!r.length) {
    roomSay('no automatic results yet (roomtest --auto)');
    return;
  }
  roomSay(
    'automatic run results (room = memory the page could still take; bigger = more room):\r\n' +
      r
        .map(
          (x) =>
            '  ' +
            x.label.padEnd(14) +
            String(x.mb).padStart(5) +
            ' MB  (' +
            x.why +
            ', ' +
            new Date(x.at).toLocaleTimeString() +
            ')',
        )
        .join('\r\n'),
  );
}
