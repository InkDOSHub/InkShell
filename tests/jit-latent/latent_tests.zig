// SPDX-License-Identifier: GPL-2.0-or-later
//! JIT-LATENT: the three latent items of docs/JIT-REVIEW.md as kwemu tests
//! (tests/jit-latent/run.sh copies this file to src/a64/jit/ and runs it as
//! wasm64 with the eager JIT host, and natively).
//!   1 plan:  a loop hoists an address check only if no op of the loop
//!            writes the base (mem.zig `max_plan_ops` against `max_block`)
//!   2 drop:  the interpreter calls whose return value compiled code drops
//!            (`fpSlow`, `vecFpSlow`) always return 0
//!   3 lanes: every FP/AdvSIMD data word leaves the whole of Vd as the
//!            interpreter does (`setVq` against `setFpRes`)

const std = @import("std");
const t = std.testing;
const c = @import("../common.zig");
const ops = @import("../ops.zig");
const jc = @import("../../emu/jitcore.zig");
const mach = @import("../machine.zig");
const tier = @import("../tier.zig");
const opexec = @import("../opexec.zig");
const generic = @import("generic.zig");
const vec = @import("vec.zig");
const Machine = mach.Machine;

const svc = mach.svc0;
const nop: u32 = 0xd503_201f;
const code_va: u64 = 0x10000;
const data_va: u64 = 0x40000;

fn cbnz(rt: u32, from: u64, to: u64) u32 {
    return 0xb500_0000 | (((@as(u32, @truncate((to -% from) >> 2))) & 0x7ffff) << 5) | rt;
}
fn addImm(d: u32, n: u32, imm: u32) u32 {
    return 0x9100_0000 | (imm << 10) | (n << 5) | d;
}
fn subImm(d: u32, n: u32, imm: u32) u32 {
    return 0xd100_0000 | (imm << 10) | (n << 5) | d;
}

/// The loop `words` (then SVC) with x0 = data_va and x2 = passes, compiled
/// and on the reference: event, icount, x0..x8 and the data pages.
fn loopCompare(words: []const u32, passes: u64) !void {
    var ms: [2]Machine = .{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
    defer for (&ms) |*m| m.deinit();
    const pages = 4;
    for (&ms) |*m| {
        m.mapData(data_va, pages);
        for (0..pages) |p| for (m.at(data_va + p * 4096)[0..4096], 0..) |*b, i| {
            b.* = @truncate(i *% 7 +% p *% 41 +% 3);
        };
        m.code(code_va, words);
        m.regs.x[0] = data_va;
        m.regs.x[2] = passes;
    }
    const kr = ms[1].runRef(100_000);
    const kt = ms[0].run(100_000);
    try t.expectEqual(kr, kt);
    try t.expectEqual(ms[1].cpu.icount, ms[0].cpu.icount);
    for (0..9) |i| if (ms[1].regs.x[i] != ms[0].regs.x[i]) {
        std.debug.print("latent plan: {d} words, x{d} 0x{x}, reference 0x{x}\n", .{ words.len, i, ms[0].regs.x[i], ms[1].regs.x[i] });
        return error.TestUnexpectedResult;
    };
    for (0..pages) |p| try t.expectEqualSlices(u8, ms[1].at(data_va + p * 4096)[0..4096], ms[0].at(data_va + p * 4096)[0..4096]);
    if (jc.enabled) try t.expect(ms[0].cpu.priv.jit.compiles >= 1);
}

// ---- 1: max_plan_ops ------------------------------------------------------------

test "a64 jit latent plan: a self-loop's base written at any op is not hoisted" {
    // ldr x1, [x0]; add x3, x3, x1; str x3, [x0, #8]; nop...; add x0, x0, #1024
    // at op `w`; sub x2; cbnz x2. A hoisted check would keep the first page.
    var n: usize = 6;
    while (n <= tier.max_block) : (n += 1) {
        var w: usize = 3;
        while (w <= n - 3) : (w += 1) {
            if (w > 5 and w < n - 5 and w % 9 != 0) continue; // a sample in the middle
            var prog: [tier.max_block + 1]u32 = @splat(nop);
            prog[0] = 0xf940_0001; // ldr x1, [x0]
            prog[1] = 0x8b01_0063; // add x3, x3, x1
            prog[2] = 0xf900_0403; // str x3, [x0, #8]
            prog[w] = addImm(0, 0, 1024);
            prog[n - 2] = subImm(2, 2, 1);
            prog[n - 1] = cbnz(2, code_va + 4 * (n - 1), code_va);
            prog[n] = svc;
            try loopCompare(prog[0 .. n + 1], 15);
        }
    }
}

test "a64 jit latent plan: a self-loop of max_block instructions and a goto" {
    // The longest op list a self-loop can have: max_block instructions that
    // fall through to the block's own start, so a goto to it is op max_block.
    // The block starts at P; its first word jumps back to `top`, P - 4 *
    // (max_block - 1) (not a page's first word: a block ends before one).
    const back = tier.max_block - 1;
    const top = code_va + 0x100;
    const p = top + 4 * back;
    var prog: [tier.max_block + 1]u32 = @splat(nop);
    prog[0] = 0xf940_0001; // ldr x1, [x0]
    prog[1] = 0x8b01_0063; // add x3, x3, x1
    prog[2] = subImm(2, 2, 1);
    prog[3] = 0xb400_0002 | ((@as(u32, back + 1 - 3)) << 5); // cbz x2, the svc
    prog[back - 1] = addImm(0, 0, 1024); // the base, in the last instruction before P
    prog[back] = 0x1400_0000 | ((0 -% @as(u32, back)) & 0x3ff_ffff); // P: b top
    prog[back + 1] = svc;
    var ms: [2]Machine = .{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
    defer for (&ms) |*m| m.deinit();
    for (&ms) |*m| {
        m.mapData(data_va, 4);
        for (0..4) |q| for (m.at(data_va + q * 4096)[0..4096], 0..) |*b, i| {
            b.* = @truncate(i *% 7 +% q *% 41 +% 3);
        };
        m.code(code_va, &(@as([0x40]u32, @splat(nop)) ++ prog));
        m.regs.pc = p;
        m.regs.x[0] = data_va;
        m.regs.x[2] = 15;
    }
    try t.expectEqual(ms[1].runRef(100_000), ms[0].run(100_000));
    try t.expectEqualSlices(u64, ms[1].regs.x[0..5], ms[0].regs.x[0..5]);
    // It is that shape: a block at P whose last op is a goto to P.
    var longest: usize = 0;
    for (&ms[0].cpu.priv.blocks) |*b| {
        if (b.pc != p) continue;
        const o = ms[0].cpu.opArena(ops.Op)[ms[0].cpu.opIndex(b.op)..][0..b.n];
        if (o[o.len - 1].h == .goto and o[o.len - 1].imm == p) longest = o.len;
    }
    try t.expectEqual(@as(usize, tier.max_block + 1), longest);
}

// ---- 2: the dropped return value --------------------------------------------------

/// Top 22 bits of a word (Rn = 1, Rd = 2 below them), over every top byte
/// of the scalar FP and AdvSIMD data-processing groups.
const tops = [_]u8{ 0x0e, 0x2e, 0x4e, 0x6e, 0x0f, 0x2f, 0x4f, 0x6f, 0x5e, 0x7e, 0x5f, 0x7f, 0x1e, 0x9e, 0x1f };

const edges = [_]u64{
    0,                     0x8000_0000_0000_0000, 0x3ff0_0000_0000_0000, 0x7ff0_0000_0000_0000, 0x7ff0_0000_0000_0001,
    0x7ff8_0000_0000_0001, 1,                     0x000f_ffff_ffff_ffff, 0x7fef_ffff_ffff_ffff, 0x7f80_0001_7f80_0001,
    0x0000_0001_0000_0001, 0x7f7f_ffff_3f80_0000, 0xbf80_0000_ff80_0000, 0x4330_0000_0000_0001, 0x7fff_ffff_ffff_ffff,
};

fn setRegs(r: std.Random, regs: *c.Regs) void {
    for (&regs.x) |*x| x.* = if (r.boolean()) r.int(u64) else edges[r.uintLessThan(usize, edges.len)];
    for (&regs.v) |*v| {
        var h: [2]u64 = undefined;
        for (&h) |*q| q.* = switch (r.uintLessThan(u8, 4)) {
            0 => r.int(u64),
            1 => edges[r.uintLessThan(usize, edges.len)],
            // ordinary numbers: the fast paths
            2 => @bitCast((r.float(f64) - 0.5) * 1000),
            else => @bitCast([2]f32{ (r.float(f32) - 0.5) * 1000, (r.float(f32) - 0.5) * 1000 }),
        };
        v.* = @bitCast(h);
    }
}

/// Whether compiled code may reach `fpSlow` or `vecFpSlow` with `raw`.
fn dropped(raw: u32) bool {
    if (generic.decode(raw)) |f| return switch (f.kind) {
        .farith, .fsqrt, .fminmax, .fmadd, .cvtf, .cvtz, .cvta, .cvtr, .fcvt, .fcvth, .frint => true,
        else => false,
    };
    if (vec.decode(raw)) |v| return std.mem.startsWith(u8, @tagName(v.k), "fp_");
    return false;
}

test "a64 jit latent drop: the calls whose return value is dropped always return 0" {
    if (!jc.enabled) return error.SkipZigTest; // vec.decode needs the SIMD host
    var m = try Machine.init(t.allocator);
    defer m.deinit();
    var prng = std.Random.DefaultPrng.init(0xd809);
    const r = prng.random();
    // FZ, DN, RMode, and the trap enables (IOE..IDE), which a guest cannot
    // set: MSR FPCR masks them (c.FPCR_MASK).
    const fpcrs = [_]u32{ 0, c.FPCR_FZ, 1 << 25, 3 << 22, 0x9f00, 0x9f00 | c.FPCR_FZ };
    var words: usize = 0;
    var bad: usize = 0;
    for (tops) |top| for (0..1 << 14) |mid| {
        const raw = (@as(u32, top) << 24) | (@as(u32, @intCast(mid)) << 10) | (1 << 5) | 2;
        if (!dropped(raw)) continue;
        words += 1;
        for (fpcrs) |fpcr| {
            setRegs(r, &m.regs);
            m.regs.fpcr = fpcr;
            const ret = opexec.jitFp(@intFromPtr(&m.regs.x), @intFromPtr(m.cpu), raw, code_va);
            if (ret == 0) continue;
            if (bad < 10) std.debug.print("latent drop: {x:0>8} fpcr {x} returns {d}\n", .{ raw, fpcr, ret });
            bad += 1;
        }
    };
    std.debug.print("latent drop: {d} words, {d} calls, {d} not 0\n", .{ words, words * fpcrs.len, bad });
    try t.expect(words > 1000);
    try t.expectEqual(@as(usize, 0), bad);
}

// ---- 3: the lanes above a scalar result ---------------------------------------------

test "a64 jit latent lanes: every FP and AdvSIMD data word matches the interpreter in all of Vd" {
    const per = 24; // words in a program
    var ms: [2]Machine = .{ try Machine.init(t.allocator), try Machine.init(t.allocator) };
    defer for (&ms) |*m| m.deinit();
    var pa: [2]u64 = undefined;
    for (&ms, 0..) |*m, j| {
        pa[j] = m.frame();
        m.map(code_va, pa[j], 2 | 8);
    }
    var prng = std.Random.DefaultPrng.init(0x1a9e);
    const r = prng.random();
    var words: usize = 0;
    var bad: usize = 0;
    var batch: [per]u32 = undefined;
    var n: usize = 0;
    for (tops, 0..) |top, ti| for (0..1 << 14) |mid| {
        // Rn = 1, Rd = 2..: different destinations, so that no word hides
        // the one before it; sources stay V1 and Vm.
        const raw = (@as(u32, top) << 24) | (@as(u32, @intCast(mid)) << 10) | (1 << 5) | @as(u32, @intCast(2 + n));
        // Words the interpreter runs (not UNDEFINED), one call.
        setRegs(r, &ms[1].regs);
        if (opexec.jitFp(@intFromPtr(&ms[1].regs.x), @intFromPtr(ms[1].cpu), raw, code_va) == 0) {
            batch[n] = raw;
            n += 1;
            words += 1;
        }
        const last = ti == tops.len - 1 and mid == (1 << 14) - 1;
        if (n < per and !(last and n > 0)) continue;
        for (&ms, 0..) |*m, j| {
            const w = m.bytes(pa[j]);
            for (0..n) |k| std.mem.writeInt(u32, w[4 * k ..][0..4], batch[k], .little);
            std.mem.writeInt(u32, w[4 * n ..][0..4], svc, .little);
            m.cpu.resetCache();
            m.cpu.flushAll();
        }
        for (0..4) |round| {
            var regs: c.Regs = .{};
            setRegs(r, &regs);
            regs.pc = code_va;
            regs.fpsr = if (round & 1 == 0) c.FPSR_IXC else 0; // the fast paths need IXC set
            regs.fpcr = if (round == 3) c.FPCR_FZ else 0;
            for (&ms) |*m| m.regs = regs;
            const kr = ms[1].runRef(1000);
            const kt = ms[0].run(1000);
            if (kr == kt and std.mem.eql(u8, std.mem.asBytes(&ms[0].regs), std.mem.asBytes(&ms[1].regs))) continue;
            if (bad < 10) {
                std.debug.print("latent lanes: event {d}, reference {d}, round {d}\n", .{ kt, kr, round });
                for (0..32) |k| if (ms[0].regs.v[k] != ms[1].regs.v[k]) std.debug.print("  {x:0>8}: v{d} {x:0>32}, reference {x:0>32}\n", .{
                    if (k >= 2 and k - 2 < n) batch[k - 2] else 0, k, ms[0].regs.v[k], ms[1].regs.v[k],
                });
            }
            bad += 1;
        }
        n = 0;
    };
    std.debug.print("latent lanes: {d} words, {d} programs differ\n", .{ words, bad });
    try t.expect(words > 10_000);
    try t.expectEqual(@as(usize, 0), bad);
}

// ---- found on the way: a scalar path that is never reached ----------------------------

test "a64 jit latent reach: scalar FCM<cc> #0.0 words the JIT compiles" {
    // vec.zig `arith` tests the same mask twice: scalarMisc returns for it,
    // so scalarMiscFp behind it never runs and these words call the
    // interpreter. A count, not a failure: slower, not wrong (mutant 4).
    if (!jc.simd_ok) return error.SkipZigTest;
    const words = [_]u32{
        0x5ea0_c822, 0x5ee0_c822, 0x5ea0_d822, 0x5ee0_d822, 0x5ea0_e822, 0x5ee0_e822, // fcmgt, fcmeq, fcmlt s2/d2, s1/d1, #0.0
        0x7ea0_c822, 0x7ee0_c822, 0x7ea0_d822, 0x7ee0_d822, // fcmge, fcmle
    };
    var n: usize = 0;
    for (words) |w| n += @intFromBool(vec.decode(w) != null);
    std.debug.print("latent reach: scalar FCM<cc> #0.0 compiled {d} of {d}\n", .{ n, words.len });
}
