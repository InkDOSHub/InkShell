// SPDX-License-Identifier: GPL-2.0-or-later
// JIT-FUZZ in a page: one fuzzer instance (run.sh page) with the shipped engine's own JIT host (JitHost of
// vendor/unkernel/web.mjs). Loaded by WebKit or Chromium and by Node, so both sides of jsc.mjs run the same code.

const CAP = { eager: 4, simd: 32, fma: 64, tail: 128, chain: 512, wide: 1024 };
/** What the page's JIT may use: capabilities taken away from what the engine reports. */
export const configs = {
  ios: ["tail", "chain", "fma"], // iPhone, iPad: unkernel.js sets KW_JIT_TAIL=0; no fused multiply-add
  iosfma: ["tail", "chain"], // the same where relaxed SIMD is on and fused
  iosplain: ["tail", "chain", "fma", "wide"],
  iosloop: ["tail", "fma"], // iPhone/iPad with kwemu.chain=loop (patch 0010): chaining without tail calls
  mac: [], // Safari on a Mac: all the engine offers
};

/** { run(from, to), done() } of one instance. */
export async function instance({ JitHost, bytes, forms, config, seed, hot = 0, words, verbose }) {
  const module = await WebAssembly.compile(bytes);
  // The memory import: 64 MiB, at most 1 GiB (build.patch); only the SMP build's is shared.
  let mem;
  const init = { initial: 1024, maximum: 16384 }, text = [];
  const refused = [], jit = new JitHost({
    // The page's limits on freed modules that the engine has not collected yet (it refuses compiles) are off: a round
    // compiles more modules than that at a time.
    retainedNudge: Infinity, retainedLimit: Infinity, memory: () => mem, memory64: () => false, log: (m) => refused.push(m) });
  const imports = jit.imports(), off = configs[config].reduce((a, c) => a | CAP[c], 0);
  let caps = 0;
  const env = {
    host_write: (fd, p, n) => { text.push(new TextDecoder().decode(new Uint8Array(mem.buffer, Number(p), Number(n)).slice())); },
  };
  const unkernel = { ...imports, kw_host_jit_caps: () => (caps = (imports.kw_host_jit_caps() & ~off) | CAP.eager) };
  let x;
  for (const shared of [false, true]) {
    try {
      mem = new WebAssembly.Memory({ ...init, shared });
      x = (await WebAssembly.instantiate(module, { env: { ...env, memory: mem }, unkernel })).exports;
      break;
    } catch (e) { if (shared || !(e instanceof WebAssembly.LinkError)) throw e; }
  }
  jit.attach(x);
  const u32 = (p) => new Uint32Array(mem.buffer, Number(p));
  const list = forms.split("\n").filter((l) => l && l[0] !== "#").map((l) => l.split(" "));
  u32(x.fz_forms(list.length)).set(list.flatMap(([, v, m]) => [parseInt(v, 16), parseInt(m, 16)]));
  x.fz_init();
  x.fz_hot(hot);
  if (words) for (const w of words.split(",")) x.fz_word(parseInt(w, 16));
  if (verbose) x.fz_verbose(1);
  const take = () => { const t = text.join(""); text.length = 0; return t; };
  take();
  return {
    /** Cases from..to (at most 256, one block of 256): their hashes, and what was printed. */
    run(from, to) {
      const out = { hashes: [], text: "", trap: false };
      for (let k = BigInt(from); k < BigInt(to);) {
        try { k = x.fz_run(BigInt(seed), k, BigInt(to)); } catch (e) {
          x.fz_trapped();
          return { ...out, text: take() + `  ${e.message}\n`, trap: true };
        }
        out.text += take();
      }
      const h = new BigUint64Array(mem.buffer, Number(x.fz_hashes()), 256);
      for (let k = BigInt(from); k < BigInt(to); k++) out.hashes.push(h[Number(k & 255n)].toString(16));
      return out;
    },
    /** The words of case k (without running it). */
    program(k) {
      x.fz_show(BigInt(seed), BigInt(k));
      return take();
    },
    done() {
      const n = list.length, tot = new BigUint64Array(mem.buffer, Number(x.fz_counts(4)), 10);
      const T = ["cases", "runs", "insns", "events", "faults", "compiles", "entries", "handbacks", "fails", "mismatches"];
      const { compiled, failed, refused: no } = jit.stats;
      return {
        total: Object.fromEntries(T.map((k, i) => [k, Number(tot[i])])), caps, shared: !(mem.buffer instanceof ArrayBuffer), log: refused,
        jit: { compiled, failed, refused: no }, impl: Array.from(new Uint8Array(mem.buffer, Number(x.fz_counts(0)), n)),
        reached: Array.from(u32(x.fz_counts(1)).subarray(0, n)), inlined: Array.from(u32(x.fz_counts(2)).subarray(0, n)),
      };
    },
  };
}
