// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

import { createServiceClient } from "./service";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("createServiceClient", () => {
  it("refuses to run without the service-role key", () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");

    expect(() => createServiceClient()).toThrow("SUPABASE_SERVICE_ROLE_KEY is not set");
  });

  it("creates a client when the key is set", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");

    expect(typeof createServiceClient().from).toBe("function");
  });

  it("refuses to run in a browser, where the key must never be", () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");
    vi.stubGlobal("window", {});

    expect(() => createServiceClient()).toThrow("only be created on the server");
  });
});
