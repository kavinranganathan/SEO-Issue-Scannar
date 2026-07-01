import { test } from "node:test";
import assert from "node:assert/strict";
import { crossPageIssues } from "../crossPage";
import { computeSummary } from "../score";
import type { PageResult } from "../types";

function page(url: string, over: Partial<PageResult> = {}): PageResult {
  return {
    url,
    finalUrl: url,
    status: 200,
    redirectChain: [],
    loadMs: 100,
    bytes: 1000,
    rendered: true,
    depth: 0,
    issues: [],
    ...over,
  };
}

test("detects duplicate titles and descriptions across pages", () => {
  const pages = [
    page("https://x.com/a", { title: "Same", metaDescription: "Desc" }),
    page("https://x.com/b", { title: "Same", metaDescription: "Desc" }),
    page("https://x.com/c", { title: "Unique", metaDescription: "Other" }),
  ];
  const issues = crossPageIssues(pages);
  assert.ok(issues.some((i) => i.rule === "duplicate-title"));
  assert.ok(issues.some((i) => i.rule === "duplicate-description"));
});

test("does not flag duplicates across non-2xx pages", () => {
  const pages = [
    page("https://x.com/a", { title: "T", status: 404 }),
    page("https://x.com/b", { title: "T", status: 500 }),
  ];
  assert.equal(crossPageIssues(pages).length, 0);
});

test("score falls as weighted issues rise, normalized per page", () => {
  const clean = computeSummary([page("https://x.com/a")], []);
  assert.equal(clean.score, 100);

  const withCritical = computeSummary(
    [page("https://x.com/a", { issues: [{ rule: "r", severity: "critical", message: "m" }] })],
    []
  );
  assert.equal(withCritical.score, 85); // 100 - 15
  assert.equal(withCritical.critical, 1);

  const floor = computeSummary(
    [page("https://x.com/a", { issues: Array(20).fill({ rule: "r", severity: "critical", message: "m" }) })],
    []
  );
  assert.equal(floor.score, 0); // clamped
});

test("summary counts site issues too", () => {
  const s = computeSummary([page("https://x.com/a")], [{ rule: "robots-missing", severity: "warning", message: "m" }]);
  assert.equal(s.warning, 1);
});
