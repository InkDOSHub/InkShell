# X86-DEVFILES: open /dev/urandom, read 16 bytes twice (they must differ), /dev/null (EOF) and /dev/zero (zeros).
# Exit 0 = all good; 1-5 = the failing step. Built and run by tests/devfiles.mjs. MIT, from the Intel SDM and the Linux man pages.
.intel_syntax noprefix
.globl _start
_start:
  mov edi, -100
  lea rsi, [rip+urnd]
  xor edx, edx
  mov eax, 257
  syscall
  mov r12, rax
  mov edi, r12d
  lea rsi, [rip+buf]
  mov edx, 16
  xor eax, eax
  syscall
  mov ebx, 1
  cmp rax, 16
  jne out
  mov edi, r12d
  lea rsi, [rip+buf+16]
  mov edx, 16
  xor eax, eax
  syscall
  mov ebx, 2
  cmp rax, 16
  jne out
  mov rax, [rip+buf]
  mov rcx, [rip+buf+8]
  xor rax, [rip+buf+16]
  xor rcx, [rip+buf+24]
  or rax, rcx
  mov ebx, 3
  jz out
  mov edi, -100
  lea rsi, [rip+null]
  xor edx, edx
  mov eax, 257
  syscall
  mov edi, eax
  lea rsi, [rip+buf]
  mov edx, 16
  xor eax, eax
  syscall
  mov ebx, 4
  test rax, rax
  jnz out
  mov edi, -100
  lea rsi, [rip+zero]
  xor edx, edx
  mov eax, 257
  syscall
  mov edi, eax
  lea rsi, [rip+buf+16]
  mov edx, 16
  xor eax, eax
  syscall
  mov ebx, 5
  cmp rax, 16
  jne out
  mov rax, [rip+buf+16]
  or rax, [rip+buf+24]
  jnz out
  xor ebx, ebx
out:
  mov edi, ebx
  mov eax, 60
  syscall
urnd: .asciz "/dev/urandom"
null: .asciz "/dev/null"
zero: .asciz "/dev/zero"
.bss
buf: .zero 32
