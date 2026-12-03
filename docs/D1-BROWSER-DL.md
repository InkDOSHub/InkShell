# D1: download through the browser (page fetch) instead of the Wisp relay?

Item D1 (measure, 1 pt, week 5, cap 2 CI rounds). Question: guest downloads over Wisp run at ~0.5-1.3 MB/s (N1, N1b, N2: the relay
paces the stream, the page is idle ~99%). Would a plain `fetch()` in the page (or a worker) plus a hand-off of the file to the guest be much faster?

Test: `tests/d1-browser-dl.mjs` + `tests/d1-curl.sh` (`d1-browser-dl.yml`, WebKit, 1 job, 1 file of ~34 MB, 1 rep).

## Results

Run 2 (round 2 of 2; round 1 had the same page numbers but the guest step failed: the guest `curl` is a shim without `-w`/TLS and
`apk add curl` fails). 1 rep, ~34 MB, [CI-WebKit 27.2] on a GitHub runner (datacenter network, fast CPU): the SHAPE transfers to the
iPad, not the absolute MB/s.

| path | MB/s | notes |
|---|---|---|
| page `fetch()`, clean page, stream + count | 92 (round 1: 52) | 33.7 MB PyPI wheel (scipy), 10 chunks, nothing kept |
| page `fetch()`, clean page, `arrayBuffer()` | 128 (round 1: 147) | web-process PSS **+64 MB** while the buffer is held (1.9 B/B) |
| page `fetch()`, terminal page, kernel idle | 99 (round 1: 102) | web PSS +183 MB (GC garbage of the stream chunks, not freed yet) |
| guest `wget` over Wisp, default relay | **0.58** | 25.1 MB Alpine apk over plain http, 43 s (same as N1 stage 8: 1.2, N2: 0.5) |
| guest `wget` https of the PyPI file | no result | guest has no TLS client (busybox wget, no ssl_client): killed by `timeout 60` |
| runner `curl` direct (upper bound of the network) | PyPI 67 (round 1: 217), npm 104 (157), Alpine apk 33 (29), claude.zst 152 (61) | high variance; all >= 29 MB/s |

Page fetch is ~170x faster than the guest over Wisp for the same size class (99 vs 0.58 MB/s), and ~as fast as the runner's direct curl. So the
page/browser network stack is NOT the limit; the Wisp relay pacing is (consistent with N1/N1b/N2).

What this does NOT measure (the cost of D2): getting the bytes into the guest. A `fetch` result must cross to the kernel Worker and be
written into the guest file system (the /mnt bridge, B1-B3, or a pipe into a guest process); that hand-off was not measured. Buffering a
whole file costs ~2 B of page memory per byte (+64 MB for 34 MB) on an iPad that is capped near 1 GB, so D2 must stream chunks.
Side benefit: the browser does the TLS, and the guest cannot (no TLS client), so a page-side download also makes https sources reachable.

## Recommendation

D2 is worth it, narrowly: a page-side download helper (a guest command such as `dl URL FILE` or a hook for `apk`/`npm`/`pip` mirrors) that
streams `fetch()` chunks into the guest FS, first only for the CORS-open hosts (registry.npmjs.org, files.pythonhosted.org, pypi.org),
no Cloudflare Worker needed for them. Estimated gain: large downloads from those hosts 0.5 -> several MB/s (the hand-off is the unknown;
even 10% of the raw 99 MB/s is 20x the relay), i.e. an npm/pip install of 30 MB drops from ~60 s to a few s. Estimated cost 3 pts
(bridge + chunked hand-off + 1 test); ratio roughly 2x the gain of a typical item. Alpine/Claude hosts need the pass-through Worker
(no CORS): a second step D3 (1-2 pts + the owner's Cloudflare account + abuse allowlist), only if the owner wants apk or the Claude
installer faster; apk packages are small (KB-MB), so low value there, but the 140 MB Claude binary is the big case. Prove the hand-off cost first
(first D2 commit = a measure: fetch -> guest file MB/s for 34 MB) and stop if it lands below ~3 MB/s.


## CORS (checked with `curl`, GET Range 0-0, `Origin: https://hub.inkdos.workers.dev`)

| host | `access-control-allow-origin` | page `fetch` possible? |
|---|---|---|
| registry.npmjs.org (tarballs, metadata) | `*` | yes |
| files.pythonhosted.org (wheels), pypi.org (JSON) | `*` (the file GET answers it; a HEAD does not show it) | yes |
| dl-cdn.alpinelinux.org | none | no, needs a pass-through |
| downloads.claude.ai | none | no, needs a pass-through |

## Note: Cloudflare Workers pass-through (not built, doc only)

A Worker that streams `fetch(upstream)` back to the page, with a host allowlist (`dl-cdn.alpinelinux.org`, `downloads.claude.ai`) and
`access-control-allow-origin` added. No storage, `return new Response(upstream.body, ...)` keeps it streaming.

Free plan limits (https://developers.cloudflare.com/workers/platform/limits/, https://developers.cloudflare.com/workers/platform/pricing/):
- 100,000 requests/day (reset 00:00 UTC; over the limit = Error 1027).
- 10 ms CPU per request. Streaming a body does not burn CPU (waiting on the network is not CPU time); no wall-clock limit while the client stays connected.
- 50 subrequests per invocation (each redirect hop counts). 128 MB memory per isolate, so stream, never buffer.
- No Workers limit on response body size (cache limit 512 MB on Free only matters if the Cache API is used).
- Egress: not charged on the Paid plan; the Free-plan pricing page is silent.
- ToS: the Service-Specific Terms (https://www.cloudflare.com/service-specific-terms-application-services/) say serving video and other
  large files through the CDN requires a Paid Service such as the Developer Platform, and warn about a disproportionate share of
  large files. A Worker is a Developer Platform product, so a Worker streaming big binaries is the intended-use side of that clause,
  but the Free plan text is not explicit about sustained heavy bandwidth: unclear, a risk for a public relay of 100+ MB files. The
  safe reading: fine for Alpine apk (KB-MB) and occasional installers; heavy use may need the $5/month Paid plan.
- Abuse surface: a public pass-through must keep an allowlist of hosts and paths, check `Origin`, and refuse everything else.
