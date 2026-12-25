# Sum 1..N calling a function for each step.
    .intel_syntax noprefix
    .text
    .globl _start
_start:
    xor eax, eax
    mov ecx, 1
    mov rdx, N
loop:
    mov rdi, rcx
    call addit
    inc rcx
    cmp rcx, rdx
    jle loop
    call print_u64
    xor edi, edi
    mov eax, 60
    syscall
addit:
    push rbp
    mov rbp, rsp
    add rax, rdi
    pop rbp
    ret
    .include "print.inc"
