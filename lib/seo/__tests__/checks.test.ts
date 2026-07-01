import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzePage, type CheckContext } from "../checks";

function ctx(html: string, over: Partial<CheckContext> = {}): CheckContext {
  return {
    html,
    finalUrl: "https://example.com/page",
    origin: "https://example.com",
    status: 200,
    loadMs: 500,
    redirectHops: 0,
    headers: { "content-type": "text/html; charset=utf-8" },
    ...over,
  };
}

const rules = (html: string, over?: Partial<CheckContext>) => analyzePage(ctx(html, over)).issues.map((i) => i.rule);

test("clean page produces no critical issues", () => {
  const html = `<html lang="en"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width">
    <title>A reasonably descriptive title of good length here</title>
    <meta name="description" content="${"x".repeat(120)}">
    <link rel="canonical" href="https://example.com/page">
    <meta property="og:title" content="t"><meta name="twitter:card" content="summary">
    <script type="application/ld+json">{"@type":"WebPage"}</script>
  </head><body><h1>Heading</h1><p>${"word ".repeat(250)}</p></body></html>`;
  const r = analyzePage(ctx(html));
  assert.equal(r.issues.filter((i) => i.severity === "critical").length, 0);
  assert.equal(r.title, "A reasonably descriptive title of good length here");
});

test("detects missing title and h1 as critical", () => {
  const found = rules("<html><head></head><body><p>hi</p></body></html>");
  assert.ok(found.includes("title-missing"));
  assert.ok(found.includes("h1-missing"));
});

test("noindex via X-Robots-Tag header is caught (header-level signal)", () => {
  const found = rules("<html><head><title>t</title></head><body><h1>h</h1></body></html>", {
    headers: { "content-type": "text/html", "x-robots-tag": "noindex, nofollow" },
  });
  assert.ok(found.includes("robots-noindex"));
  assert.ok(found.includes("robots-nofollow"));
});

test("charset satisfied by Content-Type header alone", () => {
  const noMeta = "<html lang='en'><head><title>a decent title of correct length goes here</title></head><body><h1>h</h1></body></html>";
  assert.ok(!rules(noMeta, { headers: { "content-type": "text/html; charset=utf-8" } }).includes("charset-missing"));
  assert.ok(rules(noMeta, { headers: { "content-type": "text/html" } }).includes("charset-missing"));
});

test("invalid JSON-LD is flagged", () => {
  const found = rules('<html><head><title>t</title><script type="application/ld+json">{bad json}</script></head><body><h1>h</h1></body></html>');
  assert.ok(found.includes("structured-data-invalid"));
});

test("mixed content detected on https pages", () => {
  const found = rules('<html><head><title>t</title></head><body><h1>h</h1><img src="http://insecure.com/a.png"></body></html>');
  assert.ok(found.includes("mixed-content"));
});

test("images missing alt are flagged, alt=\"\" is not", () => {
  assert.ok(rules('<html><head><title>t</title></head><body><h1>h</h1><img src="a.png"></body></html>').includes("img-alt"));
  assert.ok(!rules('<html><head><title>t</title></head><body><h1>h</h1><img src="a.png" alt=""></body></html>').includes("img-alt"));
});

test("relative canonical is a notice and still extracted", () => {
  const r = analyzePage(ctx('<html><head><title>t</title><link rel="canonical" href="/page"></head><body><h1>h</h1></body></html>'));
  assert.ok(r.issues.map((i) => i.rule).includes("canonical-relative"));
  assert.equal(r.canonical, "https://example.com/page");
});

test("only same-origin links are returned for crawling", () => {
  const html = '<html><head><title>t</title></head><body><h1>h</h1><a href="/a">a</a><a href="https://other.com/b">b</a><a href="mailto:x@y.com">m</a></body></html>';
  const r = analyzePage(ctx(html));
  assert.deepEqual(r.links, ["https://example.com/a"]);
  assert.ok(r.allLinks.includes("https://other.com/b"));
});
