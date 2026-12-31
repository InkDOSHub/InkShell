# Manager scratchpad archive (31/12)

Owner workflow reboot, item A1: everything that lived only in the manager session's scratchpad.
Scripts, notes, PR comment drafts and small result logs (< 30 KB). Repo checkouts, binaries and big logs are left out.

Key tools:
- `scratch/merge-gate.mjs PR` (run in a main checkout): checks Linux test + TIDY at the exact PR head, prints `=== SUMMARY ===`.
- `scratch/mt/mgr.sh PR HEADPREFIX "note" "title"`: appends the manager check + owner quotes to `cPR.md`, posts it, squash-merges with the full SHA.
- `scratch/fex/`: Wine + FEX page-test notes (trim list of the 880 MB Wine trim).
- `scratch/lse/`: X86-LSE2 probes and notes.

Next step (31/12): see NEXT.md.
