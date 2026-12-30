/* The kernel itself: the options the engine is started with, its console and its progress lines. bootKernel() gives the
   running machine, or throws with the reason. */
import { ConsoleRouter, createAudioOut, createKernel } from './vendor/unkernel/web.mjs?v=18';
import { dataInMemory, dataLostNotice, moveCutNotice } from './uk-disk.js?v=19';
import { vkAsked } from './uk-graphics.js?v=19';
import {
  KERNEL,
  DISTRO_SHA,
  vulkanWindow,
  BOOT_CMDLINE,
  CONSOLE_USER,
  tzArgs,
  kwemuArgs,
  DISTRO,
  mirrorFetch,
} from './uk-env.js?v=9';

// boot steps as lines, like unkernel.dev ([ .. ] / [ OK ] with times), so a slow start does not look frozen
const STEP = { compile: 'Compiling the kernel', worker: 'Started the CPU workers', boot: 'Starting Linux' };
let dl = false;
const mb = (n) => (n / 1048576).toFixed(1) + ' MB';
function bootLine(host, p, last) {
  const ms = Math.round(performance.now() - host.t0);
  if (p.stage === 'download') {
    const pct = p.total ? Math.floor((100 * p.loaded) / p.total) + '%' : mb(p.loaded || 0);
    if (p.done) {
      if ((p.what || 'kernel') === 'kernel') host.info.kernelMs = ms;
      host.status(
        '[ .. ] Downloaded the ' + (p.what || 'kernel') + (p.total ? ', ' + mb(p.total) : '') + ' (' + ms + ' ms)',
      );
      dl = false;
    } else {
      host.status('[ .. ] Downloading the ' + (p.what || 'kernel') + ' ' + pct);
      dl = true;
    }
    return;
  }
  if (p.stage === last) return;
  dl = false;
  if (p.stage === 'compiled')
    host.status('[ .. ] Compiled the kernel' + (p.ms ? ' (' + Math.round(p.ms) + ' ms)' : ''));
  else if (STEP[p.stage]) host.status('[ .. ] ' + STEP[p.stage] + ' (' + ms + ' ms)');
}

// kernel log lines go to the browser console (important ones also to the terminal, dim); programs' output to xterm
function kernelConsole(host) {
  return new ConsoleRouter({
    onKernelLine: (line, { important }) => {
      console.log('[kernel] ' + line);
      const kl = host.info.klog || (host.info.klog = []);
      kl.push(Math.round(performance.now() - host.t0) + ' ' + line.slice(0, 110));
      if (kl.length > 40) kl.shift(); /* BOOT-TRACE2: the last kernel lines */
      if (important && !/: detected capacity change from|Adding \d+k swap on/.test(line)) host.dim(line);
    }, // zram/disk size and swap-on notes: console only
    onUserOutput: (text) => host.out(text),
    onUserspace: (why) => {
      host.info.userspace = [why, Math.round(performance.now() - host.t0)];
      host.dim('[ OK ] Started Linux (' + host.info.userspace[1] + ' ms) · ' + host.machine);
    },
  });
}

function soundCard(host) {
  const o = createAudioOut({ log: (m) => console.log(m) });
  const c = (host.info.sound = { out: o, chunks: 0, frames: 0, loud: 0, rate: 0 });
  return {
    rate: o.rate,
    onState: (st, ev) => o.onState(st, ev),
    onChunk: (ch) => {
      c.chunks++;
      c.frames += ch.frames;
      c.rate = ch.format.rate;
      if (ch.data.some((x) => x !== 0)) c.loud += ch.frames;
      return o.onChunk(ch);
    },
  };
}

// item WL-WEBKIT: with ?vk=1 / ?wl=1 the engine's Vulkan lines also go to the terminal (dim), so a device run shows why a
// window failed (owner iPhone 20/12: "kwvk: device lost: the host closed the link" at wland vkcube)
function kernelLog(host, start, s) {
  console.log(s);
  if (/kwdisk:kwdata\S*: (\w+ on open|opened after)/.test(s)) {
    (host.info.dataOpen = host.info.dataOpen || []).push(String(s).slice(0, 160));
    if (!(vkAsked(host) || host.query.get('wl') === '1')) host.dim(String(s).slice(0, 160));
  }
  if (/data disk: not attached persistently/.test(s)) {
    const n = dataLostNotice(String(s), start.swapPlan, start.mem, host.info.privateTab);
    host.info.dataNotAttached = n.why.slice(0, 300);
    dataInMemory(host, 'the saved disk could not be opened');
    if (n.priv) host.info.privateTab = true; // PRIVATE-TAB-MSG: only the private-tab line, never "reload this page"
    if (n.text) host.out('\x1b[33m[' + n.text + ']\x1b[0m\r\n');
    if (/unfinished copy \(migrated\)/.test(n.why))
      moveCutNotice().then(
        (t) => t && host.out('\x1b[33m[' + t + ']\x1b[0m\r\n'),
        (e) => console.log('[host] data disk: the old copy was not looked at: ' + e),
      );
  }
  if (host.vkFirstUse && /\bvk: renderer ready on /.test(s)) host.vkFirstUse(); // VK-DEFAULT (uk-graphics.js)
  if (
    (vkAsked(host) || host.query.get('wl') === '1' || (host.vkUsed && !/first Vulkan instance|no WebGPU/.test(s))) &&
    /\[(host|vk)\] (vk|kwvk)?/.test(s) &&
    /vk|lost|fail|error|renderer|present/i.test(s)
  ) {
    host.dim(String(s).slice(0, 300));
    if (/compile|shader/i.test(s) && !/\bvk: renderer ready on /.test(s)) start.vkShaderError(String(s));
  }
}

function kernelOptions(host, start, onDiskError) {
  let last = '';
  const router = kernelConsole(host);
  const vkwin = vulkanWindow(host.query);
  return {
    kernel: KERNEL,
    distro: { kind: 'http', url: start.distroUrl, readOnly: true, sha256: DISTRO_SHA, ignoreValidator: true },
    memoryMiB: start.mem,
    net: start.net,
    disks: start.disks,
    worker: start.worker,
    ...(start.cpus > 1 ? { cpus: start.cpus } : {}),
    // X86-WINE-GARBAGE2: one idle timer kept for the earliest deadline instead of a set/clear per idle wait (the SDK's
    // option, tools/patch-unkernel-vsock.mjs 4); ?lightidle=0 = the SDK's own idle path
    lightIdle: host.query.get('lightidle') !== '0',
    // item VK-ON (owner 20/12): ?vk=1 gives the guest the engine's Vulkan (its ICD libvulkan_kw.so sends the calls over vsock to a
    // WebGPU renderer on this page; shaders become WGSL through vendor/unkernel/kwvk-naga.wasm, loaded on the first Vulkan program)
    ...(host.query.get('vk') === '1' ? { vk: true } : {}),
    ...(vkwin ? { vsock: { bufferSize: vkwin << 20 } } : {}), // ICD-VKWIN
    // item DISP-WL: ?wl=1 shares the guest's memory exports with the page (kwshm: Wayland apps' buffers, read in place by wl.js)
    ...(host.query.get('wl') === '1' ? { shm: true } : {}),
    // PERF-CPU (owner 21/12, GZDoom at 6 fps with the guest CPU busy): ?ukprof=1 turns on the engine's sampler (kw_prof);
    // window.__uk.profile() gives { text, report }: CPU by command, file and code page (game / kernel / Vulkan bridge)
    ...(host.query.get('ukprof') === '1' ? { profile: true } : {}),
    // ?ukjit=0: no JIT (every guest instruction interpreted), to measure what the JIT gives (PERF-CPU); ARCHITECTURE lists it
    ...(host.query.get('ukjit') === '0' ? { jit: false } : {}),
    // GAME-SOUND: ?snd=1 gives the guest the engine's sound card (ALSA) and plays it with the engine's Web Audio sink (createAudioOut:
    // starts at the first tap/key); window.__uk.sound counts what reaches the page (chunks, frames, non-silent frames) for the CI test
    ...(start.snd ? { sound: soundCard(host) } : {}),
    cmdline:
      BOOT_CMDLINE +
      ' kw.user=' +
      CONSOLE_USER +
      tzArgs() +
      (host.query.get('wl') === '1' ? ' kw.wayland=1' : '') +
      kwemuArgs() +
      // DISP-WL: kw-wayland.sh gives shells the Wayland session // item ROOT (owner 6/12): the console opens as
      // root; TZ: the browser's time zone
      (vkwin ? ' kw.vkwin=' + vkwin : ''),
    consoleSize: host.size,
    onOutput: (b) => {
      host.ioAt = performance.now();
      router.write(b);
      if (host.stepProf) host.stepProf.out(b);
    },
    onDiskError,
    onProgress: (p) => {
      bootLine(host, p, last);
      if (p.stage !== last) {
        last = p.stage;
        host.info.stages.push([p.stage, Math.round(performance.now() - host.t0)]);
      }
    },
    log: (s) => kernelLog(host, start, s),
  };
}

// host.vm = the running machine; throws when it does not start, or takes too long
export async function bootKernel(host, start, onDiskError) {
  if (host.query.get('ukfail') === '1') throw new Error('boot failure forced by ?ukfail=1');
  // ?ukfail=1 (tests): a boot that fails; ?uktimeout=MS (default 300000): a boot slower than that counts as failed
  const limit = Math.max(1000, parseInt(host.query.get('uktimeout'), 10) || 300000);
  let timer = null;
  try {
    host.vm = await Promise.race([
      createKernel(kernelOptions(host, start, onDiskError)).then((k) => {
        if (host.dead || timer === 'late') k.stop();
        return k;
      }),
      new Promise((res, rej) => {
        timer = setTimeout(() => {
          timer = 'late';
          rej(new Error('no boot within ' + limit + ' ms'));
        }, limit);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// DOOR-CACHE: with no service worker (XeOS) the SDK read the Alpine image in pieces from the internet at every start
// (its range reads revalidate). Here the whole image (4 MB) comes from the page's mirror (mirrorFetch) and the SDK reads
// its pieces from memory. Known by its SHA-256 (SNAP-SHA), so a saved session fits either way. ?ukblob=0: the network.
// ETAG-BOOT (22/12): ignoreValidator, because GitHub Pages' servers give the same bytes different ETags (each server's own file time).
// The SDK took that for a changed image, and a first visit started in the base shell ("/bin/sh does not run"). ?v= names the bytes.
export async function findDistro(host, start) {
  start.distroUrl = DISTRO;
  if (!(navigator.serviceWorker && navigator.serviceWorker.controller) && host.query.get('ukblob') !== '0') {
    try {
      const r = await mirrorFetch(DISTRO);
      if (r.ok && r.status === 200) {
        start.distroUrl = URL.createObjectURL(await r.blob());
        host.info.distroMirror = true;
      }
    } catch (e) {
      host.info.distroMirror = 'no: ' + ((e && e.message) || e);
    }
  }
}
