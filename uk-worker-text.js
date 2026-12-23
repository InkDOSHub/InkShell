// What: puts our own code in front of the engine's Workers, whose source is a text in vendor/unkernel/web.mjs.
// Never: wrap window.Blob anywhere else.
// Each start of Linux asks again, also one without loading the page (a start that failed is tried again); a text that went in
// twice did not parse, so in Safari every later try failed (SW-SWITCH, 23/12).
const texts = new Map(); // name -> { kinds, code, used }
const mark = /^\/\*unkernel-worker:(\w+)\*\//;

/** From now on Workers of these kinds ('web' = the kernel's; null = all) start with `code`; the same name again replaces it, '' ends it. */
export function workerText(name, kinds, code, used = () => {}) {
  if (!texts.size) wrapBlob();
  texts.set(name, { kinds, code, used });
}

function wrapBlob() {
  const Real = window.Blob;
  window.Blob = class extends Real {
    constructor(parts, opts) {
      const one = Array.isArray(parts) && parts.length === 1 && typeof parts[0] === 'string' ? parts[0] : '';
      const m = mark.exec(one);
      if (m) {
        const mine = [...texts.values()].filter((t) => t.code && (!t.kinds || t.kinds.includes(m[1])));
        for (const t of mine) t.used();
        parts = [m[0] + mine.map((t) => t.code).join('') + one.slice(m[0].length)];
      }
      super(parts, opts);
    }
  };
}
