Docs only (owner 27/12): answers "what does InkShell lack to run Proton with stability, speed and Apple GPU access?" No roadmap, architecture or served-file change.

- **Measured first:** Alpine v3.23 Wine 10.19 (x86_64), `wine64 cmd /c echo`, run natively and under x86jit's Node bench (run-node). This is not the page.
  - Natively it works: 9-10 processes, 41-47 threads, ~120 MB RSS, 424 MB prefix.
  - Under run-node it stops 3 times: a `readlink` that answers the exe path for every path; no exec in run-node; then the 256 MB flat guest window against Wine's address-space reservations.
- **Graphics:** DXVK master requires Vulkan 1.3 and 51 features. kwvk is Vulkan 1.2 with 20 of them (code search), and most of the missing ones don't exist in WebGPU. WineD3D → Zink → kwvk is the path to measure.
- **Biggest risks:** address space (an architecture decision for the owner), graphics, wineserver unix-socket IPC, speed, memory, 32-bit.
- **Next measurements** (no architecture change): P1 in the page with x86run and with qemu-x86_64, the Zink GL version on kwvk, and strace of native Wine.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01Sq8Xj1CvRBMBL7WMU6g3zE
