import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { pollAccessToken, type DeviceCodeResponse } from "../../src/services/github";

let fetchSpy: ReturnType<typeof vi.spyOn>;
let sleepSpy: ReturnType<typeof vi.spyOn>;

const deviceCode: DeviceCodeResponse = {
  device_code: "dc-test",
  user_code: "ABCD-1234",
  verification_uri: "https://github.com/login/device",
  expires_in: 900,
  interval: 0,
};

beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, "fetch");
  sleepSpy = vi.spyOn(Bun, "sleep").mockResolvedValue();
});

afterEach(() => {
  fetchSpy.mockRestore();
  sleepSpy.mockRestore();
});

describe("pollAccessToken", () => {
  test("returns access_token on first success", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ access_token: "gho_abc123", token_type: "bearer", scope: "read:user" }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    expect(await pollAccessToken(deviceCode)).toBe("gho_abc123");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  test("retries on HTTP non-ok and pending responses, then succeeds", async () => {
    fetchSpy
      .mockResolvedValueOnce(new Response("server error", { status: 500 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "authorization_pending" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ access_token: "gho_retry", token_type: "bearer", scope: "" }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        ),
      );
    expect(await pollAccessToken(deviceCode)).toBe("gho_retry");
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });
});
