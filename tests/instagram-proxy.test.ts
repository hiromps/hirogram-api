import { afterEach, describe, expect, it, vi } from "vitest";

import { buildProxyDispatcher } from "../src/private/proxy-agent.js";

/**
 * A proxy URL carries credentials that buy someone else's bandwidth and must
 * never reach a log line or an error message. Nothing about the happy path
 * enforces that — a proxy works exactly as well whether or not its password
 * has been printed — so it is checked here.
 */

const SECRET = "hunter2SuperSecret";
const PROXY = `http://iguser:${SECRET}@proxy.example.com:8080`;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("buildProxyDispatcher", () => {
  it("reuses one agent per proxy URL", () => {
    // A fresh agent per request means a new TCP and TLS handshake to the proxy
    // every time, which residential proxies bill for.
    const first = buildProxyDispatcher(PROXY);
    const second = buildProxyDispatcher(PROXY);

    expect(first).toBeDefined();
    expect(second).toBe(first);
  });

  it("treats an absent proxy as no proxy rather than an error", () => {
    // An account with no proxy configured connects directly; this must not throw.
    expect(buildProxyDispatcher("")).toBeUndefined();
    expect(buildProxyDispatcher("   ")).toBeUndefined();
  });

  it("keeps credentials out of the log when the URL is malformed", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(buildProxyDispatcher(`not a url ${SECRET}`)).toBeUndefined();

    const output = logged.mock.calls.flat().join(" ");
    expect(output).not.toContain(SECRET);
    // The caller still has to learn something went wrong.
    expect(output).toContain("プロキシ");
  });

  it("falls back to a direct connection rather than failing the request", () => {
    // A broken proxy configuration should degrade to a direct connection, not
    // take the whole client offline.
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(buildProxyDispatcher("::::")).toBeUndefined();
  });
});
