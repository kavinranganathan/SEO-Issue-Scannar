import { lookup } from "node:dns/promises";
import net from "node:net";

/**
 * SSRF protection. This endpoint is public and unauthenticated, so any URL we
 * fetch server-side must be validated: only http(s), only standard-ish ports,
 * and the hostname must resolve exclusively to public/global IP addresses.
 *
 * Residual risk: DNS rebinding (the name may resolve differently at connect
 * time). Mitigations for that belong at the network egress layer (a firewall
 * or forward proxy that blocks RFC1918 destinations); we document it rather
 * than pretend application code fully closes it.
 */

export class SsrfError extends Error {
  code = "SSRF_BLOCKED";
  constructor(message: string) {
    super(message);
    this.name = "SsrfError";
  }
}

const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);
// Block obviously-wrong ports; allow common web ports.
const ALLOWED_PORTS = new Set(["", "80", "443", "8080", "8443"]);

/** Cloud metadata endpoints and other special-use hostnames. */
const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
]);

/** Returns true if an IP string is private, loopback, link-local or reserved. */
export function isPrivateIp(ip: string): boolean {
  const type = net.isIP(ip);
  if (type === 4) return isPrivateIpv4(ip);
  if (type === 6) return isPrivateIpv6(ip);
  return true; // not a valid IP => treat as unsafe
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local (incl. 169.254.169.254 metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 & 192.0.2.0/24 (test)
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51) return true; // 198.51.100.0/24 test
  if (a === 203 && b === 0) return true; // 203.0.113.0/24 test
  if (a >= 224) return true; // multicast + reserved (224+)
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const addr = ip.toLowerCase().split("%")[0]; // strip zone id
  if (addr === "::1" || addr === "::") return true; // loopback / unspecified
  if (addr.startsWith("fe80")) return true; // link-local
  if (addr.startsWith("fc") || addr.startsWith("fd")) return true; // unique local fc00::/7
  if (addr.startsWith("ff")) return true; // multicast
  // IPv4-mapped (::ffff:a.b.c.d) — validate the embedded v4.
  const mapped = addr.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIpv4(mapped[1]);
  return false;
}

export interface GuardedUrl {
  url: URL;
  /** Resolved public IP addresses for the hostname. */
  addresses: string[];
}

/**
 * Validate a URL for outbound fetching. Throws SsrfError if it is unsafe.
 * Resolves DNS and rejects if ANY resolved address is private/reserved.
 */
export async function guardUrl(input: string | URL): Promise<GuardedUrl> {
  let url: URL;
  try {
    url = typeof input === "string" ? new URL(input) : input;
  } catch {
    throw new SsrfError("Invalid URL");
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new SsrfError(`Blocked protocol: ${url.protocol}`);
  }
  if (!ALLOWED_PORTS.has(url.port)) {
    throw new SsrfError(`Blocked port: ${url.port}`);
  }
  const host = url.hostname.toLowerCase();
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith(".localhost") || host.endsWith(".internal")) {
    throw new SsrfError(`Blocked hostname: ${host}`);
  }

  // If the host is a literal IP, validate it directly.
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new SsrfError(`Blocked private address: ${host}`);
    return { url, addresses: [host] };
  }

  // Otherwise resolve and validate every returned address.
  let records: { address: string }[];
  try {
    records = await lookup(host, { all: true });
  } catch {
    throw new SsrfError(`Could not resolve host: ${host}`);
  }
  if (records.length === 0) throw new SsrfError(`Host did not resolve: ${host}`);
  for (const r of records) {
    if (isPrivateIp(r.address)) {
      throw new SsrfError(`Host resolves to a private address: ${host} -> ${r.address}`);
    }
  }
  return { url, addresses: records.map((r) => r.address) };
}
