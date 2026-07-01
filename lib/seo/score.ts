import type { PageResult, ScanSummary, SiteIssue } from "./types";

const WEIGHT = { critical: 15, warning: 5, notice: 1 } as const;

/**
 * Compute the aggregate summary and a 0–100 health score. The score starts at
 * 100 and subtracts a severity-weighted penalty normalized by the number of
 * pages, so a large site with a few issues still scores well while a small site
 * riddled with problems scores poorly.
 */
export function computeSummary(pages: PageResult[], siteIssues: SiteIssue[]): ScanSummary {
  let critical = 0;
  let warning = 0;
  let notice = 0;

  const tally = (sev: string) => {
    if (sev === "critical") critical++;
    else if (sev === "warning") warning++;
    else notice++;
  };
  for (const p of pages) for (const i of p.issues) tally(i.severity);
  for (const i of siteIssues) tally(i.severity);

  const pageCount = Math.max(pages.length, 1);
  const penalty = (critical * WEIGHT.critical + warning * WEIGHT.warning + notice * WEIGHT.notice) / pageCount;
  const score = Math.max(0, Math.min(100, Math.round(100 - penalty)));

  return { pagesScanned: pages.length, critical, warning, notice, score };
}
