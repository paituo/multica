// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  deriveWsUrl,
  isOfficialServer,
  parseRuntimeConfig,
  runtimeConfigFromDevEnv,
  serverSlug,
} from "./runtime-config";

describe("runtime config", () => {
  it("derives https/wss compatible URLs from apiUrl", () => {
    expect(
      parseRuntimeConfig(
        JSON.stringify({
          schemaVersion: 1,
          apiUrl: "https://congvc-x99.taila6fa8a.ts.net:18443",
        }),
      ),
    ).toEqual({
      schemaVersion: 1,
      apiUrl: "https://congvc-x99.taila6fa8a.ts.net:18443",
      wsUrl: "wss://congvc-x99.taila6fa8a.ts.net:18443/ws",
      appUrl: "https://congvc-x99.taila6fa8a.ts.net:18443",
    });
  });

  it("strips the leading api. label when deriving appUrl", () => {
    expect(
      parseRuntimeConfig(
        JSON.stringify({ schemaVersion: 1, apiUrl: "https://api.multica.ai" }),
      ),
    ).toEqual({
      schemaVersion: 1,
      apiUrl: "https://api.multica.ai",
      wsUrl: "wss://api.multica.ai/ws",
      appUrl: "https://multica.ai",
    });
  });

  it("derives ws for http api URLs", () => {
    expect(deriveWsUrl("http://localhost:8080")).toBe("ws://localhost:8080/ws");
  });

  it("accepts explicit appUrl and wsUrl", () => {
    expect(
      parseRuntimeConfig(
        JSON.stringify({
          schemaVersion: 1,
          apiUrl: "https://api.example.com/",
          wsUrl: "wss://ws.example.com/socket/",
          appUrl: "https://app.example.com/",
        }),
      ),
    ).toEqual({
      schemaVersion: 1,
      apiUrl: "https://api.example.com",
      wsUrl: "wss://ws.example.com/socket",
      appUrl: "https://app.example.com",
    });
  });

  it("rejects invalid JSON", () => {
    expect(() => parseRuntimeConfig("{")).toThrow(/Invalid desktop runtime config JSON/);
  });

  it("rejects unsupported schema versions", () => {
    expect(() =>
      parseRuntimeConfig(JSON.stringify({ schemaVersion: 2, apiUrl: "https://api.example.com" })),
    ).toThrow(/schemaVersion/);
  });

  it("rejects non-http api schemes", () => {
    expect(() =>
      parseRuntimeConfig(JSON.stringify({ schemaVersion: 1, apiUrl: "file:///tmp/multica" })),
    ).toThrow(/apiUrl must use http or https/);
  });

  it("rejects non-ws websocket schemes", () => {
    expect(() =>
      parseRuntimeConfig(
        JSON.stringify({
          schemaVersion: 1,
          apiUrl: "https://api.example.com",
          wsUrl: "https://api.example.com/ws",
        }),
      ),
    ).toThrow(/wsUrl must use ws or wss/);
  });

  it("preserves electron-vite dev env precedence", () => {
    expect(
      runtimeConfigFromDevEnv({
        apiUrl: "http://dev-api.example.test:8080/",
        wsUrl: "ws://dev-api.example.test:8080/ws/",
        appUrl: "http://dev-app.example.test:3000/",
      }),
    ).toEqual({
      schemaVersion: 1,
      apiUrl: "http://dev-api.example.test:8080",
      wsUrl: "ws://dev-api.example.test:8080/ws",
      appUrl: "http://dev-app.example.test:3000",
    });
  });

  it("falls back to local web URL when dev apiUrl is localhost", () => {
    expect(runtimeConfigFromDevEnv({ apiUrl: "http://localhost:8080" })).toEqual({
      schemaVersion: 1,
      apiUrl: "http://localhost:8080",
      wsUrl: "ws://localhost:8080/ws",
      appUrl: "http://localhost:3000",
    });
  });

  it("derives dev appUrl by stripping the leading api. label", () => {
    // When the dev renderer is pointed at a remote backend (e.g. a test
    // environment), copy-link / share URLs must reflect that environment's
    // public web host, not the api host. Multica's convention exposes the
    // api at `api.<web-host>`, so stripping the leading label gives the
    // right web origin without a separate VITE_APP_URL.
    expect(
      runtimeConfigFromDevEnv({ apiUrl: "https://api.test.multica.ai" }),
    ).toEqual({
      schemaVersion: 1,
      apiUrl: "https://api.test.multica.ai",
      wsUrl: "wss://api.test.multica.ai/ws",
      appUrl: "https://test.multica.ai",
    });
  });

  it("dev VITE_APP_URL still wins over apiUrl-derived value", () => {
    expect(
      runtimeConfigFromDevEnv({
        apiUrl: "https://api.test.multica.ai",
        appUrl: "https://staging.multica.ai",
      }),
    ).toEqual({
      schemaVersion: 1,
      apiUrl: "https://api.test.multica.ai",
      wsUrl: "wss://api.test.multica.ai/ws",
      appUrl: "https://staging.multica.ai",
    });
  });
});

describe("serverSlug", () => {
  it("turns dots and the port separator into dashes", () => {
    // The slug becomes a directory name (`Multica-<slug>`), so anything the
    // filesystem dislikes must be replaced — `:` is illegal on Windows.
    expect(serverSlug("http://10.1.6.137:3100")).toBe("10-1-6-137-3100");
  });

  it("keeps hosts without a port readable", () => {
    expect(serverSlug("https://api.multica.ai")).toBe("api-multica-ai");
  });

  it("is case-insensitive and ignores trailing slashes", () => {
    expect(serverSlug("HTTPS://API.Multica.AI/")).toBe("api-multica-ai");
  });

  it("keys distinct ports apart", () => {
    // Two daemons of one host on different ports are distinct servers with
    // separate accounts; collapsing them would share one userData directory.
    expect(serverSlug("http://10.1.6.137:3100")).not.toBe(
      serverSlug("http://10.1.6.137:3180"),
    );
  });

  it("falls back to a literal for unparseable input", () => {
    expect(serverSlug("not a url")).toBe("local");
    expect(serverSlug("")).toBe("local");
  });
});

describe("isOfficialServer", () => {
  it("accepts the hosted API URL with cosmetic noise", () => {
    expect(isOfficialServer("https://api.multica.ai")).toBe(true);
    expect(isOfficialServer("https://api.multica.ai/")).toBe(true);
    expect(isOfficialServer("HTTPS://API.MULTICA.AI")).toBe(true);
  });

  it("rejects self-hosted addresses", () => {
    expect(isOfficialServer("http://10.1.6.137:3100")).toBe(false);
    expect(isOfficialServer("https://api.test.multica.ai")).toBe(false);
  });

  it("rejects the plain-http form of the hosted host", () => {
    // `http://api.multica.ai` is a different trust boundary (no TLS), so it
    // must not inherit the official instance's userData directory.
    expect(isOfficialServer("http://api.multica.ai")).toBe(false);
  });

  it("rejects garbage instead of throwing", () => {
    expect(isOfficialServer("nope")).toBe(false);
    expect(isOfficialServer("")).toBe(false);
  });
});
