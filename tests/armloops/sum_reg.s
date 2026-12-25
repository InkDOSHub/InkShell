// Sum 1..N with the sum in a register (aarch64 twin of x86jit/tests/sum_reg.s). 4 instructions per iteration.
    .text
    .globl _start
_start:
    mov     x0, #0
    mov     x1, #1
    ldr     x2, =N
loop:
    add     x0, x0, x1
    add     x1, x1, #1
    cmp     x1, x2
    b.le    loop
    bl      print_u64
    mov     x0, #0
    mov     x8, #93             // exit
    svc     #0
    .ltorg
    .include "print.inc"
