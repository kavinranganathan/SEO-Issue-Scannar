import net from "node:net";
import type { Browser } from "playwright-core";
import { guardUrl, isPrivateIp } from "./guard";
import { USER_AGENT } from "./fetcher";
import type { RedirectHop } from "./types";

export interface RenderedPage {
  finalUrl: string;
  status: number;
  headers: Record<string, string>;
  html: string;
  bytes: number;
  loadMs: number;
  redirectChain: RedirectHop[];
}

export class RenderError extends Error {
  code: string;
  constructor(message: string, code = "RENDER_FAILED") {
    super(message);
    this.name = "RenderError";
    this.code = code;
  }
}

const NAV_TIMEOUT_MS = 20000;
const NETWORK_IDLE_TIMEOUT_MS = 4000;
const BLOCKED_RESOURCE_TYPES = new Set(["image", "media", "font"]);

/**
 * Render a single URL in a fresh browser context and return the post-JavaScript
 * DOM plus response metadata.
 *
 * Request interception enforces SSRF policy at the network layer: document
 * navigations (including redirects) are fully DNS-guarded, other requests are
 * blocked if they target a literal private IP, and heavy resources are dropped
 * to keep scans fast.
 */
export async function renderPage(
  browser: Browser,
  url: string,
  signal?: AbortSignal
): Promise<RenderedPage> {
  const context = await browser.newContext({
    userAgent: USER_AGENT,
    viewport: { width: 1366, height: 900 },
    javaScriptEnabled: true,
    ignoreHTTPSErrors: false,
  });
  context.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);

  await context.route("**/*", async (route) => {
    const req = route.request();
    let u: URL;
    try {
      u = new URL(req.url());
    } catch {
      return route.abort();
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") return route.abort();
    if (BLOCKED_RESOURCE_TYPES.has(req.resourceType())) return route.abort();

    if (req.resourceType() === "document") {
      try {
        await guardUrl(u); // full DNS guard on every navigation + redirect
      } catch {
        return route.abort();
      }
    } else if (net.isIP(u.hostname) && isPrivateIp(u.hostname)) {
      return route.abort();
    }
    return route.continue();
  });

  const onAbort = () => context.close().catch(() => {});
  signal?.addEventListener("abort", onAbort, { once: true });

  const started = performance.now();
  try {
    const page = await context.newPage();
    const response = await page.goto(url, { waitUntil: "domcontentloaded" });
    if (!response) throw new RenderError("No response from navigation", "NO_RESPONSE");

    // Give client-side rendering a chance to settle, but don't hang forever.
    await page.waitForLoadState("networkidle", { timeout: NETWORK_IDLE_TIMEOUT_MS }).catch(() => {});

    const html = await page.content();
    const loadMs = Math.round(performance.now() - started);

    // Reconstruct the redirect chain from the request that produced this response.
    const redirectChain: RedirectHop[] = [];
    let from = response.request().redirectedFrom();
    while (from) {
      const hopRes = await from.response();
      redirectChain.unshift({ url: from.url(), status: hopRes ? hopRes.status() : 0 });
      from = from.redirectedFrom();
    }

    return {
      finalUrl: page.url(),
      status: response.status(),
      headers: response.headers(),
      html,
      bytes: Buffer.byteLength(html, "utf8"),
      loadMs,
      redirectChain,
    };
  } catch (err) {
    if (err instanceof RenderError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    if (/timeout/i.test(msg)) throw new RenderError("Navigation timed out", "TIMEOUT");
    throw new RenderError(msg);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await context.close().catch(() => {});
  }
}
