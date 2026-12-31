# Next step (31/12, manager G)

- X86-LSE2: build run 53008219704 (branch claude/jit2-lse2-1798715862, fe08a060) running. When done: hello64 default FEX (TSO on) WebKit + Chromium, 2-core ua stress, WebKit A/B (ab1: 6 complete rounds). Then a ready PR.
- SMP-COST: cause of +0.3 GB WebKit PSS and +10-12% single-task (CI-WebKit) at 4 CPUs. Handoff from the cores agent goes to its branch/PR.
- GitHub cleanup per owner reboot items 10-16 (tag jit1-reference at e2813f77 first).
- Then: multi-core > hello64/hello32 in Wine > DX9 > DX11 > DX12.
