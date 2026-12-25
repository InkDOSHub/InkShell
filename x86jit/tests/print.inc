# print_u64: write rax as decimal + newline to fd 1.
# Uses only the M1 instruction list (no div/mul): subtract powers of ten.
print_u64:
    push rbx
    push r12
    lea rsi, [rip + outbuf]
    lea r8, [rip + pow10]
    xor r9d, r9d            # 1 once a non-zero digit was written
    mov r10d, 20            # digits to try
1:  mov r11, [r8]
    mov edi, 48             # '0'
2:  cmp rax, r11
    jb 3f
    sub rax, r11
    inc edi
    jmp 2b
3:  cmp edi, 48
    jne 4f
    test r9d, r9d
    jnz 4f
    cmp r10d, 1             # always print the last digit
    jne 5f
4:  mov [rsi], dil
    inc rsi
    mov r9d, 1
5:  add r8, 8
    dec r10d
    jnz 1b
    mov byte ptr [rsi], 10
    inc rsi
    mov rdx, rsi
    lea rsi, [rip + outbuf]
    sub rdx, rsi            # length
    mov edi, 1
    mov eax, 1              # write
    syscall
    pop r12
    pop rbx
    ret

    .section .rodata
    .balign 8
pow10:
    .quad 10000000000000000000, 1000000000000000000, 100000000000000000
    .quad 10000000000000000, 1000000000000000, 100000000000000, 10000000000000
    .quad 1000000000000, 100000000000, 10000000000, 1000000000, 100000000
    .quad 10000000, 1000000, 100000, 10000, 1000, 100, 10, 1
    .section .bss
outbuf: .skip 32
    .text
