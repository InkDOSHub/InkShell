// SPDX-License-Identifier: GPL-2.0-or-later
//! JIT-FUZZ (InkShell tests/jit-fuzz): random A64 programs on kw_run with an
//! eager JIT and on the reference interpreter (run.runRef), from the same
//! registers, memory and TLB state; the results must be the same. run.sh
//! copies this file to src/a64/jit/fuzz.zig; driver.mjs runs it.
//!
//! A program is 1 or 2..8 words (forms.txt: every non-SVE A64 encoding LLVM
//! knows), sometimes as a counted loop, then SVC. It is decoded and compiled
//! once and run from `states` start states. After a fault, an undefined word or
//! a BRK both machines are compared, step over the word and go on.
//! x20..x24 and SP are memory bases near page edges, x25/x26 small indexes.

const std = @import("std");
const c = @import("../common.zig");
const ops = @import("../ops.zig");
const decode = @import("../decode.zig");
const core = @import("../../cpu/core.zig");
const kwemu = @import("../../emu/kwemu.zig");
const jc = @import("../../emu/jitcore.zig");
const mach = @import("../machine.zig");
const jit = @import("emit.zig");
const gen = @import("generic.zig");
const vec = @import("vec.zig");
const atomic = @import("atomic.zig");
const crc = @import("crc.zig");
const Machine = mach.Machine;

extern "env" fn host_write(fd: i32, ptr: [*]const u8, len: usize) void;

const code_va: u64 = 0x10000;
const data_va: u64 = 0x40000; // 4 RW pages, then one not mapped, one read-only, one not mapped
const ro_va: u64 = 0x45000;
const svc = mach.svc0;
const nop: u32 = 0xd503_201f;
const max_words = 12;
const states = 32;
const budget = 600;
const gpa = std.heap.wasm_allocator;

const Form = extern struct { value: u32, mask: u32 };
const max_forms = 4096;
/// Written by the driver before fz_init.
var forms: [max_forms]Form = undefined;
var nforms: u32 = 0;
/// Per form: the interpreter runs some word of it / instructions reached /
/// of these, words the JIT has its own code for (not a call to the
/// interpreter) / words that ended in a fault.
var implemented: [max_forms]u8 = undefined;
var reached: [max_forms]u32 = @splat(0);
var inlined: [max_forms]u32 = @splat(0);
var faulted: [max_forms]u32 = @splat(0);
const Totals = extern struct { cases: u64 = 0, runs: u64 = 0, insns: u64 = 0, events: u64 = 0, faults: u64 = 0, compiles: u64 = 0, entries: u64 = 0, handbacks: u64 = 0, fails: u64 = 0, mismatches: u64 = 0 };
var totals: Totals = .{};

const ngroups = @typeInfo(decode.Group).@"enum".fields.len;
var group_list: [ngroups][max_forms]u16 = undefined;
var group_n: [ngroups]usize = @splat(0);
var live: [max_forms]u16 = undefined;
var nlive: usize = 0;

export fn fz_forms(n: u32) [*]Form {
    nforms = n;
    return &forms;
}
export fn fz_counts(k: u32) [*]const u8 {
    return switch (k) {
        0 => &implemented,
        1 => @ptrCast(&reached),
        2 => @ptrCast(&inlined),
        3 => @ptrCast(&faulted),
        else => @ptrCast(&totals),
    };
}

fn print(comptime fmt: []const u8, args: anytype) void {
    var buf: [512]u8 = undefined;
    const s = std.fmt.bufPrint(&buf, fmt, args) catch return;
    host_write(1, s.ptr, s.len);
}

// ---- machines ------------------------------------------------------------------

const npages = 5; // 4 RW, 1 read-only
var ms: [3]Machine = undefined; // JIT, reference, probe (is a word implemented?)
var code_pa: [3][2]u64 = undefined;
var page_pa: [3][npages]u64 = undefined;
var fill: [8][4096]u8 = undefined;

fn setup() !void {
    var prng = std.Random.DefaultPrng.init(0xf111);
    const r = prng.random();
    for (&fill, 0..) |*f, k| for (0..512) |q| {
        std.mem.writeInt(u64, f[q * 8 ..][0..8], if (k == 0) 0 else if (k < 4) r.int(u64) else if (chance(r, 20)) address(r) else value(r), .little);
    };
    for (&ms, 0..) |*m, j| {
        m.* = try Machine.init(gpa);
        for (0..2) |k| {
            code_pa[j][k] = m.frame();
            m.map(code_va + k * 4096, code_pa[j][k], 2 | 8);
            for (0..1024) |q| std.mem.writeInt(u32, m.bytes(code_pa[j][k])[q * 4 ..][0..4], svc, .little);
        }
        // Neighbours in the guest are not neighbours in memory: an access
        // that runs over a page end without a check reads the wrong bytes.
        for ([_]usize{ 3, 1, 4, 0, 2 }) |k| {
            page_pa[j][k] = m.frame();
            _ = m.frame();
        }
        for (0..4) |k| m.map(data_va + k * 4096, page_pa[j][k], 2 | 4);
        m.map(ro_va, page_pa[j][4], 2);
    }
}

/// Finds the forms the interpreter implements (the others only get a few
/// percent of the words), and sorts them by decode group.
export fn fz_init() void {
    setup() catch @panic("setup");
    var prng = std.Random.DefaultPrng.init(1);
    const r = prng.random();
    for (0..nforms) |i| {
        implemented[i] = 0;
        for (0..300) |_| if (legal(wordOf(r, i, .{}))) {
            implemented[i] = 1;
            break;
        };
        if (implemented[i] == 0) continue;
        live[nlive] = @intCast(i);
        nlive += 1;
        const g = @intFromEnum(decode.route(forms[i].value));
        group_list[g][group_n[g]] = @intCast(i);
        group_n[g] += 1;
    }
}

fn legal(w: u32) bool {
    const m = &ms[2];
    std.mem.writeInt(u32, m.bytes(code_pa[2][0])[0..4], w, .little);
    m.regs = .{};
    for (&m.regs.x) |*x| x.* = data_va + 0x800;
    m.regs.sp = data_va + 0x1000;
    m.regs.pc = code_va;
    return m.runRef(1) != mach.EV_ILLEGAL;
}

// ---- values --------------------------------------------------------------------

const edges = [_]u64{
    0,                     1,                     2,                     0x7f,                  0x80,                  0xff,                  0x7fff,                0x8000,
    0xffff,                0x7fff_ffff,           0x8000_0000,           0xffff_ffff,           0x1_0000_0000,         0x7fff_ffff_ffff_ffff, 0x8000_0000_0000_0000, 0xffff_ffff_ffff_ffff,
    0xffff_ffff_8000_0000, 0x8000_0000_ffff_ffff, 0xffff_ffff_7fff_ffff, 0x8000_0001_8000_0001,
};
const f64s = [_]u64{
    0,                     0x8000_0000_0000_0000, 0x3ff0_0000_0000_0000, 0xbff0_0000_0000_0000, 0x3fe0_0000_0000_0000, 0x3ff8_0000_0000_0000, 0x4004_0000_0000_0000,
    0x7ff0_0000_0000_0000, 0xfff0_0000_0000_0000, 0x7ff0_0000_0000_0001, 0xfff4_0000_0000_0000, 0x7ff8_0000_0000_0000, 0xfff8_0000_0000_1234, 1,
    0x8000_0000_0000_0001, 0x000f_ffff_ffff_ffff, 0x0010_0000_0000_0000, 0x7fef_ffff_ffff_ffff, 0xffef_ffff_ffff_ffff, 0x41df_ffff_ffc0_0000, 0x41e0_0000_0000_0000,
    0xc1e0_0000_0020_0000, 0x41ef_ffff_ffe0_0000, 0x41f0_0000_0000_0000, 0x43e0_0000_0000_0000, 0xc3e0_0000_0000_0000, 0x43f0_0000_0000_0000, 0x4330_0000_0000_0001,
    0x3810_0000_0000_0000, 0x380f_ffff_ffff_ffff, 0x3690_0000_0000_0000, 0x47ef_ffff_f000_0000, 0x3ca0_0000_0000_0000, 0x3f10_0000_0000_0000, 0x40ef_fc00_0000_0000,
};
const f32s = [_]u32{
    0,           0x8000_0000, 0x3f80_0000, 0xbf80_0000, 0x3f00_0000, 0x3fc0_0000, 0x4020_0000, 0x7f80_0000, 0xff80_0000, 0x7f80_0001, 0xffa0_0000, 0x7fc0_0000, 0xffc0_1234,
    1,           0x8000_0001, 0x007f_ffff, 0x0080_0000, 0x7f7f_ffff, 0xff7f_ffff, 0x4eff_ffff, 0x4f00_0000, 0xcf00_0000, 0xcf00_0001, 0x4f7f_ffff, 0x4f80_0000, 0x5f00_0000,
    0xdf00_0000, 0x5f80_0000, 0x4b00_0001, 0x3880_0000, 0x3300_0000, 0x477f_e000, 0x477f_f000, 0x3380_0000,
};
const f16s = [_]u16{ 0, 0x8000, 0x3c00, 0xbc00, 0x3800, 0x3e00, 0x7c00, 0xfc00, 0x7c01, 0xfd00, 0x7e00, 0xfe12, 1, 0x8001, 0x03ff, 0x0400, 0x7bff, 0xfbff };

fn pick(r: std.Random, comptime T: type, list: []const T) T {
    return list[r.uintLessThan(usize, list.len)];
}
fn chance(r: std.Random, pct: u32) bool {
    return r.uintLessThan(u32, 100) < pct;
}

/// 64 bits of something interesting to integer, FP or lane code.
fn value(r: std.Random) u64 {
    return switch (r.uintLessThan(u32, 14)) {
        0, 1 => r.int(u64),
        2, 3 => pick(r, u64, &edges),
        4, 5 => pick(r, u64, &f64s),
        6, 7 => @bitCast([2]u32{ pick(r, u32, &f32s), pick(r, u32, &f32s) }),
        8 => @bitCast([4]u16{ pick(r, u16, &f16s), pick(r, u16, &f16s), pick(r, u16, &f16s), pick(r, u16, &f16s) }),
        9 => blk: {
            const l = [_]u8{ 0, 1, 0x7f, 0x80, 0x81, 0xff, 0xfe, 0x40 };
            var b: [8]u8 = undefined;
            for (&b) |*q| q.* = pick(r, u8, &l);
            break :blk @bitCast(b);
        },
        10 => @bitCast((r.float(f64) - 0.5) * 2000),
        11 => @bitCast([2]f32{ (r.float(f32) - 0.5) * 2000, (r.float(f32) - 0.5) * 2000 }),
        // an edge moved a little; doubles of any size near each other
        12 => pick(r, u64, &f64s) +% @as(u64, @bitCast(r.intRangeAtMost(i64, -3, 3))),
        else => 0 -% r.uintLessThan(u64, 70),
    };
}

// ---- words ---------------------------------------------------------------------

/// What the words of a program have in common.
const Theme = struct {
    group: ?usize = null,
    base: ?u32 = null,
    regs: u32 = 8,
    n: i32 = 1,
};

fn srcReg(r: std.Random, th: Theme) u32 {
    return switch (r.uintLessThan(u32, 10)) {
        0...6 => r.uintLessThan(u32, th.regs),
        7 => 31,
        else => r.uintLessThan(u32, 32),
    };
}
fn dstReg(r: std.Random, th: Theme) u32 {
    if (chance(r, 70)) return r.uintLessThan(u32, th.regs);
    if (chance(r, 10)) return 31;
    if (chance(r, 5)) return r.uintLessThan(u32, 32);
    const v = r.uintLessThan(u32, 22);
    return if (v >= 19) v + 8 else v; // not the bases, the indexes
}
fn baseReg(r: std.Random, th: Theme) u32 {
    if (th.base) |b| if (chance(r, 80)) return b;
    const v = r.uintLessThan(u32, 6);
    return if (v == 5) 31 else 20 + v;
}
fn simm(r: std.Random, lo: i32, hi: i32, comptime n: u5) u32 {
    return @as(u32, @bitCast(r.intRangeAtMost(i32, lo, hi))) & ((1 << n) - 1);
}

/// A random word of form `i`: the free bits at random, then registers and
/// offsets chosen so that the words of a program use each other's results
/// and most accesses reach a page.
fn wordOf(r: std.Random, i: usize, th: Theme) u32 {
    const f = forms[i];
    var w = r.int(u32);
    if (chance(r, 15)) return f.value | (w & ~f.mask);
    const mem = f.value >> 27 & 1 == 1 and f.value >> 25 & 1 == 0;
    const branches = f.value >> 26 & 7 == 5;
    w = w & ~@as(u32, 0x1f) | dstReg(r, th);
    if (!branches or f.value >> 25 == 0x6b) w = w & ~@as(u32, 0x3e0) | (if (mem) baseReg(r, th) else srcReg(r, th)) << 5;
    if (chance(r, 80)) w = w & ~@as(u32, 0x1f_0000) | srcReg(r, th) << 16;
    if (mem or f.value >> 24 & 0x1f == 0x1b or f.value >> 24 == 0x1f) w = w & ~@as(u32, 0x7c00) | dstReg(r, th) << 10;
    if (mem and chance(r, 12)) { // a destination (or the data, the index) is the base itself
        const b = w >> 5 & 31;
        switch (r.uintLessThan(u32, 4)) {
            0, 1 => w = w & ~@as(u32, 0x1f) | b,
            2 => w = w & ~@as(u32, 0x7c00) | b << 10,
            else => w = w & ~@as(u32, 0x1f_0000) | b << 16,
        }
    }
    if (!mem and !branches and f.value >> 26 & 7 != 7 and chance(r, 10)) { // a base moves between accesses
        w = w & ~@as(u32, 0x3ff) | baseReg(r, th) << 5 | baseReg(r, th);
        if (f.value >> 23 & 0x3f == 0x22) w = w & ~@as(u32, 0x7ffc00) | r.uintLessThan(u32, 80) << 10; // add/sub #imm
    }
    if (mem) {
        const x = f.value | (w & ~f.mask);
        if (x & 0x3f20_0000 == 0x0800_0000 or x & 0xbf20_0000 == 0x8820_0000) { // exclusive and ordered: unused registers are 31
            if (x & 0x0020_0000 == 0) w |= 0x7c00;
            if (x & 0x00c0_0000 != 0) w |= 0x1f_0000;
        } else if (x & 0x3b00_0000 == 0x3900_0000) { // unsigned offset
            if (chance(r, 80)) w = w & ~@as(u32, 0x3ffc00) | r.uintLessThan(u32, 12) << 10;
        } else if (x & 0x3b20_0c00 == 0x3820_0800) { // register offset
            if (chance(r, 85)) w = w & ~@as(u32, 0x1f_0000) | (25 + r.uintLessThan(u32, 2)) << 16;
        } else if (x & 0x3b20_0000 == 0x3800_0000) { // imm9
            if (chance(r, 60)) w = w & ~@as(u32, 0x1ff000) | simm(r, -20, 20, 9) << 12;
        } else if (x & 0x3a00_0000 == 0x2800_0000) { // pairs
            if (chance(r, 70)) w = w & ~@as(u32, 0x3f8000) | simm(r, -4, 4, 7) << 15;
        } else if (x & 0x3b00_0000 == 0x1800_0000) { // literal
            if (chance(r, 90)) w = w & ~@as(u32, 0xffffe0) | simm(r, -8, 900, 19) << 5;
        }
    }
    if (branches and chance(r, 90)) {
        const lo: i32 = if (chance(r, 70)) 0 else -th.n;
        const x = f.value | (w & ~f.mask);
        if (x & 0x7c00_0000 == 0x1400_0000) {
            w = simm(r, lo, th.n + 2, 26);
        } else if (x & 0x7e00_0000 == 0x3600_0000) {
            w = w & ~@as(u32, 0x7ffe0) | simm(r, lo, th.n + 2, 14) << 5;
        } else if (x & 0x7e00_0000 == 0x3400_0000 or x & 0xfe00_0000 == 0x5400_0000) {
            w = w & ~@as(u32, 0xffffe0) | simm(r, lo, th.n + 2, 19) << 5;
        }
    }
    return f.value | (w & ~f.mask);
}

/// The form of a word that no form was chosen for (the most fixed bits win).
fn formOf(w: u32) u16 {
    var best: u16 = max_forms - 1;
    var n: u32 = 0;
    for (forms[0..nforms], 0..) |f, i| if (w & f.mask == f.value and @popCount(f.mask) > n) {
        n = @popCount(f.mask);
        best = @intCast(i);
    };
    return best;
}

const Prog = struct {
    w: [max_words]u32 = @splat(svc),
    form: [max_words]u16 = @splat(max_forms - 1),
    n: usize = 0,
    /// The last two words count x28 down and jump to the first.
    loop: bool = false,
};

fn oneWord(r: std.Random, th: Theme, form: *u16) u32 {
    var w: u32 = nop;
    if (chance(r, 2)) {
        w = r.int(u32);
        form.* = formOf(w);
        return w;
    }
    for (0..6) |_| {
        const i: usize = if (chance(r, 2)) r.uintLessThan(usize, nforms) else if (th.group) |g| (if (chance(r, 75)) group_list[g][r.uintLessThan(usize, group_n[g])] else live[r.uintLessThan(usize, nlive)]) else live[r.uintLessThan(usize, nlive)];
        w = wordOf(r, i, th);
        form.* = @intCast(i);
        if (legal(w)) return w;
    }
    return w;
}

fn program(r: std.Random) Prog {
    var p: Prog = .{};
    const n: usize = if (chance(r, 35)) 1 else 2 + r.uintLessThan(usize, 7);
    var th: Theme = .{ .n = @intCast(n), .regs = 2 + r.uintLessThan(u32, 8) };
    if (chance(r, 60)) while (true) {
        const g = r.uintLessThan(usize, ngroups);
        if (group_n[g] == 0) continue;
        th.group = g;
        break;
    };
    if (chance(r, 60)) th.base = baseReg(r, .{});
    while (p.n < n) {
        if (p.n + 2 < n and chance(r, 4)) {
            // LDXR, something, STXR to the same address
            const size = r.uintLessThan(u32, 4) << 30;
            const b = baseReg(r, th) << 5;
            const o = r.uintLessThan(u32, 2) << 15;
            p.w[p.n] = 0x085f_7c00 | size | o | b | r.uintLessThan(u32, 8);
            p.w[p.n + 1] = oneWord(r, th, &p.form[p.n + 1]);
            p.w[p.n + 2] = 0x0800_7c00 | (if (chance(r, 80)) size else r.uintLessThan(u32, 4) << 30) | o | b | r.uintLessThan(u32, 8) << 16 | r.uintLessThan(u32, 8);
            p.form[p.n] = formOf(p.w[p.n]);
            p.form[p.n + 2] = formOf(p.w[p.n + 2]);
            p.n += 3;
            continue;
        }
        p.w[p.n] = oneWord(r, th, &p.form[p.n]);
        p.n += 1;
    }
    if (hot > 0 or chance(r, 25)) {
        p.loop = true;
        p.w[p.n] = 0xd100_0400 | 28 << 5 | 28; // sub x28, x28, #1
        p.w[p.n + 1] = 0xb500_0000 | (0 -% @as(u32, @intCast(p.n + 1)) & 0x7ffff) << 5 | 28; // cbnz x28, start
        p.n += 2;
    }
    return p;
}

// ---- start states --------------------------------------------------------------

const State = struct {
    regs: c.Regs = .{},
    fill: u8 = 0,
    /// Data TLB entries before the run: 0 none, 1 what the last run left, 2 every page.
    tlb: u8 = 0,
};

fn address(r: std.Random) u64 {
    if (chance(r, 1)) return r.int(u64);
    const page: u64 = switch (r.uintLessThan(u32, 20)) {
        0 => 4, // not mapped
        1, 2 => 5, // read-only
        3...6 => 3, // before the page that is not mapped
        else => r.uintLessThan(u64, 4),
    };
    var off: u64 = switch (r.uintLessThan(u32, 10)) {
        0...3 => 4096 - r.uintAtMost(u64, 40),
        4 => r.uintLessThan(u64, 24),
        else => 256 + r.uintLessThan(u64, 3500),
    };
    if (chance(r, 60)) off &= ~@as(u64, 15) else if (chance(r, 50)) off &= ~@as(u64, 7);
    const a = data_va + page * 4096 + off;
    return if (chance(r, 4)) a | r.int(u64) << 56 else a; // a tagged pointer
}

fn state(r: std.Random, s: *State) void {
    const g = &s.regs;
    g.* = .{};
    for (0..31) |k| g.x[k] = switch (r.uintLessThan(u32, 12)) {
        0 => address(r),
        1 => code_va + 4 * r.uintLessThan(u64, 12),
        2 => if (k > 0) g.x[r.uintLessThan(usize, k)] else 0,
        3, 4 => pick(r, u64, &edges),
        else => value(r),
    };
    for (&g.v, 0..) |*v, k| {
        v.* = @bitCast([2]u64{ value(r), value(r) });
        if (k > 0 and chance(r, 10)) v.* = g.v[r.uintLessThan(usize, k)];
    }
    for (20..25) |k| g.x[k] = address(r);
    g.sp = address(r);
    if (chance(r, 80)) g.sp &= ~@as(u64, 15);
    g.x[25] = @bitCast(r.intRangeAtMost(i64, -16, 64));
    g.x[26] = if (chance(r, 50)) @as(u32, @bitCast(r.intRangeAtMost(i32, -16, 16))) else r.uintLessThan(u64, 16) | r.int(u64) << 32;
    g.x[28] = 1 + r.uintLessThan(u64, 5);
    g.pc = code_va;
    g.nzcv = r.uintLessThan(u32, 16) << 28;
    g.fpcr = if (chance(r, 45)) 0 else r.int(u32) & c.FPCR_MASK;
    g.fpsr = switch (r.uintLessThan(u32, 4)) {
        0 => 0,
        1, 2 => c.FPSR_IXC, // the fast paths need it
        else => r.int(u32) & c.FPSR_MASK,
    };
    g.tpidr_el0 = value(r);
    s.fill = r.int(u8);
    s.tlb = @intCast(r.uintLessThan(u32, 3));
}

// ---- for a second engine (jsc.mjs) ------------------------------------------------

/// One hash per case (index: case & 255) of the interpreter's state at every
/// stop: two wasm engines that run the same cases must get the same.
var hashes: [256]u64 = @splat(0);
export fn fz_hashes() [*]u64 {
    return &hashes;
}
/// Passes of a loop in the first states of a program, before the ordinary
/// ones (0: none), so that the engine's optimizing tier compiles the block.
var hot: u32 = 0;
export fn fz_hot(n: u32) void {
    hot = n;
}
/// Print every stop (to compare two engines line by line).
var verbose: bool = false;
export fn fz_verbose(on: u32) void {
    verbose = on != 0;
}

fn mix(h: *u64, x: u64) void {
    h.* = std.math.rotl(u64, h.* ^ x, 23) *% 0x9e37_79b9_7f4a_7c15;
}
fn mixBytes(h: *u64, b: []const u8) void {
    var i: usize = 0;
    while (i + 8 <= b.len) : (i += 8) mix(h, std.mem.readInt(u64, b[i..][0..8], .little));
}
fn hashStop(d: *const Diff) void {
    const m = &ms[1];
    const h = &hashes[@intCast(cur_case & 255)];
    mix(h, d.kr);
    mix(h, m.cpu.icount);
    mixBytes(h, std.mem.asBytes(&m.regs));
    if (d.kr != mach.EV_BUDGET) {
        mix(h, m.cpu.ev.addr);
        mix(h, m.cpu.ev.insn);
    }
    for (0..npages) |k| mixBytes(h, m.bytes(page_pa[1][k]));
    if (!verbose) return;
    print("stop {d} event {d} icount {d} pc {x} nzcv {x} fpcr {x} fpsr {x} hash {x}\n", .{ d.stop, d.kr, m.cpu.icount, m.regs.pc, m.regs.nzcv, m.regs.fpcr, m.regs.fpsr, h.* });
    for (m.regs.x, 0..) |x, k| print(" x{d}={x}", .{ k, x });
    print("\n", .{});
    for (m.regs.v, 0..) |v, k| print(" v{d}={x:0>32}\n", .{ k, v });
}

/// Whether the interpreter alone gets through 2,000 passes of the program's
/// loop from this state (no fault, no way out of the loop). load() first.
fn loops(s: *const State) bool {
    const m = &ms[1];
    for (0..npages) |k| @memcpy(m.bytes(page_pa[1][k]), &fill[(s.fill +% k *% 3) & 7]);
    m.regs = s.regs;
    m.regs.x[28] = 2000;
    kwemu.clearReservation(m.cpu);
    const ev = m.runRef(2000 * (max_words + 2));
    m.cpu.icount = 0;
    return ev == mach.EV_SYSCALL and m.regs.x[28] == 0;
}

// ---- running -------------------------------------------------------------------

fn load(p: *const Prog) void {
    for (ms[0..2], 0..) |*m, j| {
        const b = m.bytes(code_pa[j][0]);
        for (p.w, 0..) |w, k| std.mem.writeInt(u32, b[k * 4 ..][0..4], if (k < p.n) w else svc, .little);
        m.cpu.resetCache();
        m.cpu.flushAll();
        m.cpu.icount = 0;
    }
}

const Diff = struct {
    bad: bool = false,
    kt: u32 = 0,
    kr: u32 = 0,
    /// Which stop differed (0: the first).
    stop: u32 = 0,
};

fn bufs(a: anytype, b: anytype) bool {
    return std.mem.eql(u8, std.mem.asBytes(a), std.mem.asBytes(b));
}
fn pagesDiffer() bool {
    for (0..npages) |k| if (!std.mem.eql(u8, ms[0].bytes(page_pa[0][k]), ms[1].bytes(page_pa[1][k]))) return true;
    return false;
}

/// The exclusive monitor; its size and values count only while it is open.
fn monitorDiffers() bool {
    const a = &ms[0].cpu.priv;
    const b = &ms[1].cpu.priv;
    if (a.hart.resv != b.hart.resv) return true;
    if (a.hart.resv == core.no_resv) return false;
    return a.hart.resv_val != b.hart.resv_val or a.a64.excl_size != b.a64.excl_size or
        (a.a64.excl_size == 16 and a.a64.excl_val2 != b.a64.excl_val2);
}

/// One start state on both machines, until SVC, a jump out of the program or
/// the budget. `count`: note coverage.
fn runState(p: *const Prog, s: *const State, count: bool) Diff {
    for (ms[0..2], 0..) |*m, j| {
        for (0..npages) |k| @memcpy(m.bytes(page_pa[j][k]), &fill[(s.fill +% k *% 3) & 7]);
        m.regs = s.regs;
        kwemu.clearReservation(m.cpu);
        m.cpu.ev = std.mem.zeroes(@TypeOf(m.cpu.ev));
        if (s.tlb != 1) m.cpu.flushAll();
        if (s.tlb == 2) {
            for (0..4) |k| {
                m.cpu.probe(data_va + k * 4096, .write) catch {};
                m.cpu.probe(data_va + k * 4096, .read) catch {};
            }
            m.cpu.probe(ro_va, .read) catch {};
            m.cpu.probe(code_va, .read) catch {};
        }
    }
    const T = &ms[0];
    const R = &ms[1];
    const start = T.cpu.icount;
    const limit: u64 = if (s.regs.x[28] > 100 and hot > 0) @as(u64, hot) * max_words else budget;
    var d: Diff = .{};
    while (d.stop < 12) : (d.stop += 1) {
        const left = limit -| (T.cpu.icount - start);
        if (left == 0) break;
        const from = T.cpu.icount;
        d.kt = T.run(left);
        const delta = T.cpu.icount - from;
        d.kr = R.runRef(switch (d.kt) {
            mach.EV_BUDGET, mach.EV_INTERRUPT, mach.EV_SYSCALL => delta,
            else => delta + 1,
        });
        d.bad = d.kt != d.kr or T.cpu.icount != R.cpu.icount or delta > left or !bufs(&T.regs, &R.regs) or
            (d.kt != mach.EV_BUDGET and !bufs(&T.cpu.ev, &R.cpu.ev)) or pagesDiffer();
        if (monitorDiffers()) d.bad = true;
        if (count) {
            totals.events += 1;
            hashStop(&d);
        }
        if (d.bad) return d;
        const pc = T.regs.pc;
        const at = (pc -% code_va) / 4;
        if (d.kt == mach.EV_FAULT and at < p.n and count) {
            totals.faults += 1;
            if (p.form[@intCast(at)] < nforms) faulted[p.form[@intCast(at)]] += 1;
        }
        // Go on behind the word, if it is one of the program.
        if (d.kt != mach.EV_FAULT and d.kt != mach.EV_ILLEGAL and d.kt != mach.EV_BREAKPOINT and d.kt != mach.EV_MISALIGNED) break;
        if (at >= p.n or pc & 3 != 0) break;
        T.regs.pc += 4;
        R.regs.pc += 4;
    }
    if (count) {
        totals.runs += 1;
        totals.insns += T.cpu.icount - start;
    }
    return d;
}

/// The JIT has code of its own for this word (else it calls the interpreter).
fn ownCode(w: u32) bool {
    const o = ops.decode(w, code_va).op();
    if (jit.family(o.h) != .none) return true;
    return gen.decode(w) != null or atomic.decode(w) != null or vec.decode(w) != null or crc.decode(w) != null;
}

/// Arm leaves the result of this word open (CONSTRAINED UNPREDICTABLE): a base
/// that is also Rt or Rt2 with writeback, a load pair into one register, a
/// store-exclusive whose status register is its data or base.
fn unpredictable(w: u32) bool {
    const t = w & 31;
    const n = w >> 5 & 31;
    const t2 = w >> 10 & 31;
    const st = w >> 16 & 31;
    const v = w >> 26 & 1 == 1;
    if (w & 0x3b20_0400 == 0x3800_0400) return !v and n != 31 and t == n;
    if (w & 0x3a00_0000 == 0x2800_0000) {
        if (w >> 22 & 1 == 1 and t == t2) return true;
        return !v and w >> 23 & 1 == 1 and n != 31 and (t == n or t2 == n);
    }
    if (w & 0x3f80_0000 == 0x0800_0000) {
        const pair = w >> 21 & 1 == 1 and w >> 31 == 1;
        if (w >> 21 & 1 == 1 and !pair) return false; // CASP
        if (w >> 22 & 1 == 1) return pair and t == t2;
        return st == t or (pair and st == t2) or (st == n and n != 31);
    }
    return false;
}

// ---- reduction -----------------------------------------------------------------

var cur: Prog = .{};
var cur_state: State = .{};
var cur_case: u64 = 0;
var cur_seed: u64 = 0;

fn fails(p: *const Prog, s: *const State) bool {
    load(p);
    return runState(p, s, false).bad;
}

fn reduce(p: *Prog, s: *State) void {
    var again = true;
    while (again) {
        again = false;
        var i: usize = 0;
        while (i < p.n and p.n > 1) {
            var q = p.*;
            for (i..q.n - 1) |k| {
                q.w[k] = q.w[k + 1];
                q.form[k] = q.form[k + 1];
            }
            q.n -= 1;
            if (p.loop and i < p.n - 1) q.w[q.n - 1] = 0xb500_0000 | (0 -% @as(u32, @intCast(q.n - 1)) & 0x7ffff) << 5 | 28;
            if (p.loop and i >= p.n - 2) q.loop = false;
            if (fails(&q, s)) {
                p.* = q;
                again = true;
            } else i += 1;
        }
    }
    for (0..p.n) |i| {
        const w = p.w[i];
        p.w[i] = nop;
        if (w == nop or !fails(p, s)) p.w[i] = w;
    }
    const simple = [_]u64{ 0, 1 };
    for (0..31) |k| for (simple) |v| {
        const x = s.regs.x[k];
        if (x == v) break;
        s.regs.x[k] = v;
        if (fails(p, s)) break;
        s.regs.x[k] = x;
    };
    for (0..32) |k| {
        const v = s.regs.v[k];
        s.regs.v[k] = 0;
        if (fails(p, s)) continue;
        s.regs.v[k] = v;
        for (0..4) |l| {
            var a: [4]u32 = @bitCast(s.regs.v[k]);
            if (a[l] == 0) continue;
            a[l] = 0;
            const old = s.regs.v[k];
            s.regs.v[k] = @bitCast(a);
            if (!fails(p, s)) s.regs.v[k] = old;
        }
    }
    inline for (.{ "nzcv", "fpcr", "fpsr", "tpidr_el0", "sp" }) |n| {
        const o = @field(s.regs, n);
        @field(s.regs, n) = 0;
        if (!fails(p, s)) @field(s.regs, n) = o;
    }
    for (0..32) |b| {
        const bitv = @as(u32, 1) << @intCast(b);
        inline for (.{ "fpcr", "fpsr", "nzcv" }) |n| if (@field(s.regs, n) & bitv != 0) {
            @field(s.regs, n) ^= bitv;
            if (!fails(p, s)) @field(s.regs, n) ^= bitv;
        };
    }
    inline for (.{ "tlb", "fill" }) |n| {
        const o = @field(s, n);
        @field(s, n) = 0;
        if (!fails(p, s)) @field(s, n) = o;
    }
}

fn report(p: *const Prog, s: *const State, alone: bool) void {
    print("MISMATCH seed {d} case {d}{s}\n  words", .{ cur_seed, cur_case, if (alone) "" else " (only after the states before it: not reduced)" });
    for (p.w[0..p.n]) |w| print(" {x:0>8}", .{w});
    print("\n  forms", .{});
    for (p.form[0..p.n]) |f| print(" {d}", .{f});
    for (p.w[0..p.n]) |w| if (unpredictable(w)) print("\n  UNPREDICTABLE {x:0>8}", .{w});
    print("\n  start fill {d} tlb {d} nzcv {x} fpcr {x} fpsr {x} sp {x}", .{ s.fill, s.tlb, s.regs.nzcv, s.regs.fpcr, s.regs.fpsr, s.regs.sp });
    for (s.regs.x, 0..) |x, k| if (x != 0) print(" x{d}={x}", .{ k, x });
    for (s.regs.v, 0..) |v, k| if (v != 0) print(" v{d}={x:0>32}", .{ k, v });
    print("\n", .{});
    if (alone) load(p);
    const d = runState(p, s, false);
    const T = &ms[0];
    const R = &ms[1];
    if (!d.bad) print("  (gone when run again)\n", .{});
    print("  stop {d}: JIT event {d} icount {d} pc {x} addr {x}, interpreter event {d} icount {d} pc {x} addr {x}\n", .{ d.stop, d.kt, T.cpu.icount, T.regs.pc, T.cpu.ev.addr, d.kr, R.cpu.icount, R.regs.pc, R.cpu.ev.addr });
    for (0..31) |k| if (T.regs.x[k] != R.regs.x[k]) print("  x{d}: JIT {x:0>16}, interpreter {x:0>16}\n", .{ k, T.regs.x[k], R.regs.x[k] });
    for (0..32) |k| if (T.regs.v[k] != R.regs.v[k]) print("  v{d}: JIT {x:0>32}, interpreter {x:0>32}\n", .{ k, T.regs.v[k], R.regs.v[k] });
    inline for (.{ "sp", "nzcv", "fpcr", "fpsr", "tpidr_el0" }) |n| if (@field(T.regs, n) != @field(R.regs, n))
        print("  {s}: JIT {x}, interpreter {x}\n", .{ n, @field(T.regs, n), @field(R.regs, n) });
    if (monitorDiffers()) print("  monitor: JIT {x} ({d} bytes, {x}), interpreter {x} ({d} bytes, {x})\n", .{
        T.cpu.priv.hart.resv, T.cpu.priv.a64.excl_size, T.cpu.priv.hart.resv_val, R.cpu.priv.hart.resv, R.cpu.priv.a64.excl_size, R.cpu.priv.hart.resv_val,
    });
    var shown: usize = 0;
    for (0..npages) |k| for (ms[0].bytes(page_pa[0][k]), ms[1].bytes(page_pa[1][k]), 0..) |a, b, q| if (a != b and shown < 16) {
        shown += 1;
        print("  memory {x}: JIT {x:0>2}, interpreter {x:0>2}\n", .{ (if (k == 4) ro_va else data_va + k * 4096) + q, a, b });
    };
    print("END\n", .{});
}

// ---- entry points --------------------------------------------------------------

/// A fixed program (the driver's --words): fz_run then only varies the state.
var fixed: Prog = .{};
export fn fz_word(w: u32) void {
    fixed.w[fixed.n] = w;
    fixed.form[fixed.n] = formOf(w);
    fixed.n += 1;
}

/// Cases from..to of `seed`. Stops after a mismatch (reported); returns the
/// next case to run.
export fn fz_run(seed: u64, from: u64, to: u64) u64 {
    cur_seed = seed;
    const j = &ms[0].cpu.priv.jit;
    j.compiles = 0;
    j.entries = 0;
    j.handbacks = 0;
    j.fails = 0;
    defer {
        totals.compiles += j.compiles;
        totals.entries += j.entries;
        totals.handbacks += j.handbacks;
        totals.fails += j.fails;
    }
    var k = from;
    while (k < to) : (k += 1) {
        var prng = std.Random.DefaultPrng.init(seed *% 0x9e37_79b9_7f4a_7c15 +% k);
        const r = prng.random();
        cur_case = k;
        cur = if (fixed.n > 0) fixed else program(r);
        load(&cur);
        var ready = false; // cur_state is one that loops
        if (hot > 0 and !chance(r, 20)) search: for (0..20) |_| { // the rest: loops that end early, by a fault or a moving base
            for (0..10) |_| {
                state(r, &cur_state);
                ready = loops(&cur_state);
                if (ready) break :search;
            }
            if (fixed.n > 0) break;
            cur = program(r);
            load(&cur);
        };
        totals.cases += 1;
        for (cur.w[0..cur.n], cur.form[0..cur.n]) |w, f| if (f < nforms) {
            reached[f] += 1;
            if (ownCode(w)) inlined[f] += 1;
        };
        hashes[@intCast(k & 255)] = 0;
        const warm: usize = if (hot > 0 and cur.loop) 1 else 0;
        if (hot > 0) j.grow_threshold = if (r.boolean()) 16 else 32768; // blocks join regions early, or as shipped
        for (0..warm + states) |n| {
            if (n > 0 or !ready) state(r, &cur_state);
            if (n < warm) cur_state.regs.x[28] = hot;
            if (!runState(&cur, &cur_state, true).bad) continue;
            totals.mismatches += 1;
            var p = cur;
            var s = cur_state;
            var alone = fails(&p, &s);
            if (!alone and s.tlb == 1) { // what the run before left in the TLBs: try all of it
                s.tlb = 2;
                alone = fails(&p, &s);
                if (!alone) s.tlb = 1;
            }
            if (alone) reduce(&p, &s);
            report(&p, &s, alone);
            return k + 1;
        }
    }
    return k;
}

/// The words of one case, without running it.
export fn fz_show(seed: u64, k: u64) void {
    var prng = std.Random.DefaultPrng.init(seed *% 0x9e37_79b9_7f4a_7c15 +% k);
    cur = if (fixed.n > 0) fixed else program(prng.random());
    cur_seed = seed;
    cur_case = k;
    showProgram("CASE");
}

/// After a trap in compiled code: what was running (a fresh instance is needed).
export fn fz_trapped() void {
    showProgram("TRAP");
}
fn showProgram(comptime what: []const u8) void {
    print(what ++ " seed {d} case {d}\n  words", .{ cur_seed, cur_case });
    for (cur.w[0..cur.n]) |w| print(" {x:0>8}", .{w});
    print("\n  forms", .{});
    for (cur.form[0..cur.n]) |f| print(" {d}", .{f});
    print("\nEND\n", .{});
}
