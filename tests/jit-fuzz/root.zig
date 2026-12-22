// SPDX-License-Identifier: GPL-2.0-or-later
//! wasm64 root of the JIT fuzzer (InkShell tests/jit-fuzz; run.sh copies it to src/fuzz_a64.zig).
const std = @import("std");
extern "env" fn host_write(fd: i32, ptr: [*]const u8, len: usize) void;

pub const panic = std.debug.FullPanic(struct {
    fn f(msg: []const u8, _: ?usize) noreturn {
        host_write(2, "panic: ", 7);
        host_write(2, msg.ptr, msg.len);
        host_write(2, "\n", 1);
        @trap();
    }
}.f);

comptime {
    _ = @import("a64/jit/fuzz.zig");
}
