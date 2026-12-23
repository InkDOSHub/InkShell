// The cross-origin isolation headers of the real site (https://hub.inkdos.workers.dev). A test server without them gets
// another page than visitors get: no SharedArrayBuffer, so every WebAssembly program takes the slow way through the service
// worker, and realbench takes twice as long in WebKit (34.5 s instead of 16.9 s) and six times as long in Chromium.
export const REAL_HEADERS = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'cross-origin-resource-policy': 'cross-origin',
};

/** Stops a test whose page does not have what the headers are for. */
export async function mustBeIsolated(page) {
  if (!(await page.evaluate(() => self.crossOriginIsolated))) throw new Error('the page is not cross-origin isolated');
}
