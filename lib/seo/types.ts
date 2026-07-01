export type Severity = "critical" | "warning" | "notice";

export interface Issue {
  /** Stable identifier for the rule that produced this issue. */
  rule: string;
  severity: Severity;
  /** Short human-readable summary. */
  message: string;
  /** Optional extra context (the offending value, a count, etc.). */
  detail?: string;
}

export interface RedirectHop {
  url: string;
  status: number;
}

export interface LinkCheck {
  url: string;
  status: number;
  ok: boolean;
}

export interface PageResult {
  url: string;
  /** URL after following redirects. */
  finalUrl: string;
  /** HTTP status of the final document, or 0 if the request failed entirely. */
  status: number;
  redirectChain: RedirectHop[];
  /** Time to fetch + render the document, in milliseconds. */
  loadMs: number;
  /** Bytes of the rendered HTML document. */
  bytes: number;
  /** Whether the page was rendered with a headless browser (vs. failed). */
  rendered: boolean;
  /** Depth from the seed URL (0 = seed). */
  depth: number;
  title?: string;
  metaDescription?: string;
  wordCount?: number;
  issues: Issue[];
  /** Populated only when the fetch/render failed outright. */
  error?: string;
}

export interface SiteIssue extends Issue {
  /** URL the site-level issue relates to, when applicable. */
  url?: string;
}

export interface ScanSummary {
  pagesScanned: number;
  critical: number;
  warning: number;
  notice: number;
  /** Overall 0-100 health score derived from issue density. */
  score: number;
}

export interface ScanResult {
  startUrl: string;
  origin: string;
  robotsTxt: { found: boolean; sitemaps: string[]; blocksAll: boolean };
  sitemap: { found: boolean; url?: string; urlCount?: number };
  pages: PageResult[];
  siteIssues: SiteIssue[];
  summary: ScanSummary;
  startedAt: string;
  finishedAt: string;
  /** True when the crawl stopped because it hit the page limit. */
  truncated: boolean;
}

/** Events streamed to the client while a scan is in progress. */
export type ScanEvent =
  | { type: "start"; startUrl: string; origin: string; startedAt: string }
  | {
      type: "site";
      robotsTxt: ScanResult["robotsTxt"];
      sitemap: ScanResult["sitemap"];
      siteIssues: SiteIssue[];
    }
  | { type: "page"; page: PageResult; queued: number; done: number }
  | { type: "heartbeat" }
  | { type: "done"; result: ScanResult }
  | { type: "error"; message: string; code?: string };
