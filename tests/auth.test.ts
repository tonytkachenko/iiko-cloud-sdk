import { afterEach, describe, expect, it, vi } from "vitest";

import { tokenExpiryMs } from "../src/core/auth.js";
import {
  IikoAuthError,
  IikoForbiddenError,
  IikoNetworkError,
  IikoRateLimitError,
  IikoServerError,
  IikoTimeoutError,
} from "../src/index.js";
import { fakeIiko, hang, json, jwt, makeClient } from "./helpers.js";

const organizations = { correlationId: "c", organizations: [] };

afterEach(() => {
  vi.useRealTimers();
});

describe("auth", () => {
  it("adds a bearer token and reuses it", async () => {
    const iiko = fakeIiko(() => organizations);
    const client = makeClient(iiko.fetch);

    await client.transport.organizations.list();
    await client.transport.organizations.list();

    expect(iiko.tokenRequests()).toBe(1);
    expect(iiko.api()[0]?.headers.get("authorization")).toMatch(/^Bearer /);
  });

  it("issues one token request for parallel calls", async () => {
    const iiko = fakeIiko(() => organizations);
    const client = makeClient(iiko.fetch);

    await Promise.all([
      client.transport.organizations.list(),
      client.transport.terminalGroups.list({ organizationIds: ["org-1"] }),
      client.transport.organizations.getById("org-1"),
    ]);

    expect(iiko.tokenRequests()).toBe(1);
  });

  it("rejects a caller abort while the token request is pending", async () => {
    let tokenSignal: AbortSignal | undefined;
    const iiko = fakeIiko(() => organizations, {
      token: (_call, signal) => {
        tokenSignal = signal;
        return hang(signal);
      },
    });
    const client = makeClient(iiko.fetch, { timeoutSec: 10 });
    const controller = new AbortController();
    const promise = client.transport.organizations.list({}, { signal: controller.signal });

    await vi.waitFor(() => expect(iiko.tokenRequests()).toBe(1));
    controller.abort();

    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(tokenSignal?.aborted).toBe(true));
    expect(iiko.tokenRequests()).toBe(1);
    expect(iiko.api()).toHaveLength(0);
  });

  it("aborting one waiter does not cancel the shared token request", async () => {
    let releaseToken!: (response: Response) => void;
    let tokenSignal: AbortSignal | undefined;
    const tokenPromise = new Promise<Response>((resolve) => {
      releaseToken = resolve;
    });
    const iiko = fakeIiko(() => organizations, {
      token: (_call, signal) => {
        tokenSignal = signal;
        return tokenPromise;
      },
    });
    const client = makeClient(iiko.fetch);
    const controller = new AbortController();
    const first = client.transport.organizations.list({}, { signal: controller.signal });
    const second = client.transport.organizations.list();

    await vi.waitFor(() => expect(iiko.tokenRequests()).toBe(1));
    controller.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    expect(tokenSignal?.aborted).toBe(false);

    releaseToken(json({ correlationId: "t", token: jwt(Date.now() + 3_600_000) }));
    await expect(second).resolves.toHaveProperty("organizations");
  });

  it("aborting the last waiter cancels the shared token request", async () => {
    let tokenSignal: AbortSignal | undefined;
    const iiko = fakeIiko(() => organizations, {
      token: (_call, signal) => {
        tokenSignal = signal;
        return hang(signal);
      },
    });
    const client = makeClient(iiko.fetch);
    const firstController = new AbortController();
    const secondController = new AbortController();
    const first = client.transport.organizations.list({}, { signal: firstController.signal });
    const second = client.transport.organizations.list({}, { signal: secondController.signal });

    await vi.waitFor(() => expect(iiko.tokenRequests()).toBe(1));
    firstController.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    expect(tokenSignal?.aborted).toBe(false);

    secondController.abort();
    await expect(second).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(tokenSignal?.aborted).toBe(true));
  });

  it("converts a deadline during token fetch to IikoTimeoutError", async () => {
    vi.useFakeTimers();
    let tokenSignal: AbortSignal | undefined;
    const iiko = fakeIiko(() => organizations, {
      token: (_call, signal) => {
        tokenSignal = signal;
        return hang(signal);
      },
    });
    const client = makeClient(iiko.fetch, { timeoutSec: 10, deadlineMs: 1_000 });
    const result = client.transport.organizations.list().catch((caught: unknown) => caught);

    await vi.advanceTimersByTimeAsync(0);
    expect(iiko.tokenRequests()).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    const error = await result;

    expect(error).toBeInstanceOf(IikoTimeoutError);
    expect(error).toMatchObject({ outcome: "unknown", retryable: false, attempt: 0 });
    expect(tokenSignal?.aborted).toBe(true);
  });

  it("refreshes on 401 and replays the request once", async () => {
    let protectedCalls = 0;
    const iiko = fakeIiko(() =>
      ++protectedCalls === 1 ? json({ errorDescription: "token expired" }, 401) : organizations,
    );
    const client = makeClient(iiko.fetch);

    const result = await client.transport.organizations.list();

    expect(result.organizations).toEqual([]);
    expect(iiko.tokenRequests()).toBe(2);
    expect(protectedCalls).toBe(2);
  });

  it("keeps a token refreshed by another call when a late 401 arrives", async () => {
    const expiry = Date.now() + 3_600_000;
    const token1 = jwt(expiry);
    const token2 = jwt(expiry + 1_000);
    const token3 = jwt(expiry + 2_000);
    let tokenCalls = 0;
    let staleCalls = 0;
    let releaseLate401!: () => void;
    const late401 = new Promise<void>((resolve) => {
      releaseLate401 = resolve;
    });
    const iiko = fakeIiko(
      async (call) => {
        if (call.headers.get("authorization") !== `Bearer ${token1}`) return organizations;
        if (++staleCalls === 1) return json({ errorDescription: "token expired" }, 401);
        await late401;
        return json({ errorDescription: "token expired" }, 401);
      },
      {
        token: () => {
          tokenCalls++;
          const token = tokenCalls === 1 ? token1 : tokenCalls === 2 ? token2 : token3;
          return json({ token });
        },
      },
    );
    const client = makeClient(iiko.fetch);

    const first = client.transport.organizations.list();
    const second = client.transport.organizations.list();

    await vi.waitFor(() =>
      expect(
        iiko.api().some((call) => call.headers.get("authorization") === `Bearer ${token2}`),
      ).toBe(true),
    );
    releaseLate401();
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(iiko.tokenRequests()).toBe(2);
    expect(
      iiko.api().filter((call) => call.headers.get("authorization") === `Bearer ${token2}`),
    ).toHaveLength(2);
  });

  it("refreshes and replays on 402 and 423", async () => {
    for (const status of [402, 423]) {
      let protectedCalls = 0;
      const iiko = fakeIiko(() =>
        ++protectedCalls === 1
          ? json({ errorDescription: "retry with a new token" }, status)
          : organizations,
      );
      const client = makeClient(iiko.fetch);

      const result = await client.transport.organizations.list();

      expect(result.organizations).toEqual([]);
      expect(iiko.tokenRequests()).toBe(2);
      expect(protectedCalls).toBe(2);
    }
  });

  it("gives up after one replay on 402 and 423", async () => {
    for (const status of [402, 423]) {
      const iiko = fakeIiko(() => json({ errorDescription: "still blocked" }, status));
      const client = makeClient(iiko.fetch);

      await expect(client.transport.organizations.list()).rejects.toMatchObject({ status });
      expect(iiko.tokenRequests()).toBe(2);
      expect(iiko.api()).toHaveLength(2);
    }
  });

  it("does not replay a 403 and keeps it an IikoAuthError", async () => {
    const iiko = fakeIiko(() => json({ errorDescription: "forbidden" }, 403));
    const client = makeClient(iiko.fetch);

    const error = await client.transport.organizations.list().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IikoForbiddenError);
    expect(error).toBeInstanceOf(IikoAuthError);
    expect(error).toMatchObject({ name: "IikoForbiddenError", status: 403 });
    expect(iiko.tokenRequests()).toBe(1);
    expect(iiko.api()).toHaveLength(1);
  });

  it("gives up when the replay is rejected too", async () => {
    const iiko = fakeIiko(() => json({ errorDescription: "Unauthorized" }, 401));
    const client = makeClient(iiko.fetch);

    await expect(client.transport.organizations.list()).rejects.toMatchObject({ status: 401 });
    expect(iiko.tokenRequests()).toBe(2);
  });

  it.each([401, 402, 423])("does not replay %i from the token endpoint", async (status) => {
    const iiko = fakeIiko(() => organizations, {
      token: json({ errorDescription: "bad credentials" }, status),
    });
    const client = makeClient(iiko.fetch);

    await expect(client.transport.organizations.list()).rejects.toMatchObject({
      name: "IikoAuthError",
      status,
    });
    expect(iiko.tokenRequests()).toBe(1);
    expect(iiko.api()).toHaveLength(0);
  });

  it("refreshes a token that is about to expire", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const iiko = fakeIiko(() => organizations);
    const client = makeClient(iiko.fetch);

    await client.transport.organizations.list();
    await client.transport.organizations.list();
    expect(iiko.tokenRequests()).toBe(1);

    vi.setSystemTime(Date.now() + 56 * 60_000); // token lives 60 min, refreshed 5 min early
    await client.transport.organizations.list();
    expect(iiko.tokenRequests()).toBe(2);
    vi.useRealTimers();
  });

  it("does not refetch a short-lived token on every call", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const iiko = fakeIiko(() => organizations, {
      token: { token: jwt(Date.now() + 4 * 60_000) },
    });
    const client = makeClient(iiko.fetch);

    await client.transport.organizations.list();
    await client.transport.organizations.list();
    expect(iiko.tokenRequests()).toBe(1);

    vi.setSystemTime(Date.now() + 121_000); // past the halved margin
    await client.transport.organizations.list();
    expect(iiko.tokenRequests()).toBe(2);
    vi.useRealTimers();
  });

  it("caches a token whose expiry is already past to survive clock skew", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const iiko = fakeIiko(() => organizations, {
      token: { token: jwt(Date.now() - 60_000) },
    });
    const client = makeClient(iiko.fetch);

    await client.transport.organizations.list();
    await client.transport.organizations.list();
    expect(iiko.tokenRequests()).toBe(1);

    vi.setSystemTime(Date.now() + 31_000);
    await client.transport.organizations.list();
    expect(iiko.tokenRequests()).toBe(2);
    vi.useRealTimers();
  });

  it("reports a rejected token request as an auth error", async () => {
    const iiko = fakeIiko(() => organizations, {
      token: json({ errorDescription: "bad credentials" }, 401),
    });
    const client = makeClient(iiko.fetch);

    await expect(client.transport.organizations.list()).rejects.toBeInstanceOf(IikoAuthError);
    await expect(client.transport.organizations.list()).rejects.toMatchObject({
      message: "bad credentials",
    });
  });

  it("reports a token response without a token", async () => {
    const iiko = fakeIiko(() => organizations, { token: json({ correlationId: "c" }) });
    const client = makeClient(iiko.fetch);

    await expect(client.transport.organizations.list()).rejects.toThrow(/did not contain a token/);
  });

  it("keeps a token endpoint network failure as a network error", async () => {
    const client = makeClient(async () => {
      throw new TypeError("fetch failed");
    });

    await expect(client.transport.organizations.list()).rejects.toBeInstanceOf(IikoNetworkError);
  });

  it("retries a 429 from the token endpoint", async () => {
    let tokenCalls = 0;
    const iiko = fakeIiko(() => organizations, {
      token: () =>
        ++tokenCalls === 1
          ? json({ message: "slow down" }, 429, { "retry-after": "0" })
          : { token: jwt(Date.now() + 3_600_000) },
    });
    const client = makeClient(iiko.fetch, { retries: 2 });

    await expect(client.transport.organizations.list()).resolves.toHaveProperty("organizations");
    expect(iiko.tokenRequests()).toBe(2);
    expect(iiko.api()).toHaveLength(1);
  });

  it("surfaces a token endpoint 429 after the retry budget", async () => {
    const iiko = fakeIiko(() => organizations, {
      token: () => json({ message: "slow down" }, 429, { "retry-after": "0" }),
    });
    const client = makeClient(iiko.fetch, { retries: 2 });

    const error = await client.transport.organizations.list().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IikoRateLimitError);
    expect(error).toMatchObject({ status: 429, retryAfterMs: 0 });
    expect(iiko.tokenRequests()).toBe(3);
    expect(iiko.api()).toHaveLength(0);
  });

  it("does not retry a 5xx from the token endpoint and keeps its class", async () => {
    const iiko = fakeIiko(() => organizations, {
      token: json({ message: "boom" }, 503),
    });
    const client = makeClient(iiko.fetch, { retries: 3 });

    await expect(client.transport.organizations.list()).rejects.toBeInstanceOf(IikoServerError);
    expect(iiko.tokenRequests()).toBe(1);
    expect(iiko.api()).toHaveLength(0);
  });

  it("ignores a token whose expiry cannot be read", () => {
    expect(tokenExpiryMs("not-a-jwt")).toBeUndefined();
    expect(tokenExpiryMs("a.!!!.c")).toBeUndefined();
    expect(tokenExpiryMs(jwt(Date.now() + 3_600_000))).toBeGreaterThan(Date.now());
  });
});
