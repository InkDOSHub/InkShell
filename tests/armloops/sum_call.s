// Sum 1..N calling a function for each step (aarch64 twin of x86jit/tests/sum_call.s). 10 instructions per iteration
// (x86: call/push/mov/add/pop/ret = stp/mov/add/ldp/ret + bl).
    .text
    .globl _start
_start:
    mov     x19, #0
    mov     x1, #1
    ldr     x2, =N
loop:
    mov     x0, x1
    bl      addit
    add     x1, x1, #1
    cmp     x1, x2
    b.le    loop
    mov     x0, x19
    bl      print_u64
    mov     x0, #0
    mov     x8, #93
    svc     #0
addit:
    stp     x29, x30, [sp, #-16]!
    mov     x29, sp
    add     x19, x19, x0
    ldp     x29, x30, [sp], #16
    ret
    .ltorg
    .include "print.inc"
