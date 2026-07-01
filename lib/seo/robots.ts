/**
 * Minimal but correct robots.txt parser and matcher.
 *
 * Implements the parts of the Robots Exclusion Protocol that matter for polite
 * crawling: user-agent group selection (most-specific match, falling back to
 * "*"), Allow/Disallow rules with `*` and `$` wildcards, longest-match-wins
 * precedence, crawl-delay, and Sitemap directives.
 */

interface Rule {
  allow: boolean;
  path: string;
}

interface Group {
  agents: string[];
  rules: Rule[];
  crawlDelay?: number;
}

export interface Robots {
  groups: Group[];
  sitemaps: string[];
}

export function parseRobots(text: string): Robots {
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let current: Group | null = null;
  // A blank line or a directive after rules ends the "agent accumulation" phase.
  let expectingAgents = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();

    switch (field) {
      case "user-agent": {
        if (!expectingAgents || !current) {
          current = { agents: [], rules: [] };
          groups.push(current);
          expectingAgents = true;
        }
        current.agents.push(value.toLowerCase());
        break;
      }
      case "allow":
      case "disallow": {
        if (!current) {
          current = { agents: ["*"], rules: [] };
          groups.push(current);
        }
        expectingAgents = false;
        // A blank Disallow value means "allow everything" — skip adding a rule.
        if (field === "disallow" && value === "") break;
        current.rules.push({ allow: field === "allow", path: value });
        break;
      }
      case "crawl-delay": {
        if (current) {
          const n = Number(value);
          if (!Number.isNaN(n)) current.crawlDelay = n;
        }
        expectingAgents = false;
        break;
      }
      case "sitemap": {
        if (value) sitemaps.push(value);
        break;
      }
      default:
        expectingAgents = false;
    }
  }

  return { groups, sitemaps };
}

/** Pick the most specific group matching our user-agent token. */
function selectGroup(robots: Robots, userAgent: string): Group | null {
  const ua = userAgent.toLowerCase();
  let best: Group | null = null;
  let bestLen = -1;
  for (const g of robots.groups) {
    for (const agent of g.agents) {
      const match = agent === "*" ? 0 : ua.includes(agent) ? agent.length : -1;
      if (match > bestLen) {
        best = g;
        bestLen = match;
      }
    }
  }
  return best;
}

/** Convert a robots path pattern (with * and $) to a RegExp. */
function patternToRegExp(pattern: string): RegExp {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") re += ".*";
    else if (ch === "$" && i === pattern.length - 1) re += "$";
    else re += ch.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + re);
}

export interface RobotsMatcher {
  isAllowed(path: string): boolean;
  crawlDelay?: number;
  sitemaps: string[];
}

/** Build a matcher for a specific user-agent from parsed robots data. */
export function robotsMatcher(robots: Robots, userAgent: string): RobotsMatcher {
  const group = selectGroup(robots, userAgent);
  const compiled = (group?.rules ?? []).map((r) => ({ allow: r.allow, re: patternToRegExp(r.path), len: r.path.length }));

  return {
    sitemaps: robots.sitemaps,
    crawlDelay: group?.crawlDelay,
    isAllowed(path: string): boolean {
      let decision: boolean | null = null;
      let bestLen = -1;
      for (const rule of compiled) {
        if (rule.re.test(path) && rule.len > bestLen) {
          // Longest matching rule wins; Allow beats Disallow on equal length.
          if (rule.len === bestLen && rule.allow) decision = true;
          else {
            decision = rule.allow;
            bestLen = rule.len;
          }
        }
      }
      return decision ?? true; // default allow
    },
  };
}
