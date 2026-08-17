import { ProxyAgent, type Dispatcher } from "undici";

/**
 * Outbound proxying for Instagram requests.
 *
 * Accounts should be pinned to one residential proxy: Instagram treats a
 * change of source IP as a suspicious login, so the mapping should be sticky
 * rather than rotating.
 *
 * This is also why a Node runtime is required — `fetch` on edge/Workers
 * runtimes cannot be routed through an HTTP proxy the way undici's
 * `ProxyAgent` can.
 */

/**
 * Agents are cached per proxy URL. Building one per request would mean a fresh
 * TCP + TLS handshake to the proxy every time, which is slow and, with
 * per-connection proxy billing, expensive.
 */
const agents = new Map<string, ProxyAgent>();

/**
 * Split credentials out of the URL and pass them as an explicit token.
 * undici's handling of inline userinfo has varied between versions; building the
 * Basic header ourselves is unambiguous.
 */
export function buildProxyDispatcher(proxyUrl: string): Dispatcher | undefined {
  const trimmed = proxyUrl.trim();
  if (!trimmed) return undefined;

  const cached = agents.get(trimmed);
  if (cached) return cached;

  let uri: URL;
  try {
    uri = new URL(trimmed);
  } catch {
    // Never echo the URL — it carries credentials.
    console.error("[hirogram-api] プロキシURLの形式が不正です。プロキシなしで続行します。");
    return undefined;
  }

  const username = uri.username ? decodeURIComponent(uri.username) : "";
  const password = uri.password ? decodeURIComponent(uri.password) : "";
  const token = username
    ? `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`
    : undefined;

  uri.username = "";
  uri.password = "";

  try {
    const agent = new ProxyAgent({ uri: uri.toString(), token });
    agents.set(trimmed, agent);
    return agent;
  } catch {
    console.error("[hirogram-api] プロキシの初期化に失敗しました。プロキシなしで続行します。");
    return undefined;
  }
}

/** Drop a cached agent, e.g. after a proxy is removed from the pool. */
export async function closeProxyDispatcher(proxyUrl: string): Promise<void> {
  const agent = agents.get(proxyUrl.trim());
  if (!agent) return;

  agents.delete(proxyUrl.trim());
  try {
    await agent.close();
  } catch {
    /* already closed */
  }
}
