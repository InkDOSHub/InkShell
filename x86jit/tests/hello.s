# X86-M3 smallest proof: write a line, then the current directory (getcwd: the guest Linux's when run
# through the inkwasi stub), then exit 0. Static, no libc; only M1 instructions.
    .intel_syntax noprefix
    .globl _start
    .text
_start:
    mov eax, 1              # write(1, msg, len)
    mov edi, 1
    lea rsi, [rip + msg]
    mov edx, 32             # length of msg
    syscall
    mov eax, 79             # getcwd(buf, 256) -> length with the NUL
    lea rdi, [rip + buf]
    mov esi, 256
    syscall
    test rax, rax
    js 1f
    lea rdx, [rax - 1]      # write(1, buf, len - 1)
    lea rsi, [rip + buf]
    mov byte ptr [rsi + rdx], 10   # the NUL becomes a newline: write len bytes
    lea rdx, [rax]
    mov eax, 1
    mov edi, 1
    syscall
1:  mov eax, 231            # exit_group(0)
    xor edi, edi
    syscall
    .data
msg: .ascii "hello from x86-64 (x86jit)\ncwd: "
    .bss
buf: .zero 256
