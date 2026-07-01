import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRobots, robotsMatcher } from "../robots";

const UA = "SEO-Issue-Scanner";

test("parses sitemaps", () => {
  const r = parseRobots("Sitemap: https://x.com/a.xml\nSitemap: https://x.com/b.xml");
  assert.deepEqual(r.sitemaps, ["https://x.com/a.xml", "https://x.com/b.xml"]);
});

test("disallow blocks matching paths, longest match wins", () => {
  const m = robotsMatcher(parseRobots("User-agent: *\nDisallow: /admin\nAllow: /admin/public"), UA);
  assert.equal(m.isAllowed("/admin"), false);
  assert.equal(m.isAllowed("/admin/secret"), false);
  assert.equal(m.isAllowed("/admin/public/page"), true);
  assert.equal(m.isAllowed("/"), true);
});

test("empty disallow means allow all", () => {
  const m = robotsMatcher(parseRobots("User-agent: *\nDisallow:"), UA);
  assert.equal(m.isAllowed("/anything"), true);
});

test("disallow-all is detected", () => {
  const m = robotsMatcher(parseRobots("User-agent: *\nDisallow: /"), UA);
  assert.equal(m.isAllowed("/"), false);
  assert.equal(m.isAllowed("/page"), false);
});

test("wildcards and end-anchors work", () => {
  const m = robotsMatcher(parseRobots("User-agent: *\nDisallow: /*.pdf$\nDisallow: /tmp/*/private"), UA);
  assert.equal(m.isAllowed("/files/report.pdf"), false);
  assert.equal(m.isAllowed("/files/report.pdf?x=1"), true); // $ anchors the end
  assert.equal(m.isAllowed("/tmp/a/private"), false);
  assert.equal(m.isAllowed("/tmp/a/public"), true);
});

test("most specific user-agent group is selected", () => {
  const txt = [
    "User-agent: *",
    "Disallow: /",
    "",
    "User-agent: seo-issue-scanner",
    "Disallow: /nope",
  ].join("\n");
  const m = robotsMatcher(parseRobots(txt), UA);
  assert.equal(m.isAllowed("/allowed"), true); // uses the specific group, not "*"
  assert.equal(m.isAllowed("/nope"), false);
});

test("crawl-delay is captured", () => {
  const m = robotsMatcher(parseRobots("User-agent: *\nCrawl-delay: 3\nDisallow: /x"), UA);
  assert.equal(m.crawlDelay, 3);
});
