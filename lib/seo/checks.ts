import * as cheerio from "cheerio";
import { normalizeUrl } from "./normalize";
import type { Issue } from "./types";

const TITLE_MIN = 30;
const TITLE_MAX = 60;
const DESC_MIN = 70;
const DESC_MAX = 160;
const THIN_CONTENT_WORDS = 200;

export interface PageAnalysis {
  title?: string;
  metaDescription?: string;
  canonical?: string;
  wordCount: number;
  robotsNoindex: boolean;
  robotsNofollow: boolean;
  issues: Issue[];
  /** Absolute, normalized same-origin links for the crawler to follow. */
  links: string[];
  /** All outbound absolute links (any origin) for optional broken-link checks. */
  allLinks: string[];
}

export interface CheckContext {
  html: string;
  finalUrl: string;
  origin: string;
  status: number;
  loadMs: number;
  redirectHops: number;
  /** Response headers (lowercased keys) — used for header-level SEO signals. */
  headers: Record<string, string>;
}

/**
 * Run every per-page SEO check against a rendered document. Signals are read
 * from BOTH the DOM and the HTTP response headers so that header-only
 * directives (X-Robots-Tag, Content-Type charset) are not missed.
 */
export function analyzePage(ctx: CheckContext): PageAnalysis {
  const $ = cheerio.load(ctx.html);
  const issues: Issue[] = [];
  const add = (rule: string, severity: Issue["severity"], message: string, detail?: string) =>
    issues.push({ rule, severity, message, detail });

  const header = (name: string) => ctx.headers[name.toLowerCase()] ?? "";
  const isHttps = ctx.finalUrl.startsWith("https://");

  // --- Title ---
  const titleEls = $("head title");
  const title = titleEls.first().text().trim() || undefined;
  if (!title) {
    add("title-missing", "critical", "Page is missing a <title> tag");
  } else {
    if (titleEls.length > 1) add("title-multiple", "warning", "More than one <title> tag", `${titleEls.length} found`);
    if (title.length < TITLE_MIN) add("title-short", "warning", "Title is shorter than recommended", `${title.length} chars (aim ${TITLE_MIN}–${TITLE_MAX})`);
    else if (title.length > TITLE_MAX) add("title-long", "warning", "Title may be truncated in results", `${title.length} chars (aim ${TITLE_MIN}–${TITLE_MAX})`);
  }

  // --- Meta description ---
  const descEls = $('head meta[name="description"]');
  const desc = descEls.first().attr("content")?.trim() || undefined;
  if (!desc) {
    add("desc-missing", "warning", "Page is missing a meta description");
  } else {
    if (descEls.length > 1) add("desc-multiple", "warning", "Multiple meta description tags");
    if (desc.length < DESC_MIN) add("desc-short", "notice", "Meta description is short", `${desc.length} chars (aim ${DESC_MIN}–${DESC_MAX})`);
    else if (desc.length > DESC_MAX) add("desc-long", "notice", "Meta description may be truncated", `${desc.length} chars (aim ${DESC_MIN}–${DESC_MAX})`);
  }

  // --- Headings ---
  const h1 = $("h1");
  if (h1.length === 0) add("h1-missing", "critical", "Page has no <h1> heading");
  else if (h1.length > 1) add("h1-multiple", "warning", "Multiple <h1> headings", `${h1.length} found`);

  const levels = $("h1,h2,h3,h4,h5,h6").map((_, el) => Number((el as { tagName: string }).tagName.substring(1))).get();
  for (let i = 1; i < levels.length; i++) {
    if (levels[i] - levels[i - 1] > 1) {
      add("heading-skip", "notice", "Heading levels skip a level", `h${levels[i - 1]} → h${levels[i]}`);
      break;
    }
  }

  // --- Images without alt ---
  const imgs = $("img");
  const missingAlt = imgs.filter((_, el) => $(el).attr("alt") === undefined).length; // alt="" is valid (decorative)
  if (missingAlt > 0) add("img-alt", "warning", "Images are missing alt attributes", `${missingAlt} of ${imgs.length} <img>`);

  // --- Canonical (presence + validity) ---
  const canonicalEls = $('head link[rel="canonical"]');
  let canonical: string | undefined;
  if (canonicalEls.length === 0) {
    add("canonical-missing", "notice", "No canonical link tag");
  } else {
    if (canonicalEls.length > 1) add("canonical-multiple", "warning", "Multiple canonical link tags", `${canonicalEls.length} found`);
    const href = canonicalEls.first().attr("href")?.trim();
    if (!href) {
      add("canonical-empty", "warning", "Canonical link tag has an empty href");
    } else {
      const abs = normalizeUrl(href, ctx.finalUrl);
      if (!abs) add("canonical-invalid", "warning", "Canonical href is not a valid URL", href);
      else {
        canonical = abs;
        if (href.startsWith("/") || !/^https?:\/\//i.test(href)) {
          add("canonical-relative", "notice", "Canonical URL is relative (absolute is preferred)", href);
        }
      }
    }
  }

  // --- Robots directives: meta tag AND X-Robots-Tag header ---
  const robotsMeta = $('head meta[name="robots"]').attr("content")?.toLowerCase() ?? "";
  const xRobots = header("x-robots-tag").toLowerCase();
  const robotsCombined = `${robotsMeta} ${xRobots}`;
  const robotsNoindex = robotsCombined.includes("noindex");
  const robotsNofollow = robotsCombined.includes("nofollow");
  if (robotsNoindex) {
    add("robots-noindex", "critical", "Page is set to noindex", xRobots.includes("noindex") ? `via X-Robots-Tag: ${xRobots}` : robotsMeta);
  }
  if (robotsNofollow) add("robots-nofollow", "notice", "Page links are marked nofollow", robotsCombined.trim());

  // --- Viewport ---
  if ($('head meta[name="viewport"]').length === 0) add("viewport-missing", "warning", "No viewport meta tag (not mobile-friendly)");

  // --- Language ---
  const lang = $("html").attr("lang");
  if (!lang) add("lang-missing", "notice", "<html> element has no lang attribute");

  // --- Charset: meta OR Content-Type header ---
  const hasMetaCharset = $("head meta[charset]").length > 0 || /charset=/i.test($('head meta[http-equiv="Content-Type"]').attr("content") ?? "");
  const headerHasCharset = /charset=/i.test(header("content-type"));
  if (!hasMetaCharset && !headerHasCharset) add("charset-missing", "notice", "No charset declared (meta or header)");

  // --- Open Graph & Twitter ---
  if ($('head meta[property="og:title"]').length === 0) add("og-missing", "notice", "No Open Graph tags (poor social previews)");
  if ($('head meta[name="twitter:card"]').length === 0) add("twitter-missing", "notice", "No Twitter Card tag");

  // --- Structured data: present AND valid JSON ---
  const ldEls = $('script[type="application/ld+json"]');
  if (ldEls.length === 0) {
    add("structured-data-missing", "notice", "No JSON-LD structured data found");
  } else {
    let invalid = 0;
    ldEls.each((_, el) => {
      try {
        JSON.parse($(el).contents().text());
      } catch {
        invalid++;
      }
    });
    if (invalid > 0) add("structured-data-invalid", "warning", "JSON-LD structured data has invalid JSON", `${invalid} block(s)`);
  }

  // --- hreflang validity ---
  const hreflangs = $('head link[rel="alternate"][hreflang]');
  hreflangs.each((_, el) => {
    const val = $(el).attr("hreflang") ?? "";
    if (val && val.toLowerCase() !== "x-default" && !/^[a-z]{2}(-[a-z0-9]{2,8})?$/i.test(val)) {
      add("hreflang-invalid", "notice", "Invalid hreflang value", val);
    }
  });

  // --- Thin content ---
  const bodyText = $("body").text().replace(/\s+/g, " ").trim();
  const wordCount = bodyText ? bodyText.split(" ").length : 0;
  if (ctx.status < 300 && wordCount < THIN_CONTENT_WORDS) {
    add("thin-content", "notice", "Thin content", `${wordCount} words`);
  }

  // --- Mixed content (insecure subresources on an HTTPS page) ---
  if (isHttps) {
    let mixed = 0;
    $("img[src], script[src], link[href], iframe[src], video[src], audio[src]").each((_, el) => {
      const attr = (el as { tagName: string }).tagName === "link" ? "href" : "src";
      const v = $(el).attr(attr) ?? "";
      if (/^http:\/\//i.test(v)) mixed++;
    });
    if (mixed > 0) add("mixed-content", "warning", "Insecure (http) resources on an HTTPS page", `${mixed} resource(s)`);
  }

  // --- Redirects ---
  if (ctx.redirectHops === 1) add("http-redirect", "notice", "Page is reached via a redirect");
  else if (ctx.redirectHops > 1) add("redirect-chain", "warning", "Page is reached via a redirect chain", `${ctx.redirectHops} hops`);

  // --- HTTP status ---
  if (ctx.status >= 500) add("http-5xx", "critical", `Server error (HTTP ${ctx.status})`);
  else if (ctx.status >= 400) add("http-4xx", "critical", `Page returned HTTP ${ctx.status}`);

  // --- Performance proxy ---
  if (ctx.loadMs > 5000) add("slow-render", "warning", "Very slow to render", `${ctx.loadMs} ms`);
  else if (ctx.loadMs > 3000) add("slow-render", "notice", "Slow to render", `${ctx.loadMs} ms`);

  // --- HTTPS ---
  if (!isHttps) add("no-https", "warning", "Page is served over insecure HTTP");

  // --- Collect links ---
  const internal = new Set<string>();
  const all = new Set<string>();
  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    if (!href || href.startsWith("#") || /^(mailto|tel|javascript):/i.test(href)) return;
    const abs = normalizeUrl(href, ctx.finalUrl);
    if (!abs) return;
    all.add(abs);
    try {
      if (new URL(abs).origin === ctx.origin) internal.add(abs);
    } catch {
      /* ignore */
    }
  });

  return {
    title,
    metaDescription: desc,
    canonical,
    wordCount,
    robotsNoindex,
    robotsNofollow,
    issues,
    links: [...internal],
    allLinks: [...all],
  };
}
