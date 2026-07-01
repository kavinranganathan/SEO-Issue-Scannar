import { crawl } from "@/lib/seo/crawler";
import { acquireScanSlot, checkRateLimit } from "@/lib/seo/ratelimit";
import type { ScanEvent } from "@/lib/seo/types";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

const MAX_PAGES_LIMIT = 100;
const DEFAULT_MAX_PAGES = 20;
const MAX_DEPTH = 4;
const CONCURRENCY = 4;
const HEARTBEAT_MS = 15000;

function clientKey(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  return (fwd?.split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown").slice(0, 64);
}

function jsonError(message: string, status: number, extra: Record<string, unknown> = {}) {
  return new Response(JSON.stringify({ error: message, ...extra }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const startUrl = searchParams.get("url")?.trim();
  if (!startUrl) return jsonError("Missing ?url parameter", 400);
  if (startUrl.length > 2048) return jsonError("URL is too long", 400);

  const maxPages = Math.min(Math.max(Number(searchParams.get("maxPages")) || DEFAULT_MAX_PAGES, 1), MAX_PAGES_LIMIT);

  // Rate limit per client.
  if (!checkRateLimit(clientKey(req))) {
    return jsonError("Rate limit exceeded. Please wait a moment and try again.", 429);
  }

  // Global concurrency cap (protects the instance from resource exhaustion).
  const release = acquireScanSlot();
  if (!release) {
    return jsonError("The scanner is busy. Please try again shortly.", 503, { retryAfter: 10 });
  }

  const encoder = new TextEncoder();
  const abort = new AbortController();
  // If the client disconnects, cancel the crawl.
  req.signal.addEventListener("abort", () => abort.abort(), { once: true });

  let heartbeat: ReturnType<typeof setInterval> | undefined;

  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const safeEnqueue = (chunk: Uint8Array) => {
        if (closed) return;
        try {
          controller.enqueue(chunk);
        } catch {
          closed = true;
        }
      };
      const send = (event: ScanEvent) => safeEnqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));

      // Periodic heartbeat comment keeps proxies from closing an idle stream.
      heartbeat = setInterval(() => safeEnqueue(encoder.encode(`: keep-alive\n\n`)), HEARTBEAT_MS);

      try {
        await crawl({ startUrl, maxPages, maxDepth: MAX_DEPTH, concurrency: CONCURRENCY }, send, abort.signal);
      } catch (err) {
        send({ type: "error", message: err instanceof Error ? err.message : String(err), code: "INTERNAL" });
      } finally {
        if (heartbeat) clearInterval(heartbeat);
        release();
        closed = true;
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
    cancel() {
      if (heartbeat) clearInterval(heartbeat);
      abort.abort();
      release();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
