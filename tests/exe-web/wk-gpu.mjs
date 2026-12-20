// Does Playwright WebKit on Linux offer WebGPU? (to reproduce Safari-only kwvk shader failures in CI). Prints === SUMMARY ===.
const pw = await import('playwright');
let r = '';
try {
  const b = await pw.webkit.launch({ headless: process.env.HEADED !== '1' });
  const p = await b.newPage();
  await p.goto('about:blank');
  r = await p.evaluate(async () => {
    if (!navigator.gpu) return 'no navigator.gpu';
    const a = await navigator.gpu.requestAdapter(); if (!a) return 'navigator.gpu but no adapter';
    const d = await a.requestDevice(); const m = d.createShaderModule({ code: '@compute @workgroup_size(1) fn main() {}' });
    const ci = await m.getCompilationInfo();
    return `adapter ok (${a.info ? a.info.vendor + ' ' + a.info.architecture : '?'}), shader messages ${ci.messages.length}`;
  });
  await b.close();
} catch (e) { r = 'error ' + String(e.message).slice(0, 200); }
console.log('=== SUMMARY ===');
console.log(`[CI-WebKit] WebGPU: ${r}`);
console.log(/adapter ok/.test(r) ? 'RESULT OK' : 'RESULT FAIL');
