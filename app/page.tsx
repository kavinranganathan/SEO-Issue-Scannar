"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import type { PageResult, ScanEvent, ScanResult, SiteIssue } from "@/lib/seo/types";

type Status = "idle" | "scanning" | "done" | "error";

export default function Home() {
  const [url, setUrl] = useState("");
  const [maxPages, setMaxPages] = useState(20);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);

  const [origin, setOrigin] = useState<string>("");
  const [pages, setPages] = useState<PageResult[]>([]);
  const [siteIssues, setSiteIssues] = useState<SiteIssue[]>([]);
  const [siteMeta, setSiteMeta] = useState<Pick<ScanResult, "robotsTxt" | "sitemap"> | null>(null);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [queued, setQueued] = useState(0);

  const esRef = useRef<EventSource | null>(null);

  const reset = () => {
    setPages([]);
    setSiteIssues([]);
    setSiteMeta(null);
    setResult(null);
    setQueued(0);
    setError(null);
  };

  const startScan = useCallback(() => {
    let target = url.trim();
    if (!target) return;
    if (!/^https?:\/\//i.test(target)) target = "https://" + target;

    esRef.current?.close();
    reset();
    setStatus("scanning");

    const es = new EventSource(`/api/scan?url=${encodeURIComponent(target)}&maxPages=${maxPages}`);
    esRef.current = es;

    es.onmessage = (e) => {
      const event = JSON.parse(e.data) as ScanEvent;
      switch (event.type) {
        case "start":
          setOrigin(event.origin);
          break;
        case "site":
          setSiteMeta({ robotsTxt: event.robotsTxt, sitemap: event.sitemap });
          setSiteIssues(event.siteIssues);
          break;
        case "page":
          setPages((prev) => [...prev, event.page]);
          setQueued(event.queued);
          break;
        case "done":
          setResult(event.result);
          setSiteIssues(event.result.siteIssues);
          setStatus("done");
          es.close();
          break;
        case "error":
          setError(event.message);
          setStatus("error");
          es.close();
          break;
        // heartbeat: ignored
      }
    };

    es.onerror = () => {
      es.close();
      setStatus((s) => (s === "scanning" ? "error" : s));
      setError((prev) => prev ?? "Connection to the scanner was interrupted.");
    };
  }, [url, maxPages]);

  const cancel = () => {
    esRef.current?.close();
    setStatus((s) => (s === "scanning" ? "done" : s));
  };

  const progressPct = useMemo(() => {
    if (status === "done") return 100;
    if (status !== "scanning") return 0;
    const total = pages.length + queued;
    if (total === 0) return 6;
    return Math.min(96, Math.round((pages.length / total) * 100));
  }, [status, pages.length, queued]);

  return (
    <div className="wrap">
      <header className="hero">
        <span className="badge">
          <span className="dot" /> HEADLESS SEO CRAWLER
        </span>
        <h1>
          Find what's hurting your <span className="grad">search rankings</span>
        </h1>
        <p>
          A real browser renders every page — so JavaScript sites are analyzed accurately.
          Titles, meta, headings, alt text, canonicals, structured data, robots, sitemaps,
          duplicates, broken links and more.
        </p>

        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            startScan();
          }}
        >
          <label className="field">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="10" />
              <path d="M2 12h20M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20" />
            </svg>
            <input
              type="text"
              placeholder="example.com"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          {status === "scanning" ? (
            <button className="scan" type="button" onClick={cancel} style={{ background: "var(--border)", color: "var(--text)" }}>
              Stop
            </button>
          ) : (
            <button className="scan" type="submit" disabled={!url.trim()}>
              Scan site
            </button>
          )}
        </form>
        <div className="opts">
          <span>Crawl up to</span>
          <select value={maxPages} onChange={(e) => setMaxPages(Number(e.target.value))} disabled={status === "scanning"}>
            <option value={5}>5 pages</option>
            <option value={10}>10 pages</option>
            <option value={20}>20 pages</option>
            <option value={50}>50 pages</option>
            <option value={100}>100 pages</option>
          </select>
        </div>

        {status === "scanning" && (
          <div className="progress">
            <div className="progress-bar">
              <span style={{ width: `${progressPct}%` }} />
            </div>
            <div className="progress-label">
              <span>
                Rendered {pages.length} · {queued} queued
              </span>
              <span>{origin}</span>
            </div>
          </div>
        )}
      </header>

      {error && <div className="error-box">⚠ {error}</div>}

      {(pages.length > 0 || siteMeta) && (
        <Results
          result={result}
          pages={pages}
          siteIssues={siteIssues}
          siteMeta={siteMeta}
          origin={origin}
          live={status === "scanning"}
        />
      )}

    </div>
  );
}

function Results({
  result,
  pages,
  siteIssues,
  siteMeta,
  origin,
  live,
}: {
  result: ScanResult | null;
  pages: PageResult[];
  siteIssues: SiteIssue[];
  siteMeta: Pick<ScanResult, "robotsTxt" | "sitemap"> | null;
  origin: string;
  live: boolean;
}) {
  const tally = useMemo(() => {
    if (result) return result.summary;
    let critical = 0,
      warning = 0,
      notice = 0;
    for (const p of pages)
      for (const i of p.issues) {
        if (i.severity === "critical") critical++;
        else if (i.severity === "warning") warning++;
        else notice++;
      }
    for (const i of siteIssues) {
      if (i.severity === "critical") critical++;
      else if (i.severity === "warning") warning++;
      else notice++;
    }
    return { pagesScanned: pages.length, critical, warning, notice, score: 0 };
  }, [result, pages, siteIssues]);

  const score = result?.summary.score ?? null;

  // Sort pages worst-first once the scan is done.
  const orderedPages = useMemo(() => {
    if (live) return pages;
    const weight = (p: PageResult) => p.issues.reduce((n, i) => n + (i.severity === "critical" ? 100 : i.severity === "warning" ? 10 : 1), 0);
    return [...pages].sort((a, b) => weight(b) - weight(a));
  }, [pages, live]);

  return (
    <section className="results">
      <div className="scorecard">
        <Gauge score={score} live={live} />
        <div className="stat-row">
          <div className="stat">
            <b>{tally.pagesScanned}</b>
            <span>Pages rendered</span>
          </div>
          <div className="stat critical">
            <b>{tally.critical}</b>
            <span>Critical</span>
          </div>
          <div className="stat warning">
            <b>{tally.warning}</b>
            <span>Warnings</span>
          </div>
          <div className="stat notice">
            <b>{tally.notice}</b>
            <span>Notices</span>
          </div>
        </div>
      </div>

      {result?.truncated && (
        <div className="error-box" style={{ background: "rgba(255,179,71,0.08)", borderColor: "rgba(255,179,71,0.3)", color: "#ffe2b8" }}>
          Reached the page limit — more pages exist but were not crawled. Increase the limit for fuller coverage.
        </div>
      )}

      {siteMeta && (
        <>
          <h2 className="section-title">Site-wide checks</h2>
          <div className="site-checks">
            <Check
              ok={siteMeta.robotsTxt.found && !siteMeta.robotsTxt.blocksAll}
              label="robots.txt"
              detail={
                !siteMeta.robotsTxt.found
                  ? "not found"
                  : siteMeta.robotsTxt.blocksAll
                    ? "blocks all crawlers!"
                    : `${siteMeta.robotsTxt.sitemaps.length} sitemap ref(s)`
              }
            />
            <Check
              ok={siteMeta.sitemap.found}
              label="XML sitemap"
              detail={siteMeta.sitemap.found ? `${siteMeta.sitemap.urlCount ?? "?"} URLs` : "not found"}
            />
            <Check ok={origin.startsWith("https://")} label="HTTPS" detail={origin.replace(/^https?:\/\//, "")} />
          </div>
          {siteIssues.map((i, idx) => (
            <div key={i.rule + idx} className="issue" style={{ padding: "12px 4px" }}>
              <span className={`sev ${i.severity}`} />
              <div className="body">
                <div className="msg">{i.message}</div>
                {i.detail && <div className="detail">{i.detail}</div>}
                {i.url && <div className="detail">{i.url}</div>}
              </div>
              <span className="rule">{i.rule}</span>
            </div>
          ))}
        </>
      )}

      <h2 className="section-title">
        Pages {live && <span style={{ color: "var(--accent)" }}>· rendering…</span>}
      </h2>
      {orderedPages.map((p, idx) => (
        <PageCard key={p.url + idx} page={p} origin={origin} />
      ))}
    </section>
  );
}

function Gauge({ score, live }: { score: number | null; live: boolean }) {
  const r = 52;
  const c = 2 * Math.PI * r;
  const pct = score ?? 0;
  const color = pct >= 80 ? "var(--accent)" : pct >= 50 ? "var(--warning)" : "var(--critical)";
  return (
    <div className="gauge">
      <svg width="120" height="120">
        <circle cx="60" cy="60" r={r} fill="none" stroke="var(--bg-elev-2)" strokeWidth="10" />
        {score !== null && (
          <circle
            cx="60"
            cy="60"
            r={r}
            fill="none"
            stroke={color}
            strokeWidth="10"
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={c - (c * pct) / 100}
            style={{ transition: "stroke-dashoffset 0.6s ease" }}
          />
        )}
      </svg>
      <div className="val">
        {score === null ? <b style={{ fontSize: 20, color: "var(--text-dim)" }}>{live ? "…" : "—"}</b> : <b style={{ color }}>{score}</b>}
        <small>Score</small>
      </div>
    </div>
  );
}

function Check({ ok, label, detail }: { ok: boolean; label: string; detail: string }) {
  return (
    <div className="check">
      <span className={`icon ${ok ? "ok" : "no"}`}>{ok ? "✓" : "✕"}</span>
      <div>
        {label}
        <small>{detail}</small>
      </div>
    </div>
  );
}

function PageCard({ page, origin }: { page: PageResult; origin: string }) {
  const [open, setOpen] = useState(false);
  const counts = useMemo(() => {
    const c = { critical: 0, warning: 0, notice: 0 };
    for (const i of page.issues) c[i.severity]++;
    return c;
  }, [page.issues]);

  const path = page.finalUrl.replace(origin, "") || "/";
  const statusClass = page.status === 0 || page.status >= 400 ? "bad" : page.status < 300 ? "ok" : "";
  const clean = page.issues.length === 0;

  return (
    <div className="page-card">
      <div className={`page-head ${open ? "open" : ""}`} onClick={() => setOpen((o) => !o)}>
        <span className={`status ${statusClass}`}>{page.status || "ERR"}</span>
        <span className="path" title={page.finalUrl}>
          {path}
        </span>
        <span className="meta-mini">
          {page.loadMs > 0 && `${(page.loadMs / 1000).toFixed(1)}s`}
          {typeof page.wordCount === "number" ? ` · ${page.wordCount}w` : ""}
        </span>
        <span className="pills">
          {clean && <span className="pill clean">clean</span>}
          {counts.critical > 0 && <span className="pill critical">{counts.critical}</span>}
          {counts.warning > 0 && <span className="pill warning">{counts.warning}</span>}
          {counts.notice > 0 && <span className="pill notice">{counts.notice}</span>}
        </span>
        <svg className="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
          <path d="M9 18l6-6-6-6" />
        </svg>
      </div>
      {open && (
        <div className="issue-list">
          {page.redirectChain.length > 0 && (
            <div className="detail" style={{ padding: "8px 0" }}>
              Redirect chain: {page.url} → {page.redirectChain.map((h) => `${h.status}`).join(" → ")} → {page.finalUrl}
            </div>
          )}
          {clean && <div style={{ padding: "12px 0", color: "var(--text-dim)", fontSize: 14 }}>No issues found on this page. 🎉</div>}
          {page.issues.map((i, idx) => (
            <div key={i.rule + idx} className="issue">
              <span className={`sev ${i.severity}`} />
              <div className="body">
                <div className="msg">{i.message}</div>
                {i.detail && <div className="detail">{i.detail}</div>}
              </div>
              <span className="rule">{i.rule}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
