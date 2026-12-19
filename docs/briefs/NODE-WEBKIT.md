# NODE-WEBKIT: `node -e` fails in WebKit

1. **Goal**: `node` works the same in every browser (principle 1). COMPAT-SCORE 19/12: `node -e "console.log(6*7)"` OK in Chromium, FAIL in WebKit.
2. **Measure first**: run `tests/compat-score.mjs` in WebKit with only the node check and print stderr + exit code
   (`apk add nodejs` then `node -e 'console.log(42)'; echo rc=$?`). Find out which build runs (catalog wasm or `--native` aarch64)
   and where it stops (JIT, memory, a missing WASI call). Cause with data before any change.
3. **Files**: to know after the measure (likely the catalog line in `overlay/etc/inksoc/wasm-catalog` or `wasi.js`).
4. **Test**: `tests/node-webkit.mjs` (WebKit + Chromium), `=== SUMMARY ===` with both results.
5. **Done when**: `node -e` OK in WebKit and Chromium; js-jit / realbench not slower.
6. **Bumps**: depends on the cause.
