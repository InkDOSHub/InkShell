// Sum 1..N with the sum and the counter kept in memory (aarch64 twin of x86jit/tests/sum_mem.s).
// Same memory traffic per iteration as the x86 loop (4 loads, 2 stores); load/store ISA = 10 instructions per iteration.
    .text
    .globl _start
_start:
    adr     x3, vars
    str     xzr, [x3]           // sum
    mov     x1, #1
    str     x1, [x3, #8]        // counter
    ldr     x2, =N
loop:
    ldr     x1, [x3, #8]        // mov rcx, [rbx+8]
    ldr     x0, [x3]            // add [rbx], rcx
    add     x0, x0, x1
    str     x0, [x3]
    ldr     x4, [x3, #8]        // inc qword [rbx+8]
    add     x4, x4, #1
    str     x4, [x3, #8]
    ldr     x4, [x3, #8]        // cmp [rbx+8], rdx
    cmp     x4, x2
    b.le    loop
    ldr     x0, [x3]
    bl      print_u64
    mov     x0, #0
    mov     x8, #93
    svc     #0
    .ltorg
    .include "print.inc"
    .data
    .balign 8
vars: .skip 16
