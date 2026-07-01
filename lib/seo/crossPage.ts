import type { PageResult, SiteIssue } from "./types";

/**
 * Site-level checks that can only be computed once every page is known:
 * duplicate <title> and duplicate meta descriptions across URLs. Duplicates
 * are a common, high-impact SEO problem that per-page analysis cannot see.
 */
export function crossPageIssues(pages: PageResult[]): SiteIssue[] {
  const issues: SiteIssue[] = [];
  const okPages = pages.filter((p) => p.status >= 200 && p.status < 300);

  issues.push(...duplicateGroups(okPages, (p) => p.title, "duplicate-title", "warning", "Duplicate <title> across pages"));
  issues.push(
    ...duplicateGroups(okPages, (p) => p.metaDescription, "duplicate-description", "notice", "Duplicate meta description across pages")
  );
  return issues;
}

function duplicateGroups(
  pages: PageResult[],
  key: (p: PageResult) => string | undefined,
  rule: string,
  severity: SiteIssue["severity"],
  message: string
): SiteIssue[] {
  const groups = new Map<string, string[]>();
  for (const p of pages) {
    const value = key(p)?.trim();
    if (!value) continue;
    const arr = groups.get(value) ?? [];
    arr.push(p.url);
    groups.set(value, arr);
  }
  const out: SiteIssue[] = [];
  for (const [value, urls] of groups) {
    if (urls.length > 1) {
      out.push({
        rule,
        severity,
        message,
        detail: `"${truncate(value, 60)}" on ${urls.length} pages`,
        url: urls[0],
      });
    }
  }
  return out;
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}
