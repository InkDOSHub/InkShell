// A WebAssembly program that writes each of its arguments (the first is its own name) in < >, so an empty one shows: "<args><a><><b>".
// Written here byte by byte, because it is all that empty-arg.mjs needs and no compiler has to be installed.
const u = (n) => (n < 128 ? [n] : [(n & 127) | 128, ...u(n >> 7)]),
  s = (n) => (n >= -64 && n < 64 ? [n & 127] : [(n & 127) | 128, ...s(n >> 7)]);
const vec = (items) => [...u(items.length), ...items.flat()],
  section = (id, body) => [id, ...u(body.length), ...body],
  text = (t) => vec([...Buffer.from(t)]),
  constant = (n) => [0x41, ...s(n)];
const I32 = 0x7f,
  WASI = 'wasi_snapshot_preview1';
// memory: 0 argc, 4 the strings' size, 8 iovec [pointer, length], 16 written, 24 "<", 25 ">", 1024 argv, 262144 the strings
const ARGV = 1024,
  STRINGS = 262144;
const get = (l) => [0x20, l],
  set = (l) => [0x21, l],
  load = [0x28, 2, 0],
  load8 = [0x2d, 0, 0],
  store = [0x36, 2, 0],
  add = 0x6a,
  drop = 0x1a;
/** write(1, pointer, length) */
const write = (pointer, length) => [
  ...[...constant(8), ...pointer, ...store, ...constant(12), ...length, ...store],
  ...[...constant(1), ...constant(8), ...constant(1), ...constant(16), 0x10, 2, drop],
];
const [i, p, n] = [0, 1, 2];
const start = [
  ...[...constant(0), ...constant(4), 0x10, 0, drop, ...constant(ARGV), ...constant(STRINGS), 0x10, 1, drop],
  ...[0x02, 0x40, 0x03, 0x40], // block, loop
  ...[...get(i), ...constant(0), ...load, 0x4f, 0x0d, 1], // i >= argc: out
  ...[...constant(ARGV), ...get(i), ...constant(2), 0x74, add, ...load, ...set(p), ...constant(0), ...set(n)],
  ...[0x02, 0x40, 0x03, 0x40, ...get(p), ...get(n), add, ...load8, 0x45, 0x0d, 1], // the length: up to \0
  ...[...get(n), ...constant(1), add, ...set(n), 0x0c, 0, 0x0b, 0x0b],
  ...write(constant(24), constant(1)),
  ...write(get(p), get(n)),
  ...write(constant(25), constant(1)),
  ...[...get(i), ...constant(1), add, ...set(i), 0x0c, 0, 0x0b, 0x0b],
  0x0b,
];
const type = (from, to) => [0x60, ...vec(from.map((t) => [t])), ...vec(to.map((t) => [t]))],
  from = (name, t) => [...text(WASI), ...text(name), 0, t],
  body = [...vec([[3, I32]]), ...start];

export const ARGS_WASM = Uint8Array.from([
  ...[0, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
  ...section(1, vec([type([I32, I32], [I32]), type([I32, I32, I32, I32], [I32]), type([], [])])),
  ...section(2, vec([from('args_sizes_get', 0), from('args_get', 0), from('fd_write', 1)])),
  ...section(3, vec([[2]])),
  ...section(5, vec([[0, 64]])),
  ...section(
    7,
    vec([
      [...text('memory'), 2, 0],
      [...text('_start'), 0, 3],
    ]),
  ),
  ...section(10, vec([[...u(body.length), ...body]])),
  ...section(11, vec([[0, ...constant(24), 0x0b, ...text('<>')]])),
]);
