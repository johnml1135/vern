import { describe, expect, it, vi } from "vitest";
import { fetchWithRetry } from "./fetch-pangloss.mjs";

const res = (status: number, body = "") => new Response(body, { status });

describe("fetchWithRetry", () => {
  it("retries transient HTTP 5xx and 429 responses with exponential backoff", async () => {
    const fetchImpl = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(res(503))
      .mockResolvedValueOnce(res(429))
      .mockResolvedValueOnce(res(500))
      .mockResolvedValueOnce(res(200, "ok"));
    const delays: number[] = [];
    const out = await fetchWithRetry("https://example.test/LICENSE", {
      fetchImpl,
      sleep: async (ms: number) => void delays.push(ms),
      warn: () => {},
    });
    expect(out.status).toBe(200);
    expect(await out.text()).toBe("ok");
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(delays).toEqual([1000, 2000, 4000]);
  });

  it("retries network errors and throws after exhausting attempts", async () => {
    const fetchImpl = vi
      .fn<() => Promise<Response>>()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockRejectedValueOnce(new TypeError("reset"));
    const delays: number[] = [];
    await expect(
      fetchWithRetry("https://example.test/NOTICE", {
        attempts: 2,
        fetchImpl,
        sleep: async (ms: number) => void delays.push(ms),
        warn: () => {},
      }),
    ).rejects.toThrow("reset");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(delays).toEqual([1000]);
  });

  it("returns the last 5xx response once retries are exhausted", async () => {
    const fetchImpl = vi.fn<() => Promise<Response>>().mockResolvedValue(res(503));
    const delays: number[] = [];
    const out = await fetchWithRetry("https://example.test/NOTICE", {
      fetchImpl,
      sleep: async (ms: number) => void delays.push(ms),
      warn: () => {},
    });
    expect(out.status).toBe(503);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(delays).toEqual([1000, 2000, 4000]);
  });

  it("fails fast without retrying on HTTP 404 or other non-429 4xx responses", async () => {
    for (const status of [400, 403, 404]) {
      const fetchImpl = vi.fn<() => Promise<Response>>().mockResolvedValue(res(status));
      const sleep = vi.fn(async () => {});
      const out = await fetchWithRetry("https://example.test/missing", {
        fetchImpl,
        sleep,
        warn: () => {},
      });
      expect(out.status).toBe(status);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    }
  });

  it("cancels retryable response bodies before retrying and handles non-Error rejections", async () => {
    const cancel = vi.fn(async () => {});
    const retryable = {
      ok: false,
      status: 503,
      body: { cancel },
    } as unknown as Response;
    const fetchImpl = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(retryable)
      .mockRejectedValueOnce("socket closed")
      .mockResolvedValueOnce(res(200, "ok"));
    const warnings: string[] = [];
    const out = await fetchWithRetry("https://example.test/LICENSE", {
      fetchImpl,
      sleep: async () => {},
      warn: (msg: string) => void warnings.push(msg),
    });
    expect(out.status).toBe(200);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(warnings.some((w) => w.includes("socket closed"))).toBe(true);
  });
});
