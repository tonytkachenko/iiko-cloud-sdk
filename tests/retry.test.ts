import { afterEach, describe, expect, it, vi } from "vitest";
import { IikoError, IikoNetworkError, IikoRateLimitError, IikoTimeoutError } from "../src/index.js";
import { fakeIiko, hang, json, jwt, makeClient, ORG } from "./helpers.js";

const organizations = { correlationId: "c", organizations: [] };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("retries", () => {
  it("retries a 429 for reads and writes alike, resending the same body", async () => {
    for (const run of [
      (client: ReturnType<typeof makeClient>) =>
        client.transport.organizations.list({ returnAdditionalInfo: true }),
      (client: ReturnType<typeof makeClient>) =>
        client.transport.deliveries.cancel({ organizationId: ORG, orderId: ORG }),
    ]) {
      const answers = [
        json({ message: "slow down" }, 429),
        json({ message: "slow down" }, 429),
        { ok: true },
      ];
      const iiko = fakeIiko(() => answers.shift()!);
      const client = makeClient(iiko.fetch, { retries: 3, retryBaseMs: 1 });

      await expect(run(client)).resolves.toEqual({ ok: true });
      expect(iiko.api()).toHaveLength(3);
      expect(new Set(iiko.api().map((call) => JSON.stringify(call.body))).size).toBe(1);
    }
  });

  it("gives up after `retries` attempts and surfaces the 429", async () => {
    const iiko = fakeIiko(() => json({ message: "slow down" }, 429, { "retry-after": "0" }));
    const client = makeClient(iiko.fetch, { retries: 2 });

    const error = (await client.transport.organizations
      .list()
      .catch((caught: unknown) => caught)) as IikoRateLimitError;

    expect(error).toBeInstanceOf(IikoRateLimitError);
    expect(error).toMatchObject({
      attempt: 2,
      outcome: "rejected",
      retryable: true,
      retryAfterMs: 0,
    });
    expect(iiko.api()).toHaveLength(3);
  });

  it("waits Retry-After seconds before resending", async () => {
    vi.useFakeTimers();
    const answers = [json({}, 429, { "retry-after": "2" }), { ok: true }];
    const iiko = fakeIiko(() => answers.shift()!);
    const client = makeClient(iiko.fetch, { retries: 3, retryBaseMs: 100 });

    const result = client.transport.organizations.list();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(iiko.api()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual({ ok: true });
    expect(iiko.api()).toHaveLength(2);
  });

  it("does not sleep when Retry-After exceeds retryMaxDelayMs", async () => {
    const iiko = fakeIiko(() => json({ message: "slow down" }, 429, { "retry-after": "120" }));
    const client = makeClient(iiko.fetch, { retries: 3, retryMaxDelayMs: 1_000 });

    const error = (await client.transport.organizations
      .list()
      .catch((caught: unknown) => caught)) as IikoRateLimitError;

    expect(error).toBeInstanceOf(IikoRateLimitError);
    expect(error).toMatchObject({ status: 429, retryAfterMs: 120_000 });
    expect(iiko.api()).toHaveLength(1);
  });

  it("caps exponential backoff at retryMaxDelayMs", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const answers = [
      json({}, 429),
      json({}, 429),
      json({}, 429),
      { correlationId: "c", organizations: [] },
    ];
    const iiko = fakeIiko(() => answers.shift()!);
    const client = makeClient(iiko.fetch, {
      retries: 3,
      retryBaseMs: 100,
      retryMaxDelayMs: 250,
    });

    const result = client.transport.organizations.list();
    await vi.advanceTimersByTimeAsync(0);
    expect(iiko.api()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(109);
    expect(iiko.api()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(iiko.api()).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(219);
    expect(iiko.api()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(iiko.api()).toHaveLength(3);

    await vi.advanceTimersByTimeAsync(249);
    expect(iiko.api()).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(iiko.api()).toHaveLength(4);

    await expect(result).resolves.toHaveProperty("organizations");
  });

  it("does not retry when the retry delay cannot fit within the deadline", async () => {
    const iiko = fakeIiko(() => json({ message: "slow down" }, 429, { "retry-after": "2" }));
    const client = makeClient(iiko.fetch, { retries: 3, deadlineMs: 1_000 });

    const error = (await client.transport.organizations
      .list()
      .catch((caught: unknown) => caught)) as IikoRateLimitError;

    expect(error).toBeInstanceOf(IikoRateLimitError);
    expect(iiko.api()).toHaveLength(1);
  });

  it("stops retrying when the remaining deadline is too short", async () => {
    vi.useFakeTimers();
    const iiko = fakeIiko(() => json({ message: "slow down" }, 429, { "retry-after": "1" }));
    const client = makeClient(iiko.fetch, { retries: 5, deadlineMs: 1_500 });

    const result = client.transport.organizations.list().catch((caught: unknown) => caught);

    await vi.advanceTimersByTimeAsync(0);
    expect(iiko.api()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    const error = await result;

    expect(error).toBeInstanceOf(IikoRateLimitError);
    expect(iiko.api()).toHaveLength(2);
  });

  it("waits until an HTTP-date Retry-After", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const answers = [
      json({}, 429, { "retry-after": new Date(Date.now() + 2_000).toUTCString() }),
      { ok: true },
    ];
    const iiko = fakeIiko(() => answers.shift()!);
    const client = makeClient(iiko.fetch, { retries: 3, retryBaseMs: 100 });

    const result = client.transport.organizations.list();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(iiko.api()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual({ ok: true });
  });

  it.each([500, 502, 503, 408])("does not retry HTTP %i", async (status) => {
    const iiko = fakeIiko(() => json({ message: "boom" }, status));
    const client = makeClient(iiko.fetch, { retries: 3, retryBaseMs: 1 });

    await expect(client.transport.organizations.list()).rejects.toMatchObject({ status });
    expect(iiko.api()).toHaveLength(1);
  });

  it("exposes Retry-After on a 5xx without retrying it", async () => {
    const iiko = fakeIiko(() => json({ message: "boom" }, 503, { "retry-after": "5" }));
    const client = makeClient(iiko.fetch, { retries: 3, retryBaseMs: 1 });

    const error = await client.transport.organizations.list().catch((caught: unknown) => caught);

    expect(error).toMatchObject({ status: 503, retryAfterMs: 5000 });
    expect(iiko.api()).toHaveLength(1);
  });

  it("gives token and API 429s separate retry budgets", async () => {
    let tokenCalls = 0;
    let apiCalls = 0;
    const events: [string, number, number | undefined][] = [];
    const iiko = fakeIiko(
      () => {
        apiCalls++;
        return apiCalls === 1
          ? json({ message: "slow down" }, 429, { "retry-after": "0" })
          : organizations;
      },
      {
        token: () => {
          tokenCalls++;
          return tokenCalls === 1
            ? json({ message: "slow down" }, 429, { "retry-after": "0" })
            : { token: jwt(Date.now() + 3_600_000) };
        },
      },
    );
    const client = makeClient(iiko.fetch, {
      retries: 1,
      retryBaseMs: 1,
      onAttempt: (event) => events.push([event.path, event.attempt, event.status]),
    });

    await expect(client.transport.organizations.list()).resolves.toEqual(organizations);

    expect(iiko.tokenRequests()).toBe(2);
    expect(iiko.api()).toHaveLength(2);
    expect(events).toEqual([
      ["/api/v2/access_token", 0, 429],
      ["/api/v2/access_token", 1, 200],
      ["/api/1/organizations", 0, 429],
      ["/api/1/organizations", 1, 200],
    ]);
  });

  it("wraps network failures without retrying", async () => {
    let attempts = 0;
    const iiko = fakeIiko(() => {
      attempts++;
      throw new TypeError("fetch failed");
    });
    const client = makeClient(iiko.fetch, { retries: 3 });

    const error = (await client.transport.organizations
      .list()
      .catch((caught: unknown) => caught)) as IikoNetworkError;

    expect(error).toBeInstanceOf(IikoNetworkError);
    expect(error).toMatchObject({ attempt: 0, outcome: "unknown", retryable: false });
    expect(attempts).toBe(1);
  });
});

describe("timeouts and cancellation", () => {
  it("sends the Timeout header, including the per-call override", async () => {
    const iiko = fakeIiko(() => organizations);
    const client = makeClient(iiko.fetch, { timeoutSec: 30 });

    await client.transport.organizations.list();
    await client.transport.organizations.list({}, { timeoutSec: 10 });

    expect(iiko.api()[0]?.headers.get("timeout")).toBe("30");
    expect(iiko.api()[1]?.headers.get("timeout")).toBe("10");
  });

  it("rejects an invalid per-call deadline before sending", async () => {
    for (const deadlineMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 3_600_001]) {
      const iiko = fakeIiko(() => organizations);
      const client = makeClient(iiko.fetch);

      await expect(client.transport.organizations.list({}, { deadlineMs })).rejects.toThrow(
        TypeError,
      );
      expect(iiko.calls).toHaveLength(0);
    }
  });

  it("aborts an attempt at the overall deadline", async () => {
    vi.useFakeTimers();
    const iiko = fakeIiko((_call, signal) => hang(signal));
    const client = makeClient(iiko.fetch, { timeoutSec: 10, deadlineMs: 1_000 });
    let settled = false;
    const result = client.transport.organizations
      .list()
      .catch((error: unknown) => error)
      .then((value) => {
        settled = true;
        return value;
      });

    await vi.advanceTimersByTimeAsync(999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await result;

    expect(error).toBeInstanceOf(IikoTimeoutError);
    expect(error).toMatchObject({ outcome: "unknown", retryable: false, attempt: 0 });
  });

  it("lets a per-call deadline override the client deadline", async () => {
    vi.useFakeTimers();
    const iiko = fakeIiko((_call, signal) => hang(signal));
    const client = makeClient(iiko.fetch, { timeoutSec: 10, deadlineMs: 10_000 });
    let settled = false;
    const result = client.transport.organizations
      .list({}, { deadlineMs: 500 })
      .catch((error: unknown) => error)
      .then((value) => {
        settled = true;
        return value;
      });

    await vi.advanceTimersByTimeAsync(499);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBeInstanceOf(IikoTimeoutError);
  });

  it("rejects an invalid per-call timeout before sending", async () => {
    for (const timeoutSec of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const iiko = fakeIiko(() => organizations);
      const client = makeClient(iiko.fetch);

      await expect(client.transport.organizations.list({}, { timeoutSec })).rejects.toThrow(
        'iiko: option "timeoutSec" must be a positive integer',
      );
      expect(iiko.calls).toHaveLength(0);
    }
  });

  it("gives up 5 s after the server timeout", async () => {
    vi.useFakeTimers();
    const iiko = fakeIiko((_call, signal) => hang(signal));
    const client = makeClient(iiko.fetch, { timeoutSec: 10 });

    let settled = false;
    const result = client.transport.organizations
      .list()
      .catch((error: unknown) => error)
      .then((value) => {
        settled = true;
        return value;
      });
    await vi.advanceTimersByTimeAsync(14_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    const error = await result;
    expect(error).toBeInstanceOf(IikoTimeoutError);
    expect(error).toMatchObject({ attempt: 0, outcome: "unknown", retryable: false });
  });

  it("does not send a request when the signal is already aborted", async () => {
    const iiko = fakeIiko(() => organizations);
    const client = makeClient(iiko.fetch);
    const controller = new AbortController();
    controller.abort();

    await expect(
      client.transport.organizations.list({}, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(iiko.calls).toHaveLength(0);
  });

  it("does not use a cached token for an already aborted request", async () => {
    const iiko = fakeIiko(() => organizations);
    const client = makeClient(iiko.fetch);
    await client.transport.organizations.list();

    const controller = new AbortController();
    controller.abort();

    await expect(
      client.transport.organizations.list({}, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(iiko.tokenRequests()).toBe(1);
    expect(iiko.api()).toHaveLength(1);
  });

  it("lets the caller abort without wrapping the error", async () => {
    const iiko = fakeIiko((_call, signal) => hang(signal));
    const client = makeClient(iiko.fetch);
    const controller = new AbortController();

    const promise = client.transport.organizations.list({}, { signal: controller.signal });
    controller.abort();

    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    await expect(promise).rejects.not.toBeInstanceOf(IikoNetworkError);
  });

  it("lets the caller abort an in-flight HTTP attempt without wrapping the error", async () => {
    let requestStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      requestStarted = resolve;
    });
    let apiCalls = 0;
    const iiko = fakeIiko((_call, signal) => {
      apiCalls++;
      if (apiCalls === 1) return organizations;
      requestStarted();
      return hang(signal);
    });
    const client = makeClient(iiko.fetch);
    await client.transport.organizations.list();

    const controller = new AbortController();
    const promise = client.transport.organizations.list({}, { signal: controller.signal });
    await started;
    controller.abort();

    const error = await promise.catch((caught: unknown) => caught);
    expect(error).toMatchObject({ name: "AbortError" });
    expect(error).not.toBeInstanceOf(IikoError);
  });

  it("stops a 429 backoff as soon as the caller aborts", async () => {
    vi.useFakeTimers();
    const iiko = fakeIiko(() => json({ message: "slow down" }, 429, { "retry-after": "30" }));
    const client = makeClient(iiko.fetch, { retries: 3 });
    const controller = new AbortController();
    let settled = false;
    const result = client.transport.organizations
      .list({}, { signal: controller.signal })
      .catch((error: unknown) => error)
      .then((value) => {
        settled = true;
        return value;
      });

    await vi.advanceTimersByTimeAsync(1);
    expect(iiko.api()).toHaveLength(1);

    controller.abort();
    await vi.advanceTimersByTimeAsync(0);

    expect(settled).toBe(true);
    await expect(result).resolves.toMatchObject({ name: "AbortError" });
    expect(iiko.api()).toHaveLength(1);
  });

  it("applies the per-call timeout to the token request", async () => {
    vi.useFakeTimers();
    const iiko = fakeIiko(() => organizations, { token: (_call, signal) => hang(signal) });
    const client = makeClient(iiko.fetch, { timeoutSec: 30 });
    let settled = false;
    const result = client.transport.organizations
      .list({}, { timeoutSec: 1 })
      .catch((error: unknown) => error)
      .then((value) => {
        settled = true;
        return value;
      });

    await vi.advanceTimersByTimeAsync(5_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);

    expect(settled).toBe(true);
    await expect(result).resolves.toBeInstanceOf(IikoTimeoutError);
    expect(iiko.api()).toHaveLength(0);
  });

  it("does not sleep when the signal is already aborted during a 429", async () => {
    const controller = new AbortController();
    const iiko = fakeIiko(() => json({ message: "slow down" }, 429, { "retry-after": "30" }));
    const client = makeClient(iiko.fetch, {
      retries: 3,
      onAttempt: (event) => {
        if (event.status === 429) controller.abort();
      },
    });

    await expect(
      client.transport.organizations.list({}, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(iiko.api()).toHaveLength(1);
  });
});

describe("observability", () => {
  it("sends a User-Agent with the SDK name, overridable", async () => {
    const iiko = fakeIiko(() => organizations);
    await makeClient(iiko.fetch).transport.organizations.list();
    expect(iiko.api()[0]?.headers.get("user-agent")).toMatch(/^iiko-cloud-sdk\//);
    expect(iiko.calls[0]?.headers.get("user-agent")).toMatch(/^iiko-cloud-sdk\//);

    const custom = fakeIiko(() => organizations);
    await makeClient(custom.fetch, { userAgent: "my-bot/2" }).transport.organizations.list();
    expect(custom.api()[0]?.headers.get("user-agent")).toBe("my-bot/2");
  });
});
