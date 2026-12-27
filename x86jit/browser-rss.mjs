// X86-START-MEM: peak resident memory of the browser's page processes during a test, read from /proc (Linux only;
// elsewhere every number is null). x86jit runs in a Worker inside the page's process (Chromium: --type=renderer,
// WebKit: WebKitWebProcess), so this shows what the JIT's wasm compiles cost there. Report only, for the summaries.
// usage: const s = startRss(); s.mark(); ... s.since() (peak MB since mark); s.peak() (whole run); s.stop()
import fs from 'node:fs';

const PAGE = /--type=renderer|WebKitWebProcess|WebContent/;

// the largest RSS (MB) of one page process right now; one process per page in these tests
function pageRss() {
  let best = 0;
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      if (!PAGE.test(fs.readFileSync(`/proc/${d}/cmdline`, 'utf8'))) continue;
      const kb = fs.readFileSync(`/proc/${d}/status`, 'utf8').match(/VmRSS:\s+(\d+)/);
      if (kb) best = Math.max(best, Math.round(+kb[1] / 1024));
    } catch {
      // the process ended between readdir and read
    }
  }
  return best;
}

export function startRss(everyMs = 100) {
  if (!fs.existsSync('/proc/self/status')) return { mark() {}, since: () => null, peak: () => null, stop() {} };
  let all = 0,
    part = 0;
  const iv = setInterval(() => {
    const r = pageRss();
    if (r > all) all = r;
    if (r > part) part = r;
  }, everyMs);
  iv.unref();
  return {
    mark() {
      part = pageRss();
    },
    since: () => part,
    peak: () => all,
    stop: () => clearInterval(iv),
  };
}
