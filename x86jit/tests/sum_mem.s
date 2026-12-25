# Sum 1..N with the sum and the counter kept in memory.
    .intel_syntax noprefix
    .text
    .globl _start
_start:
    lea rbx, [rip + vars]
    mov qword ptr [rbx], 0          # sum
    mov qword ptr [rbx + 8], 1      # counter
    mov rdx, N
loop:
    mov rcx, [rbx + 8]
    add [rbx], rcx
    inc qword ptr [rbx + 8]
    cmp [rbx + 8], rdx
    jle loop
    mov rax, [rip + vars]
    call print_u64
    xor edi, edi
    mov eax, 60
    syscall
    .include "print.inc"
    .section .bss
    .balign 8
vars: .skip 16
