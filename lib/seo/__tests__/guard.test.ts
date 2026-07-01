import { test } from "node:test";
import assert from "node:assert/strict";
import { isPrivateIp, guardUrl, SsrfError } from "../guard";

test("isPrivateIp flags IPv4 private/reserved ranges", () => {
  for (const ip of ["127.0.0.1", "10.0.0.1", "172.16.5.4", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1"]) {
    assert.equal(isPrivateIp(ip), true, `${ip} should be private`);
  }
});

test("isPrivateIp allows public IPv4", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34"]) {
    assert.equal(isPrivateIp(ip), false, `${ip} should be public`);
  }
});

test("isPrivateIp flags IPv6 loopback/link-local/ULA and mapped v4", () => {
  for (const ip of ["::1", "fe80::1", "fc00::1", "fd12:3456::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1"]) {
    assert.equal(isPrivateIp(ip), true, `${ip} should be private`);
  }
  assert.equal(isPrivateIp("2606:4700:4700::1111"), false);
});

test("guardUrl rejects non-http protocols", async () => {
  await assert.rejects(() => guardUrl("file:///etc/passwd"), SsrfError);
  await assert.rejects(() => guardUrl("ftp://example.com"), SsrfError);
});

test("guardUrl rejects localhost and metadata hostnames", async () => {
  await assert.rejects(() => guardUrl("http://localhost/"), SsrfError);
  await assert.rejects(() => guardUrl("http://metadata.google.internal/"), SsrfError);
  await assert.rejects(() => guardUrl("http://foo.internal/"), SsrfError);
});

test("guardUrl rejects literal private IPs including metadata", async () => {
  await assert.rejects(() => guardUrl("http://169.254.169.254/latest/meta-data/"), SsrfError);
  await assert.rejects(() => guardUrl("http://127.0.0.1:8080/"), SsrfError);
  await assert.rejects(() => guardUrl("http://10.1.2.3/"), SsrfError);
});

test("guardUrl rejects disallowed ports", async () => {
  await assert.rejects(() => guardUrl("http://8.8.8.8:22/"), SsrfError);
});

test("guardUrl accepts a public host", async () => {
  const g = await guardUrl("https://example.com/");
  assert.equal(g.url.hostname, "example.com");
  assert.ok(g.addresses.length > 0);
});
