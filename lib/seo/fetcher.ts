import { guardUrl, SsrfError } from "./guard";
import type { RedirectHop } from "./types";

export const USER_AGENT =
  "Mozilla/5.0 (compatible; SEO-Issue-Scanner/1.0; +https://vercel.com/seo-scanner)";

const DEFAULT_TIMEOUT_MS = 15000;
const MAX_BYTES = 5 * 1024 * 1024; // 5 MB cap on any single document
const MAX_REDIRECTS = 10;

export interface FetchResult {
  status: number;
  finalUrl: string;
  headers: Headers;
  body: string;
  bytes: number;
  redirectChain: RedirectHop[];
}

export class FetchError extends Error {
  code: string;
  constructor(message: string, code = "FETCH_FAILED") {
    super(message);
    this.name = "FetchError";
    this.code = code;
  }
}

interface FetchOptions {
  method?: "GET" | "HEAD";
  timeoutMs?: number;
  /** Read and return the body (GET only). HEAD never reads a body. */
  readBody?: boolean;
  accept?: string;
  signal?: AbortSignal;
}

/**
 * Fetch a URL with SSRF protection applied to the initial URL AND to every
 * redirect target, a hard timeout, and a response-size cap. Redirects are
 * followed manually so each hop can be re-validated.
 */
export async function safeFetch(rawUrl: string, opts: FetchOptions = {}): Promise<FetchResult> {
  const {
    method = "GET",
    timeoutMs = DEFAULT_TIMEOUT_MS,
    readBody = method === "GET",
    accept = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    signal: externalSignal,
  } = opts;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new FetchError("Request timed out", "TIMEOUT")), timeoutMs);
  const onAbort = () => controller.abort(externalSignal?.reason);
  externalSignal?.addEventListener("abort", onAbort, { once: true });

  const redirectChain: RedirectHop[] = [];
  let currentUrl = rawUrl;

  try {
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      await guardUrl(currentUrl); // throws SsrfError on unsafe hop

      const res = await fetch(currentUrl, {
        method,
        headers: { "User-Agent": USER_AGENT, Accept: accept },
        redirect: "manual",
        signal: controller.signal,
      });

      // Manual redirect handling.
      if (res.status >= 300 && res.status < 400 && res.headers.has("location")) {
        redirectChain.push({ url: currentUrl, status: res.status });
        const next = new URL(res.headers.get("location")!, currentUrl).toString();
        currentUrl = next;
        // Drain to free the socket.
        await res.body?.cancel().catch(() => {});
        continue;
      }

      let body = "";
      let bytes = 0;
      if (readBody && res.body) {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > MAX_BYTES) {
            await reader.cancel().catch(() => {});
            throw new FetchError("Response exceeded size limit", "TOO_LARGE");
          }
          chunks.push(value);
        }
        body = new TextDecoder("utf-8").decode(concat(chunks));
      } else {
        await res.body?.cancel().catch(() => {});
      }

      return { status: res.status, finalUrl: currentUrl, headers: res.headers, body, bytes, redirectChain };
    }
    throw new FetchError("Too many redirects", "TOO_MANY_REDIRECTS");
  } catch (err) {
    if (err instanceof SsrfError) throw new FetchError(err.message, "SSRF_BLOCKED");
    if (err instanceof FetchError) throw err;
    if (controller.signal.aborted) {
      const reason = controller.signal.reason;
      if (reason instanceof FetchError) throw reason;
      throw new FetchError("Request aborted", "ABORTED");
    }
    throw new FetchError(err instanceof Error ? err.message : String(err));
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onAbort);
  }
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}
