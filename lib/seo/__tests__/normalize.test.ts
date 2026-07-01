import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeUrl, isSameOrigin } from "../normalize";

test("drops fragments and lowercases host", () => {
  assert.equal(normalizeUrl("https://Example.COM/Path#section"), "https://example.com/Path");
});

test("removes default ports", () => {
  assert.equal(normalizeUrl("https://example.com:443/a"), "https://example.com/a");
  assert.equal(normalizeUrl("http://example.com:80/a"), "http://example.com/a");
});

test("collapses trailing slash on non-root paths", () => {
  assert.equal(normalizeUrl("https://example.com/blog/"), "https://example.com/blog");
  assert.equal(normalizeUrl("https://example.com/"), "https://example.com/");
});

test("strips tracking params but keeps meaningful ones, sorted", () => {
  assert.equal(
    normalizeUrl("https://example.com/p?utm_source=x&id=2&a=1&fbclid=z"),
    "https://example.com/p?a=1&id=2"
  );
});

test("two URLs differing only by tracking params dedupe to the same value", () => {
  assert.equal(
    normalizeUrl("https://example.com/x?utm_campaign=a"),
    normalizeUrl("https://example.com/x")
  );
});

test("resolves relative URLs against a base", () => {
  assert.equal(normalizeUrl("/about", "https://example.com/team/"), "https://example.com/about");
  assert.equal(normalizeUrl("../c", "https://example.com/a/b"), "https://example.com/c");
});

test("rejects non-http(s) and malformed URLs", () => {
  assert.equal(normalizeUrl("mailto:a@b.com"), null);
  assert.equal(normalizeUrl("not a url"), null);
});

test("isSameOrigin distinguishes origin", () => {
  assert.equal(isSameOrigin("https://example.com/a", "https://example.com"), true);
  assert.equal(isSameOrigin("https://sub.example.com/a", "https://example.com"), false);
  assert.equal(isSameOrigin("http://example.com/a", "https://example.com"), false);
});
