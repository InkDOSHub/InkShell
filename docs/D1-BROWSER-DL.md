# D1: download through the browser (page fetch) instead of the Wisp relay?

Item D1 (measure, 1 pt, week 5, cap 2 CI rounds). Question: guest downloads over Wisp run at ~0.5-1.3 MB/s (N1, N1b, N2: the relay
paces the stream, the page is idle ~99%). Would a plain `fetch()` in the page (or a worker) plus a hand-off of the file to the guest be much faster?

Test: `tests/d1-browser-dl.mjs` + `tests/d1-curl.sh` (`d1-browser-dl.yml`, WebKit, 1 job, 1 file of ~34 MB, 1 rep).

## Results

RESULTS_PLACEHOLDER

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
