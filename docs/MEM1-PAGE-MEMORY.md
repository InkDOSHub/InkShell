# MEM1: where the WebKit page memory goes

Status: test written, first CI round pending. This note is filled with the measured numbers after the run.

Test: `tests/mem1-page-memory.mjs` (job `mem1-page-memory.yml`, WebKit, 1 rep). Same launch as S3 (`?engine=unkernel&mem=384`, kernel in a Worker, zram + OPFS swap disk).
Sequence: boot, 10 s idle, `apk add python3` (WASM catalog), ~60 MB public `wget`, `apk add --native nodejs`, rest 20 s, `memtest 512M`, rest 15 s.
A host sampler takes total PSS of all browser processes every 2 s, and the web process by mapping kind (guest wasm Memory, JIT code, other anonymous, files).
