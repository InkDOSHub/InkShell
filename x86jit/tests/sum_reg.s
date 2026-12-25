# Sum 1..N with the sum in a register.
    .intel_syntax noprefix
    .text
    .globl _start
_start:
    xor eax, eax
    mov ecx, 1
    mov rdx, N
loop:
    add rax, rcx
    inc rcx
    cmp rcx, rdx
    jle loop
    call print_u64
    xor edi, edi
    mov eax, 60             # exit
    syscall
    .include "print.inc"
