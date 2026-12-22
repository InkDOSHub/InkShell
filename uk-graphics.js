/* Vulkan and Wayland windows of the guest (?vk=1, ?wl=1): the driver and the relay put into Linux, the shader errors told
   in the terminal, and repairs for WebKit's shader compiler. */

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
