// What: Vulkan and Wayland windows for Linux (?vk=1, ?wl=1).
// Never: load the driver or the windows when the person asked for neither.
/* Vulkan and Wayland windows of the guest (?vk=1, ?wl=1): the driver and the relay put into Linux, the shader errors told
   in the terminal, and repairs for WebKit's shader compiler. */
import { GFXTEST, WEBKIT_UA, mirrorFetch } from './uk-env.js?v=7';

// item VK-CLIP (owner's iPhone 21/12, GZDoom's main vertex shader): WebKit's WGSL->Metal compiler mistranslates an
// @builtin(clip_distances) array ("no viable conversion from 'array<float, 5>' to 'float'"), so the pipeline fails and the
// window stays black. On WebKit the page drops the clip distances from such a shader before it is compiled: the output
// struct loses that member (and its constructor that argument), internal structs keep the array without the builtin, and
// the enable line goes. Effect: user clip planes are ignored there (GZDoom uses them for portals/mirrors).
export function stripClipDistances(code) {
  if (typeof code !== 'string' || code.indexOf('clip_distances') < 0) return code;
  let out = code.replace(/^[ \t]*enable[ \t]+clip_distances[ \t]*;[ \t]*\n?/m, '');
  const io = new Set([...out.matchAll(/->\s*(\w+)\s*\{/g)].map((m) => m[1]));
  const drop = new Map();
  out = out.replace(/struct\s+(\w+)\s*\{([^{}]*)\}/g, (all, name, body) => {
    if (body.indexOf('clip_distances') < 0) return all;
    if (!io.has(name)) return all.replace(/@builtin\(clip_distances\)\s*/g, '');
    const lines = body.split('\n');
    let k = -1,
      idx = -1;
    const kept = lines.filter((l) => {
      if (!l.trim()) return true;
      k++;
      if (/@builtin\(clip_distances\)/.test(l)) {
        idx = k;
        return false;
      }
      return true;
    });
    if (idx >= 0) drop.set(name, idx);
    return 'struct ' + name + ' {' + kept.join('\n') + '}';
  });
  for (const [name, idx] of drop) {
    const re = new RegExp('(^|[^\\w])' + name + '\\(', 'g');
    let m,
      res = '',
      at = 0;
    while ((m = re.exec(out))) {
      const open = m.index + m[0].length - 1;
      if (/struct\s+$/.test(out.slice(Math.max(0, m.index - 8), m.index + m[1].length))) continue;
      let d = 0,
        i = open,
        args = [],
        st = open + 1;
      for (; i < out.length; i++) {
        const c = out[i];
        if (c === '(' || c === '[') d++;
        else if (c === ')' || c === ']') {
          d--;
          if (d === 0) break;
        } else if (c === ',' && d === 1) {
          args.push(out.slice(st, i));
          st = i + 1;
        }
      }
      args.push(out.slice(st, i));
      if (args.length > idx) {
        args.splice(idx, 1);
        res += out.slice(at, open + 1) + args.map((a) => a.trim()).join(', ') + ')';
        at = i + 1;
        re.lastIndex = i + 1;
      }
    }
    out = res + out.slice(at);
  }
  return out;
}

// item GFX-KEEP (owner 20/12: the page kept opening without ?vk=1&wl=1 - from the Hub, a bookmark - and `wland` then
// found no Vulkan or no windows): the graphics flags are remembered in this browser; ?vk=0&wl=0 forgets them.
// VK-DEFAULT (owner 23/12): Vulkan is on without ?vk=1 (host.vkDefault). ?vk=0 is remembered as off (vk: false); an address
// without ?vk (?wl=1 alone) leaves Vulkan on by default.
export function rememberGraphics(host) {
  let off = host.query.get('vk') === '0';
  try {
    const K = 'inkshell-gfx';
    if (GFXTEST && (host.query.has('vk') || host.query.has('wl'))) {
      /* a test page (bench/gfxtest): the remembered choice stays as it is */
    } else if (host.query.has('vk') || host.query.has('wl')) {
      // vk is kept only when the address names it: without it, Vulkan is on by default
      const v = { wl: host.query.get('wl') === '1' };
      if (host.query.has('vk')) v.vk = host.query.get('vk') === '1';
      if (v.vk !== undefined || v.wl) localStorage.setItem(K, JSON.stringify(v));
      else localStorage.removeItem(K);
    } else {
      const v = JSON.parse(localStorage.getItem(K) || 'null');
      off = !!v && v.vk === false;
      if (v && (v.vk || v.wl)) {
        if (v.vk) host.query.set('vk', '1');
        if (v.wl) host.query.set('wl', '1');
        host.gfxKept = true;
      }
    }
  } catch (e) {}
  if (!host.query.has('vk') && !off) {
    host.query.set('vk', '1');
    host.vkDefault = true;
  }
}

/** VK-DEFAULT: Vulkan asked for by ?vk=1 or by the remembered choice, not only on by default. Only then the page fetches its parts at
 *  the start and shows the engine's Vulkan lines in the terminal; on by default, nothing is fetched or written before the first Vulkan
 *  program (the engine loads its renderer then). */
export const vkAsked = (host) => host.query.get('vk') === '1' && !host.vkDefault;

// item VK-ERR (owner's iPhone 20/12: GZDoom's pipeline 82 "Failed to compile the shader source, generated metal" - the
// reason is at the end of a long message, past the terminal line's 300 characters): the compiler's error lines go to
// the terminal, and the whole message (the generated Metal source too) to /tmp/kwvk-error.txt in the guest (RAM)
export function shaderErrors(host) {
  let vkErrN = 0;
  return (s) => {
    const errs = s
      .split('\n')
      .filter((l) => /error/i.test(l) && !/^\s*\/\//.test(l))
      .slice(0, 6);
    for (const l of errs) host.dim('  ' + l.trim().slice(0, 240));
    if (++vkErrN > 10 || !host.vm) return;
    const body = new TextEncoder().encode('===== ' + new Date().toISOString() + ' =====\n' + s + '\n');
    host.vm
      .exec('/bin/busybox', ['sh', '-c', 'cat >> /tmp/kwvk-error.txt'], {
        user: 'root',
        timeout: 20000,
        input: body,
      })
      .catch(() => {});
    if (vkErrN === 1) host.dim('[vk] the whole message (with the generated shader source): /tmp/kwvk-error.txt');
  };
}

function watchShaderModules(host, P, codes) {
  const clip = host.query.get('vkclip') === 'strip' || (host.query.get('vkclip') !== 'keep' && WEBKIT_UA);
  let clipSaid = false;
  const cs = P.createShaderModule;
  P.createShaderModule = function (d) {
    if (clip && d && typeof d.code === 'string' && d.code.indexOf('clip_distances') >= 0) {
      try {
        const c = stripClipDistances(d.code);
        if (c !== d.code) {
          d = { ...d, code: c };
          if (!clipSaid) {
            clipSaid = true;
            host.dim(
              '[vk] this browser compiles shader clip planes wrong: they are left out (portals and mirrors in some games may show extra parts)',
            );
          }
        }
      } catch (e) {}
    }
    const m = cs.call(this, d);
    try {
      codes.set(m, d.code);
    } catch (e) {}
    return m;
  };
}

// VK-ERR2 (owner's iPhone 20/12: the guest's log line stops at "generated metal:", the reason never reaches the guest):
// catch WebGPU's own pipeline errors on this page (the engine's renderer runs here) with the WGSL of the shaders involved
export function watchPipelines(host, vkShaderError) {
  if (host.query.get('vk') !== '1' || !self.GPUDevice || self.__inkVkWrap) return;
  self.__inkVkWrap = true;
  const P = GPUDevice.prototype,
    codes = new WeakMap();
  let last = null;
  const wgsl = (d) =>
    [
      ['vertex', d && d.vertex],
      ['fragment', d && d.fragment],
      ['compute', d && d.compute],
    ]
      .filter((x) => x[1] && x[1].module)
      .map(
        ([k, x]) => '----- WGSL ' + k + ' (entry ' + (x.entryPoint || '-') + ') -----\n' + (codes.get(x.module) || '?'),
      )
      .join('\n');
  const note = (msg, d) => {
    msg = String(msg || '');
    if (/compile|shader|metal|pipeline/i.test(msg)) vkShaderError('[page] ' + msg + '\n' + wgsl(d || last));
  };

  watchShaderModules(host, P, codes);
  const cr = P.createRenderPipeline;
  P.createRenderPipeline = function (d) {
    last = d;
    return cr.call(this, d);
  };
  const cc = P.createComputePipeline;
  P.createComputePipeline = function (d) {
    last = d;
    return cc.call(this, d);
  };
  const ca = P.createRenderPipelineAsync;
  if (ca)
    P.createRenderPipelineAsync = function (d) {
      return ca.call(this, d).catch((e) => {
        note(e && e.message, d);
        throw e;
      });
    };
  const pe = P.popErrorScope;
  P.popErrorScope = function () {
    return pe.call(this).then((e) => {
      if (e) note(e.message);
      return e;
    });
  };
}

// item WL-OFFLINE: the engine fetches its Vulkan renderer (two chunks + the shader translator) only on the guest's first
// Vulkan program; fetch them once now, while the network is there, so the service worker keeps them and Vulkan also
// starts in airplane mode (owner 20/12). ~1.6 MB, once per version, only with ?vk=1 (not when on by default: VK-DEFAULT)
function prefetchVulkan(host) {
  if (vkAsked(host))
    setTimeout(() => {
      for (const f of ['_chunks/vk-host.mjs', '_chunks/vk-shader.mjs', 'kwvk-naga.wasm'])
        fetch(new URL('vendor/unkernel/' + f + '?v=261211-8c60aa6.b6', location.href))
          .then((r) => r.arrayBuffer())
          .catch(() => {});
    }, 6000);
}

function tellGraphicsKept(host) {
  if (host.gfxKept)
    host.dim(
      '[graphics on: ' +
        [vkAsked(host) && 'Vulkan', host.query.get('wl') === '1' && 'windows'].filter(Boolean).join(' + ') +
        ' (remembered from ?vk=1&wl=1; open with ?vk=0&wl=0 to turn it off)]',
    );
}

// VK-SCAN (owner 21/12: GZDoom 60-100 fps): the guest's Vulkan ICD rebuilt with write tracking (vendor/kwvk-icd, GPL-2.0
// like the rest of the engine; unkernel vk/icd + vk-scan.patch): a flush compares only the mapped pages the app wrote, not
// the whole mapping (GZDoom: 72 MB per frame). Written over /usr/lib/kw/libvulkan_kw.so (the root's upper layer, kept on
// the disk) only when it differs; KWVK_WRITE_TRACK=0 gives the old behaviour.
// VK-DEFAULT: Vulkan on by default installs it after the first Vulkan program (host.vkFirstUse, uk-kernel.js), for the next ones.
function installVulkanDriver(host) {
  if (host.query.get('vk') !== '1') return;
  if (host.vkDefault && !host.vkUsed) {
    host.vkFirstUse = () => {
      host.vkFirstUse = null;
      host.vkUsed = true;
      installVulkanDriver(host);
    };
    return;
  }
  installZinkEgl(host);
  mirrorFetch(new URL('vendor/kwvk-icd/libvulkan_kw.so.gz?v=14', location.href))
    .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('icd ' + r.status))))
    .then(
      (b) =>
        host.vm &&
        host.vm.exec(
          '/bin/busybox',
          [
            'sh',
            '-c',
            'B=/bin/busybox; R=/usr/lib/kw/libvulkan_kw.so; T=/run/kwvk-icd.new; $B gunzip -c > $T && if $B ' +
              'cmp -s $T $R; then echo same; else $B cp $T $R.new && $B chmod 755 $R.new && $B mv -f $R.new ' +
              '$R && echo new; fi; r=$?; $B rm -f $T; echo rc=$r',
          ],
          { user: 'root', timeout: 60000, input: new Uint8Array(b) },
        ),
    )
    .then((r) => {
      if (r) {
        host.info.vkIcd = (r.stdout + r.stderr).trim().slice(-200);
        console.log('[vk] icd: ' + host.info.vkIcd);
      }
    })
    .catch((e) => {
      host.info.vkIcd = 'failed: ' + ((e && e.message) || e);
      console.log(
        '[vk] the write-tracking ICD was not installed (' + host.info.vkIcd + "): Vulkan apps use the engine's ICD",
      );
    });
}

// MESA-KOPPER: Mesa's libEGL with Zink on the software path (vendor/mesa-egl), for GL apps on Zink that present with
// kopper. It goes to its own folder, never over apk's /usr/lib/libEGL.so.1; the `zink` command (overlay) puts it first
// when Alpine's libgallium is the version it was built for. Written only when it differs (same as the ICD above).
function installZinkEgl(host) {
  mirrorFetch(new URL('vendor/mesa-egl/libEGL.so.1.gz?v=1', location.href))
    .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('egl ' + r.status))))
    .then(
      (b) =>
        host.vm &&
        host.vm.exec(
          '/bin/busybox',
          [
            'sh',
            '-c',
            'B=/bin/busybox; D=/usr/lib/inksoc/egl; R=$D/libEGL.so.1; T=/run/zink-egl.new; $B mkdir -p $D && ' +
              '$B gunzip -c > $T && if $B cmp -s $T $R; then echo same; else $B cp $T $R.new && $B chmod 755 ' +
              '$R.new && $B mv -f $R.new $R && echo new; fi; r=$?; $B rm -f $T; echo rc=$r',
          ],
          { user: 'root', timeout: 60000, input: new Uint8Array(b) },
        ),
    )
    .then((r) => {
      if (r) {
        host.info.zinkEgl = (r.stdout + r.stderr).trim().slice(-200);
        console.log('[vk] zink egl: ' + host.info.zinkEgl);
      }
    })
    .catch((e) => {
      host.info.zinkEgl = 'failed: ' + ((e && e.message) || e);
      console.log('[vk] the Zink libEGL was not installed (' + host.info.zinkEgl + '): GL apps on Zink use llvmpipe');
    });
}

function installWindowRelay(host) {
  mirrorFetch(new URL('vendor/wland/wlandr-linux-arm64.gz?v=0.1.0-261208-e72f4c9', location.href))
    .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('relay ' + r.status))))
    .then(
      (b) =>
        host.vm &&
        host.vm.exec(
          '/bin/busybox',
          [
            'sh',
            '-c',
            'B=/bin/busybox; R=/usr/lib/kw/wlandr; T=/run/wlandr.new; $B gunzip -c > $T && if $B cmp -s $T ' +
              '$R; then echo same; else $B cp $T $R.new && $B chmod 755 $R.new && $B mv -f $R.new $R && { ' +
              '$B pkill -x wlandr; echo new; }; fi; r=$?; $B rm -f $T; echo rc=$r',
          ],
          { user: 'root', timeout: 60000, input: new Uint8Array(b) },
        ),
    )
    .then((r) => {
      if (r) {
        host.info.wlRelay = (r.stdout + r.stderr).trim().slice(-200);
        console.log('[wayland] relay: ' + host.info.wlRelay);
      }
    })
    .catch((e) => {
      host.info.wlRelay = 'failed: ' + ((e && e.message) || e);
      const t =
        '[wayland] the relay was not installed (' +
        host.info.wlRelay +
        '): `wland` apps cannot show; open the page once with the network';
      console.log(t);
      host.dim(t);
    });
}

// item DISP-WL (?wl=1): the engine's Alpine image has the kw layer's `wland` script but not wland's relay: write it
// (vendor/wland, aarch64, static) to /usr/lib/kw/wlandr (not started here: `wland --boot` raced the user's first `wland APP`
// on the owner's iPhone, 20/12: two relays, the loser overwrote the pid file and every later `wland` failed; `wland APP`
// starts the relay itself, on demand). WL-KEEP (owner's iPhone 20/12): the relay persists on the disk, so the kw rc's
// own `wland --boot` already starts it at boot; rewriting the file then turned the running relay's exe into
// "(deleted)", `wland` took it for dead and started a second one (socket in use). Now the file is written only when it
// differs (unpacked in /run, RAM, and compared there: no disk write when it is the same; a new wland version stops the
// old relay and `wland APP` starts the new one),
// and listen for it (wl.js: the compositor over the terminal). `wland vkcube` (or any Wayland app) opens a window.
export function startWindows(host) {
  if (host.query.get('wl') !== '1') return;
  import('./wl.js?v=10')
    .then((m) => {
      host.info.wl = self.__inkWl = m.attachWayland(host.vm, {
        ext: host.query.get('wlext') !== '0',
        log: (x) => {
          console.log(x);
          host.dim(String(x).slice(0, 300));
        },
      });
      if (!host.info.wl) console.log('[wayland] no vsock or shm: off');
    })
    .catch((e) => {
      const t =
        '[wayland] windows are off: wl.js did not load (' +
        ((e && e.message) || e) +
        '); open the page once with the network';
      console.log(t);
      host.dim(t);
    });
  installWindowRelay(host);
}

export function setUpVulkan(host) {
  prefetchVulkan(host);
  tellGraphicsKept(host);
  installVulkanDriver(host);
}
