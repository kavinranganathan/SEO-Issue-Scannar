/**
 * Canonicalize a URL for crawl de-duplication. Two URLs that point at the same
 * resource should normalize to the same string so we never fetch a page twice.
 *
 * We intentionally do NOT strip meaningful query parameters (they can select
 * different content), but we do drop fragments and well-known tracking params
 * that never change server output.
 */

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "gclid",
  "fbclid",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_src",
  "_ga",
]);

export function normalizeUrl(input: string, base?: string): string | null {
  let url: URL;
  try {
    url = base ? new URL(input, base) : new URL(input);
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  url.hostname = url.hostname.toLowerCase();
  url.hash = "";

  // Remove default ports.
  if ((url.protocol === "http:" && url.port === "80") || (url.protocol === "https:" && url.port === "443")) {
    url.port = "";
  }

  // Strip tracking params, keep the rest, and sort for stable identity.
  const kept: [string, string][] = [];
  for (const [k, v] of url.searchParams) {
    if (!TRACKING_PARAMS.has(k.toLowerCase())) kept.push([k, v]);
  }
  kept.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  url.search = "";
  for (const [k, v] of kept) url.searchParams.append(k, v);

  // Normalize an empty path to "/".
  if (url.pathname === "") url.pathname = "/";
  // Collapse a trailing slash on non-root paths so "/a" and "/a/" dedupe.
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
    url.pathname = url.pathname.slice(0, -1);
  }

  return url.toString();
}

/** True if `url` is on the same registrable origin as `origin`. */
export function isSameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}
