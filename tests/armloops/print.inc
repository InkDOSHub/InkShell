// print_u64: write x0 as decimal + newline to fd 1 (runs once; not part of the timed loop).
print_u64:
    adr     x9, outbuf + 31
    mov     w10, #10
    strb    w10, [x9]
    mov     x11, #10
1:  udiv    x12, x0, x11
    msub    x13, x12, x11, x0
    add     w13, w13, #48
    sub     x9, x9, #1
    strb    w13, [x9]
    mov     x0, x12
    cbnz    x0, 1b
    adr     x10, outbuf + 32
    sub     x2, x10, x9         // length
    mov     x1, x9
    mov     x0, #1
    mov     x8, #64             // write
    svc     #0
    ret
    .data
outbuf: .skip 32
    .text
