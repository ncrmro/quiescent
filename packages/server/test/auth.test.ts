import { describe, expect, test } from "vitest";
import { createBearerTokenAuthAdapter, extractBearerOrApiToken } from "../src/auth.ts";

describe("createBearerTokenAuthAdapter", () => {
  const adapter = createBearerTokenAuthAdapter({
    apiTokens: ["static-api-token-123"],
    verifyPkceToken: async (token) =>
      token === "valid-pkce-bearer"
        ? { id: "pkce-user@acme.test", name: "PKCE User", email: "pkce-user@acme.test", canPush: true }
        : null,
  });

  test("extracts Authorization: Bearer and X-API-Key headers", () => {
    expect(
      extractBearerOrApiToken(
        new Request("http://localhost/api/search/live", {
          headers: { Authorization: "Bearer my-token" },
        }),
      ),
    ).toEqual({ token: "my-token", header: "authorization" });

    expect(
      extractBearerOrApiToken(
        new Request("http://localhost/api/search/live", {
          headers: { "X-API-Key": "key-456" },
        }),
      ),
    ).toEqual({ token: "key-456", header: "x-api-key" });
  });

  test("authenticates valid PKCE Bearer token and API token", async () => {
    const pkce = await adapter.authenticate(
      new Request("http://localhost/api/search/live", {
        headers: { Authorization: "Bearer valid-pkce-bearer" },
      }),
    );
    expect(pkce?.authMethod).toBe("pkce");
    expect(pkce?.user.id).toBe("pkce-user@acme.test");

    const api = await adapter.authenticate(
      new Request("http://localhost/api/search/live", {
        headers: { Authorization: "Bearer static-api-token-123" },
      }),
    );
    expect(api?.authMethod).toBe("api-token");
    expect(api?.user.id).toBe("api-token-1");
  });

  test("fails closed when header is missing or token is invalid", async () => {
    expect(await adapter.authenticate(new Request("http://localhost/api/search/live"))).toBeNull();
    expect(
      await adapter.authenticate(
        new Request("http://localhost/api/search/live", {
          headers: { Authorization: "Bearer invalid-token" },
        }),
      ),
    ).toBeNull();
  });
});
