# SEO Issue Scanner

A production-grade SEO crawler. Point it at any site and it renders every page in
a **real headless browser** (so JavaScript/SPA sites are analyzed accurately),
follows internal links, and reports on-page and site-level SEO issues in real time.

Built with Next.js (App Router) + Playwright, deployable to Vercel.

## Why headless rendering

Most quick SEO scanners read raw HTML. For a modern client-rendered app that HTML
is an empty shell, so they report a page as "missing everything." This tool runs
each URL through headless Chromium and analyzes the **post-JavaScript DOM**, which
is what Google actually indexes.

## What it checks

**Per page** (DOM + HTTP headers)
- `<title>` — presence, length, duplicates
- Meta description — presence, length, duplicates
- Headings — missing/multiple `<h1>`, skipped levels
- Images missing `alt`
- Canonical — presence, validity, relative-vs-absolute, duplicates
- `noindex` / `nofollow` via **meta tag AND `X-Robots-Tag` header**
- Viewport, `<html lang>`, charset (**meta or `Content-Type` header**)
- Open Graph + Twitter Card tags
- JSON-LD structured data — presence **and valid JSON**
- `hreflang` validity
- Thin content (word count)
- Mixed content (insecure resources on HTTPS pages)
- Redirect chains, HTTP 4xx/5xx, slow renders, insecure HTTP

**Site-wide**
- `robots.txt` — presence, sitemap refs, real Allow/Disallow **obedience** during crawl, "disallow all" detection
- XML sitemap — presence, URL count, used to **seed** the crawl (finds orphan pages)
- Duplicate `<title>` / meta description **across pages**
- Broken internal links (bounded HEAD/GET check)
- HTTPS

Each scan yields a 0–100 health score weighted by issue severity.

## Production hardening

- **SSRF protection** — every fetched URL (and every redirect hop and browser
  subrequest) is validated: http(s) only, standard ports only, and the host must
  resolve exclusively to public IPs. Private/loopback/link-local/CGNAT ranges and
  cloud-metadata endpoints (`169.254.169.254`) are blocked. See `lib/seo/guard.ts`.
  *Residual DNS-rebinding risk should be closed at the network egress layer.*
- **Rate limiting** — per-client token bucket + a global concurrent-scan cap
  (`lib/seo/ratelimit.ts`). For strict global limits behind multiple instances,
  back it with shared storage or put Vercel Firewall / BotID in front.
- **Resource caps** — max pages, max crawl depth, per-request timeouts, 5 MB
  response cap, bounded sitemap/broken-link work.
- **Politeness** — obeys robots.txt and `Crawl-delay`; a realistic User-Agent.
- **Robustness** — client-disconnect aborts the crawl; SSE heartbeats keep the
  stream alive; a single failed page never aborts the scan.

## Architecture

```
lib/seo/
  guard.ts       SSRF URL validation + IP-range classification
  normalize.ts   URL canonicalization for dedup
  fetcher.ts     guarded fetch (redirect re-validation, size/time caps)
  robots.ts      robots.txt parser + Allow/Disallow matcher
  browser.ts     headless Chromium launcher (local Chrome / @sparticuz on Vercel)
  render.ts      render a page + request-level SSRF interception
  checks.ts      per-page analysis (DOM + headers)
  crossPage.ts   cross-page duplicate detection
  score.ts       aggregate summary + health score
  ratelimit.ts   per-client + global limits
  crawler.ts     orchestration: pool, robots, sitemap seed, broken links, streaming
  __tests__/     36 unit tests (SSRF, normalize, robots, checks, aggregation)
app/api/scan/route.ts  hardened SSE endpoint (Node runtime, 300s)
app/page.tsx           live streaming UI
```

## Develop

```bash
npm install
npm run dev     # uses your local Google Chrome for rendering
npm test        # 36 unit tests
npm run build
```

Set `CHROME_PATH` to override the browser used locally.

## Deploy

```bash
vercel
```

`vercel.json` allocates the scan function extra memory for Chromium and a 300s
timeout. On Vercel the renderer automatically uses `@sparticuz/chromium`.
