import type { Browser } from "playwright-core";
import { analyzePage } from "./checks";
import { launchBrowser } from "./browser";
import { renderPage, RenderError } from "./render";
import { safeFetch, FetchError, USER_AGENT } from "./fetcher";
import { guardUrl, SsrfError } from "./guard";
import { parseRobots, robotsMatcher, type RobotsMatcher } from "./robots";
import { normalizeUrl, isSameOrigin } from "./normalize";
import { crossPageIssues } from "./crossPage";
import { computeSummary } from "./score";
import type { PageResult, ScanEvent, ScanResult, SiteIssue } from "./types";

export interface CrawlOptions {
  startUrl: string;
  maxPages: number;
  maxDepth: number;
  concurrency: number;
}

const CRAWL_DELAY_CAP_MS = 2000;
const SITEMAP_CHILD_CAP = 5;
const SITEMAP_URL_CAP = 500;
const BROKEN_LINK_CAP = 40;

type Emit = (event: ScanEvent) => void;

export async function crawl(opts: CrawlOptions, emit: Emit, signal?: AbortSignal): Promise<void> {
  // 1. Validate + normalize the seed URL (SSRF guard).
  let origin: string;
  let start: string;
  try {
    const guarded = await guardUrl(opts.startUrl);
    origin = guarded.url.origin;
    start = normalizeUrl(guarded.url.toString())!;
  } catch (err) {
    const code = err instanceof SsrfError ? err.code : "INVALID_URL";
    emit({ type: "error", message: err instanceof Error ? err.message : "Invalid URL", code });
    return;
  }

  const startedAt = new Date().toISOString();
  emit({ type: "start", startUrl: start, origin, startedAt });

  // 2. robots.txt + sitemap (site-level checks).
  const siteIssues: SiteIssue[] = [];
  const { matcher, robotsFound, sitemaps, blocksAll } = await loadRobots(origin, signal);
  if (!robotsFound) {
    siteIssues.push({ rule: "robots-missing", severity: "warning", message: "No robots.txt found", url: `${origin}/robots.txt` });
  } else if (blocksAll) {
    siteIssues.push({ rule: "robots-blocks-all", severity: "critical", message: "robots.txt disallows all crawling", url: `${origin}/robots.txt` });
  }

  const sitemapCandidate = sitemaps[0] ?? `${origin}/sitemap.xml`;
  const sitemapData = await loadSitemap(sitemapCandidate, signal);
  const robotsInfo: ScanResult["robotsTxt"] = { found: robotsFound, sitemaps, blocksAll };
  const sitemapInfo: ScanResult["sitemap"] = sitemapData.found
    ? { found: true, url: sitemapCandidate, urlCount: sitemapData.count }
    : { found: false };
  if (!sitemapData.found) {
    siteIssues.push({ rule: "sitemap-missing", severity: "warning", message: "No XML sitemap found", url: sitemapCandidate });
  }
  emit({ type: "site", robotsTxt: robotsInfo, sitemap: sitemapInfo, siteIssues: [...siteIssues] });

  // 3. Launch the browser.
  let browser: Browser;
  try {
    browser = await launchBrowser();
  } catch (err) {
    emit({ type: "error", message: `Could not start the rendering browser: ${err instanceof Error ? err.message : String(err)}`, code: "BROWSER_LAUNCH_FAILED" });
    return;
  }

  const pages: PageResult[] = [];
  const seen = new Set<string>();
  const discoveredInternal = new Set<string>();
  let truncated = false;

  try {
    // 4. Seed queue: start URL + same-origin, allowed sitemap URLs.
    const queue: { url: string; depth: number }[] = [];
    const enqueue = (url: string, depth: number) => {
      if (seen.has(url)) return;
      if (!isSameOrigin(url, origin)) return;
      if (!matcher.isAllowed(new URL(url).pathname)) return;
      if (seen.size >= opts.maxPages * 10) return;
      seen.add(url);
      queue.push({ url, depth });
    };
    enqueue(start, 0);
    for (const u of sitemapData.urls) {
      if (pages.length + queue.length >= opts.maxPages) break;
      enqueue(u, 1);
    }

    // crawl-delay forces single-file, polite crawling.
    const delayMs = matcher.crawlDelay ? Math.min(matcher.crawlDelay * 1000, CRAWL_DELAY_CAP_MS) : 0;
    const concurrency = delayMs > 0 ? 1 : Math.max(1, opts.concurrency);

    let active = 0;
    // Hard cap on STARTED renders (counts in-flight, not just completed) so
    // concurrent workers cannot overshoot maxPages.
    let started = 0;
    const worker = async () => {
      while (!signal?.aborted) {
        if (started >= opts.maxPages) {
          if (queue.length > 0) truncated = true;
          return;
        }
        const item = queue.shift();
        if (!item) {
          if (active === 0) return;
          await sleep(25);
          continue;
        }
        started++;
        active++;
        try {
          const page = await scanOne(browser, item.url, item.depth, origin, signal);
          pages.push(page);
          discoveredInternal.add(page.finalUrl);
          if (item.depth < opts.maxDepth && !page.error) {
            for (const link of page._links ?? []) {
              discoveredInternal.add(link);
              if (pages.length + queue.length < opts.maxPages) enqueue(link, item.depth + 1);
            }
          }
          const clean: PageResult = { ...page };
          delete (clean as PageResult & { _links?: string[] })._links;
          emit({ type: "page", page: clean, queued: queue.length, done: pages.length });
          if (delayMs > 0) await sleep(delayMs);
        } catch (err) {
          // Defensive: scanOne handles its own errors, but never let a worker die.
          void err;
        } finally {
          active--;
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    if (signal?.aborted) {
      emit({ type: "error", message: "Scan cancelled", code: "ABORTED" });
      return;
    }

    // 5. Bounded broken-link check on discovered-but-uncrawled internal links.
    const crawledUrls = new Set(pages.map((p) => p.url));
    const brokenCandidates = [...discoveredInternal].filter((u) => !crawledUrls.has(u)).slice(0, BROKEN_LINK_CAP);
    const brokenIssues = await checkBrokenLinks(brokenCandidates, signal);
    siteIssues.push(...brokenIssues);

    // 6. Cross-page duplicates.
    siteIssues.push(...crossPageIssues(pages));

    const result: ScanResult = {
      startUrl: start,
      origin,
      robotsTxt: robotsInfo,
      sitemap: sitemapInfo,
      pages,
      siteIssues,
      summary: computeSummary(pages, siteIssues),
      startedAt,
      finishedAt: new Date().toISOString(),
      truncated,
    };
    emit({ type: "done", result });
  } finally {
    await browser.close().catch(() => {});
  }
}

/** PageResult plus transient discovered links (stripped before emit). */
type InternalPageResult = PageResult & { _links?: string[] };

async function scanOne(
  browser: Browser,
  url: string,
  depth: number,
  origin: string,
  signal?: AbortSignal
): Promise<InternalPageResult> {
  try {
    const r = await renderPage(browser, url, signal);
    const analysis = analyzePage({
      html: r.html,
      finalUrl: r.finalUrl,
      origin,
      status: r.status,
      loadMs: r.loadMs,
      redirectHops: r.redirectChain.length,
      headers: r.headers,
    });
    return {
      url,
      finalUrl: r.finalUrl,
      status: r.status,
      redirectChain: r.redirectChain,
      loadMs: r.loadMs,
      bytes: r.bytes,
      rendered: true,
      depth,
      title: analysis.title,
      metaDescription: analysis.metaDescription,
      wordCount: analysis.wordCount,
      issues: analysis.issues,
      _links: analysis.links,
    };
  } catch (err) {
    const message = err instanceof RenderError ? err.message : err instanceof Error ? err.message : String(err);
    const code = err instanceof RenderError ? err.code : "RENDER_FAILED";
    return {
      url,
      finalUrl: url,
      status: 0,
      redirectChain: [],
      loadMs: 0,
      bytes: 0,
      rendered: false,
      depth,
      issues: [{ rule: "fetch-failed", severity: "critical", message: "Could not load page", detail: `${code}: ${message}` }],
      error: message,
    };
  }
}

async function loadRobots(origin: string, signal?: AbortSignal): Promise<{
  matcher: RobotsMatcher;
  robotsFound: boolean;
  sitemaps: string[];
  blocksAll: boolean;
}> {
  try {
    const res = await safeFetch(`${origin}/robots.txt`, { timeoutMs: 10000, signal });
    if (res.status >= 400 || !res.body.trim()) {
      return { matcher: emptyMatcher(), robotsFound: false, sitemaps: [], blocksAll: false };
    }
    const parsed = parseRobots(res.body);
    const matcher = robotsMatcher(parsed, USER_AGENT);
    return { matcher, robotsFound: true, sitemaps: parsed.sitemaps, blocksAll: !matcher.isAllowed("/") };
  } catch {
    return { matcher: emptyMatcher(), robotsFound: false, sitemaps: [], blocksAll: false };
  }
}

function emptyMatcher(): RobotsMatcher {
  return { isAllowed: () => true, sitemaps: [] };
}

async function loadSitemap(url: string, signal?: AbortSignal): Promise<{ found: boolean; count: number; urls: string[] }> {
  try {
    const res = await safeFetch(url, { timeoutMs: 10000, signal });
    if (res.status >= 400 || !/<(urlset|sitemapindex)/i.test(res.body)) return { found: false, count: 0, urls: [] };

    const locs = extractLocs(res.body);
    if (/<sitemapindex/i.test(res.body)) {
      // Sitemap index: fetch a bounded number of child sitemaps for their URLs.
      const urls: string[] = [];
      for (const child of locs.slice(0, SITEMAP_CHILD_CAP)) {
        if (signal?.aborted) break;
        try {
          const childRes = await safeFetch(child, { timeoutMs: 10000, signal });
          urls.push(...extractLocs(childRes.body));
        } catch {
          /* skip unreachable child sitemap */
        }
        if (urls.length >= SITEMAP_URL_CAP) break;
      }
      return { found: true, count: urls.length, urls: dedupeNormalize(urls) };
    }
    return { found: true, count: locs.length, urls: dedupeNormalize(locs) };
  } catch {
    return { found: false, count: 0, urls: [] };
  }
}

function extractLocs(xml: string): string[] {
  const out: string[] = [];
  const re = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) && out.length < SITEMAP_URL_CAP) {
    out.push(m[1].replace(/&amp;/g, "&").trim());
  }
  return out;
}

function dedupeNormalize(urls: string[]): string[] {
  const set = new Set<string>();
  for (const u of urls) {
    const n = normalizeUrl(u);
    if (n) set.add(n);
  }
  return [...set];
}

async function checkBrokenLinks(urls: string[], signal?: AbortSignal): Promise<SiteIssue[]> {
  const issues: SiteIssue[] = [];
  const concurrency = 6;
  let idx = 0;
  const worker = async () => {
    while (idx < urls.length && !signal?.aborted) {
      const url = urls[idx++];
      try {
        let res = await safeFetch(url, { method: "HEAD", timeoutMs: 8000, signal });
        // Some servers reject HEAD; retry with a bodyless GET before judging.
        if (res.status === 405 || res.status === 501) {
          res = await safeFetch(url, { method: "GET", readBody: false, timeoutMs: 8000, signal });
        }
        if (res.status >= 400) {
          issues.push({ rule: "broken-link", severity: "warning", message: `Broken internal link (HTTP ${res.status})`, url });
        }
      } catch (err) {
        if (err instanceof FetchError && (err.code === "ABORTED" || signal?.aborted)) return;
        issues.push({ rule: "broken-link", severity: "warning", message: "Broken internal link (request failed)", url });
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return issues;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
