const { webkit } = await import('/opt/node-tools/node_modules/playwright/index.mjs');
const b = await webkit.launch({ env: { ...process.env, JSC_dumpOptions: '2' } });
const p = await b.newPage(); await p.goto('data:text/html,<script>new WebAssembly.Module(new Uint8Array([0,97,115,109,1,0,0,0]))</script>hi'); await p.waitForTimeout(1000); await b.close();
