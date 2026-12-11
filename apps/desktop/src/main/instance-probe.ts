/**
 * Reachability check used when a user adds a server by hand.
 *
 * `/health` is registered outside the authenticated group (`router.go:1661`),
 * so a bare 200 is enough evidence that something Multica-shaped is listening.
 * It deliberately does not distinguish "wrong service" from "wrong path": the
 * login attempt is the authoritative test, this only catches typos early.
 */

export const PROBE_TIMEOUT_MS = 3_000;

export async function probeHealth(
  apiUrl: string,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<boolean> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = `${apiUrl.replace(/\/+$/, "")}/health`;
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;

  try {
    const response = await fetchImpl(endpoint, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
      // Some reverse proxies reject requests without an Accept header.
      headers: { accept: "application/json" },
    });
    // Drain the body so the socket is released; the payload is irrelevant.
    await response.text().catch(() => "");
    return response.ok;
  } catch {
    return false;
  }
}
