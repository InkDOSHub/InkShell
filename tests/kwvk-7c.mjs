// KWVK-7C (path D, docs/briefs/DX9.md): unit checks, no browser.
// DXVK's D3D9 fixed-function pipeline puts the attributes its vertex declaration lacks on stream 16 (NullStreamIdx), the
// pipeline compiler compacts it to binding 1 with stride 0, and the draw binds VK_NULL_HANDLE there (Vulkan's null
// descriptor: reads give zeros). The renderer (vendor/unkernel/_chunks/core.mjs, patched by tools/patch-unkernel-vk.mjs)
// refused the draw with "vertex binding 1 not bound". Checks:
// 1. a null handle in vkCmdBindVertexBuffers clears the binding it names (it kept the old buffer before);
// 2. a pipeline binding with no buffer bound gets a zeroed vertex buffer of the binding's shape: DXVK's dummy binding
//    (stride 0, a float32x4 and a float32 at offset 0) gets 32 bytes, once, and the next draw and the next submit (a new
//    Exec on the same connection) reuse it: one buffer and one log line per device, not one per frame;
// 3. a binding with a buffer bound still gets that buffer, and a binding bound after a null one gets the new buffer;
// 4. a stride-16 unbound binding gets room for 4096 vertices, a multiple of 4, never past 1 MiB;
// 5. the real draw's shape: bindings 0 (stream 0) and 1 (dummy), only 0 bound: slot 0 is the app's buffer, slot 1 the
//    zero buffer; with only 1 unbound the draw no longer throws.
// run: node tests/kwvk-7c.mjs
import fs from 'node:fs';
let ok = 0,
  fail = 0;
const t = (n, c, info = '') => {
  console.log((c ? 'OK   ' : 'FAIL ') + n + (info ? ` (${info})` : ''));
  c ? ok++ : fail++;
};

const core = fs.readFileSync('vendor/unkernel/_chunks/core.mjs', 'utf8');
const patch = fs.readFileSync('tools/patch-unkernel-vk.mjs', 'utf8');
const BU = { VERTEX: 32, INDEX: 16 };

// 1. vkCmdBindVertexBuffers / vkCmdBindVertexBuffers2: a null handle (id 0) unbinds
const bindSrc = core.slice(
  core.indexOf('\t\t\tcase "vkCmdBindVertexBuffers":'),
  core.indexOf('\t\t\tcase "vkCmdBindIndexBuffer":'),
);
t('the bind case is in the renderer', bindSrc.length > 0 && bindSrc.includes('this.vbs.set(binding'));
const bindCase = new Function(
  'self',
  'k',
  `return function () { switch ("vkCmdBindVertexBuffers") { ${bindSrc} } }.call(self);`,
);
{
  const bufs = new Map([
    [1, { buf: { name: 'old' } }],
    [2, { buf: { name: 'keep' } }],
  ]);
  const ext = {};
  const self = { vbs: bufs, ext, buffer: (id) => ({ buf: { name: `buf${id}` } }) };
  bindCase(self, { firstBinding: 0, buffers: [7, 0, 9], offsets: [4, 0, 8] });
  t('null handle unbinds its binding', !bufs.has(1), [...bufs.keys()].join(','));
  t(
    'real handles around it still bind with their offsets',
    bufs.get(0)?.offset === 4 && bufs.get(2)?.offset === 8 && bufs.get(2)?.buf.name === 'buf9',
  );
  bindCase(self, { firstBinding: 1, buffers: [5] });
  t('a later real handle binds the binding again', bufs.get(1)?.buf.name === 'buf5');
}

// 2-5. flushDraw + nullVB on a mock render pass
const src = core.slice(core.indexOf('\tflushDraw(indexed, ibOverride) {'), core.indexOf('\tcomputePass() {'));
t('flushDraw and nullVB are in the renderer', src.includes('\tnullVB(b) {') && src.includes('this.nullVB(b)'));
const methods = new Function('pipelineVariant', 'BU', `return class { ${src} };`)(() => ({ gpu: true }), BU).prototype;

const makeDev = () => {
  const created = [];
  return {
    created,
    createBuffer: (d) => {
      const b = { ...d, kind: 'zero', name: `zero${created.length}` };
      created.push(b);
      return b;
    },
  };
};
const makePass = () => {
  const calls = [];
  return {
    calls,
    setPipeline() {},
    setVertexBuffer: (slot, buf, off) => calls.push([slot, buf, off]),
    setIndexBuffer() {},
  };
};
const makeSelf = (buffers, bound = new Map()) => {
  const dev = makeDev();
  const pass = makePass();
  const p = { t: 'pipeline', kind: 'graphics', layout: {}, buffers, topology: 4 };
  const self = {
    passKind: 'render',
    gfx: { pipeline: p, sets: [] },
    ib: undefined,
    stateVer: 0,
    rp: { pass: { subpasses: [{}] }, subpass: 0 },
    viewport: undefined,
    ext: {},
    c: {
      stats: { draws: 0 },
      storageVariant: (x) => x,
      refine: () => undefined,
      log: () => {},
    },
    dev,
    pass,
    vbs: bound,
    bound: { groups: [], vbs: [], pipe: undefined },
    bindSets() {},
    bgId: (b) => b,
  };
  self.flushDraw = methods.flushDraw;
  self.nullVB = methods.nullVB;
  return { self, dev, pass };
};

const attr = (format, offset, shaderLocation) => ({ format, offset, shaderLocation });
const layout = (binding, arrayStride, attributes, stepMode = 'vertex') => ({
  binding,
  desc: { arrayStride, stepMode, attributes },
});

// 2. DXVK's dummy binding: stride 0, float32x4 and float32 at offset 0
{
  const real = { name: 'up' };
  const { self, dev, pass } = makeSelf(
    [layout(0, 12, [attr('float32x3', 0, 0)]), layout(1, 0, [attr('float32x4', 0, 1), attr('float32', 0, 2)])],
    new Map([[0, { buf: real, offset: 0 }]]),
  );
  let threw = '';
  try {
    self.flushDraw(false);
  } catch (e) {
    threw = e.message;
  }
  t('an unbound binding no longer throws', threw === '', threw);
  const zero = dev.created[0];
  t(
    'one zero buffer, for slot 1, usage VERTEX',
    dev.created.length === 1 && zero.usage === BU.VERTEX && pass.calls.length === 2,
    `calls=${pass.calls.length}`,
  );
  const [c0, c1] = pass.calls;
  t('slot 0 is the app buffer, slot 1 the zero buffer', c0[0] === 0 && c0[1] === real && c1[0] === 1 && c1[1] === zero);
  t('the zero buffer holds the dummy binding: 32 bytes', zero.size === 32, `size=${zero.size}`);
  const before = pass.calls.length;
  self.flushDraw(false);
  t('the next draw reuses it (no new buffer, no new bind)', pass.calls.length === before && dev.created.length === 1);
  {
    const logs = [];
    const next = makeSelf(self.gfx.pipeline.buffers, new Map([[0, { buf: real, offset: 0 }]]));
    next.self.c = self.c;
    next.self.dev = dev;
    self.c.log = (m) => logs.push(m);
    next.self.flushDraw(false);
    const reused = dev.created.length === 1 && next.pass.calls[1][1] === zero && logs.length === 0;
    t(
      'the next submit (new Exec, same connection) reuses it, no log',
      reused,
      `buffers=${dev.created.length} logs=${logs.length}`,
    );
  }

  // 3. the binding gets a real buffer later
  const later = { name: 'later' };
  self.vbs.set(1, { buf: later, offset: 0 });
  self.flushDraw(false);
  t(
    'a binding bound after a null one gets the new buffer',
    pass.calls.at(-1)[0] === 1 && pass.calls.at(-1)[1] === later && dev.created.length === 1,
  );

  // unbind again: the zero buffer returns
  self.vbs.delete(1);
  self.flushDraw(false);
  t('unbinding again goes back to the zero buffer', pass.calls.at(-1)[1] === zero && dev.created.length === 1);
}

// 4. stride 16 unbound: room for 4096 vertices, a multiple of 4, capped at 1 MiB
{
  const { self, dev } = makeSelf([layout(0, 16, [attr('float32x4', 0, 0)])]);
  self.flushDraw(false);
  const s = dev.created[0]?.size || 0;
  t('a stride-16 unbound binding gets 4096 vertices', s >= 16 * 4096 && s % 4 === 0 && s <= 1 << 20, `size=${s}`);
  const big = makeSelf([layout(0, 2048, [attr('float32x4', 0, 0)])]);
  big.self.flushDraw(false);
  const bs = big.dev.created[0]?.size || 0;
  t('the zero buffer never passes 1 MiB', bs === 1 << 20, `size=${bs}`);
}

// 5. the draw's shape: only the dummy binding unbound (slot 0 bound, slot 1 not)
{
  const real = { name: 'up' };
  const { self, pass, dev } = makeSelf(
    [layout(0, 12, [attr('float32x3', 0, 0)]), layout(1, 0, [attr('float32x4', 0, 1)])],
    new Map([[0, { buf: real, offset: 0 }]]),
  );
  const r = self.flushDraw(false);
  t('the draw is issued', r === true && pass.calls.length === 2 && dev.created.length === 1);
}

// wired into the patch script (re-vendoring keeps it)
t('patch script carries KWVK-7C', patch.includes('KWVK-7C') && patch.includes('this.c.zeroVBs || (this.c.zeroVBs'));

console.log('\n=== SUMMARY ===');
console.log(`KWVK-7C unit checks: ${fail ? 'FAIL' : 'OK'} (${ok}/${ok + fail})`);
process.exit(fail ? 1 : 0);
