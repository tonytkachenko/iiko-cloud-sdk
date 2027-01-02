import { afterEach, describe, expect, it, vi } from "vitest";
import {
  IikoCommandError,
  IikoTimeoutError,
  fromIikoDateUtc,
  toIikoDateUtc,
} from "../src/index.js";
import { fakeIiko, hang, makeClient, ORG } from "./helpers.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("office", () => {
  it("calls a generated Office method with its path and body", async () => {
    const iiko = fakeIiko(() => ({ products: [] }));
    const client = makeClient(iiko.fetch);

    await client.office.nomenclature.product.listV2({ limit: 1 });

    const call = iiko.api()[0];
    expect(call?.method).toBe("POST");
    expect(call?.path).toBe("/api/nomenclature/v2/product/list");
    expect(call?.body).toEqual({ limit: 1 });
  });
});

describe("call escape hatch", () => {
  it("reaches a deprecated operation by path", async () => {
    const iiko = fakeIiko(() => ({ id: "menu" }));
    const client = makeClient(iiko.fetch);

    await client.call("/api/2/menu/by_id", {
      externalMenuId: "menu-1",
      organizationIds: [ORG],
    });

    expect(iiko.api()[0]?.path).toBe("/api/2/menu/by_id");
  });

  it("sends an empty JSON body when an optional body is omitted", async () => {
    const iiko = fakeIiko(() => ({}));
    const client = makeClient(iiko.fetch);

    await client.call("/api/nomenclature/v1/product/list");

    expect(iiko.api()[0]?.body).toEqual({});
  });

  it("sends no body when the operation documents none", async () => {
    for (const path of ["/api/1/tips_types", "/api/2/menu"] as const) {
      const iiko = fakeIiko(() => ({}));
      const client = makeClient(iiko.fetch);

      await client.call(path);

      expect(iiko.api()[0]?.path).toBe(path);
      expect(iiko.api()[0]?.body).toBeUndefined();
    }
  });

  it("is typed by the spec paths", () => {
    const client = makeClient(fakeIiko().fetch);
    expect(typeof client.call).toBe("function");
    // @ts-expect-error unknown path
    void (() => client.call("/api/1/nope", {}));
  });
});

describe("commands.wait", () => {
  it("polls until Success", async () => {
    const states = [{ state: "InProgress" }, { state: "InProgress" }, { state: "Success" }];
    const iiko = fakeIiko(() => states.shift()!);
    const client = makeClient(iiko.fetch);

    await expect(
      client.transport.commands.wait(
        { organizationId: ORG, correlationId: "cmd-1" },
        { intervalMs: 1, timeoutMs: 50 },
      ),
    ).resolves.toEqual({ state: "Success" });
    expect(iiko.api()).toHaveLength(3);
  });

  it("uses a 2 s interval and a 120 s deadline by default", async () => {
    vi.useFakeTimers();
    const iiko = fakeIiko(() => ({ state: "InProgress" }));
    const client = makeClient(iiko.fetch);

    const result = client.transport.commands
      .wait({ organizationId: ORG, correlationId: "cmd-1" })
      .catch((error: unknown) => error);

    await vi.advanceTimersByTimeAsync(0);
    expect(iiko.api()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1_999);
    expect(iiko.api()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(iiko.api()).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(118_000);
    await expect(result).resolves.toBeInstanceOf(IikoTimeoutError);
  });

  it("reports every status through onProgress", async () => {
    const states = [{ state: "InProgress" }, { state: "Success" }];
    const iiko = fakeIiko(() => states.shift()!);
    const progress: unknown[] = [];
    const client = makeClient(iiko.fetch);

    await client.transport.commands.wait(
      { organizationId: ORG, correlationId: "cmd-1" },
      { intervalMs: 1, timeoutMs: 50, onProgress: (status) => progress.push(status) },
    );

    expect(progress).toEqual([{ state: "InProgress" }, { state: "Success" }]);
  });

  it("throws IikoCommandError with the reason and exception on state Error", async () => {
    const exception = { message: "front rejected" };
    const iiko = fakeIiko(() => ({ state: "Error", errorReason: "Table is busy", exception }));
    const client = makeClient(iiko.fetch);
    const progress: unknown[] = [];

    const error = await client.transport.commands
      .wait(
        { organizationId: ORG, correlationId: "cmd-1" },
        { intervalMs: 1, timeoutMs: 50, onProgress: (status) => progress.push(status) },
      )
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IikoCommandError);
    expect(error).toMatchObject({
      correlationId: "cmd-1",
      reason: "Table is busy",
      exception,
    });
    expect(progress).toHaveLength(1);
    expect(iiko.api()).toHaveLength(1);
  });

  it("throws IikoTimeoutError with the last status and elapsed time", async () => {
    vi.useFakeTimers();
    const iiko = fakeIiko(() => ({
      state: "InProgress",
      exception: { phone: "+7 999 123-45-67" },
    }));
    const client = makeClient(iiko.fetch);
    const result = client.transport.commands
      .wait({ organizationId: ORG, correlationId: "cmd-1" }, { intervalMs: 4, timeoutMs: 10 })
      .catch((caught: unknown) => caught);

    await vi.advanceTimersByTimeAsync(100);
    const error = await result;

    expect(error).toBeInstanceOf(IikoTimeoutError);
    expect(error).toMatchObject({ correlationId: "cmd-1" });
    expect((error as IikoTimeoutError).elapsedMs).toBeGreaterThan(0);
    expect((error as IikoTimeoutError).lastStatus).toMatchObject({ state: "InProgress" });
    expect(JSON.stringify((error as IikoTimeoutError).lastStatus)).not.toContain(
      "+7 999 123-45-67",
    );
  });

  it("aborts an in-flight status request at the overall deadline", async () => {
    vi.useFakeTimers();
    const iiko = fakeIiko((_call, signal) => hang(signal));
    const client = makeClient(iiko.fetch);
    let settled = false;
    const result = client.transport.commands
      .wait({ organizationId: ORG, correlationId: "cmd-1" }, { intervalMs: 10, timeoutMs: 50 })
      .catch((caught: unknown) => caught)
      .then((value) => {
        settled = true;
        return value;
      });

    await vi.advanceTimersByTimeAsync(0);
    expect(iiko.api()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(49);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await result;

    expect(error).toBeInstanceOf(IikoTimeoutError);
    expect(error).toMatchObject({ correlationId: "cmd-1" });
    expect((error as IikoTimeoutError).elapsedMs).toBeGreaterThanOrEqual(50);
    expect(iiko.api()).toHaveLength(1);
  });

  it("aborts an in-flight status request when the caller signal aborts", async () => {
    vi.useFakeTimers();
    const iiko = fakeIiko((_call, signal) => hang(signal));
    const client = makeClient(iiko.fetch);
    const controller = new AbortController();
    const result = client.transport.commands
      .wait(
        { organizationId: ORG, correlationId: "cmd-1" },
        { intervalMs: 1_000, timeoutMs: 30_000, signal: controller.signal },
      )
      .catch((caught: unknown) => caught);

    await vi.advanceTimersByTimeAsync(0);
    expect(iiko.api()).toHaveLength(1);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    const error = await result;

    expect(error).toMatchObject({ name: "AbortError" });
    expect(error).not.toBeInstanceOf(IikoTimeoutError);
    expect(iiko.api()).toHaveLength(1);
  });

  it("stops polling when the caller aborts during the interval", async () => {
    vi.useFakeTimers();
    const iiko = fakeIiko(() => ({ state: "InProgress" }));
    const client = makeClient(iiko.fetch);
    const controller = new AbortController();
    let settled = false;
    const result = client.transport.commands
      .wait(
        { organizationId: ORG, correlationId: "cmd-1" },
        { intervalMs: 1_000, timeoutMs: 30_000, signal: controller.signal },
      )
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

  it("rejects a non-positive interval", async () => {
    const client = makeClient(fakeIiko().fetch);

    await expect(
      client.transport.commands.wait(
        { organizationId: ORG, correlationId: "cmd-1" },
        { intervalMs: 0, timeoutMs: 1 },
      ),
    ).rejects.toBeInstanceOf(RangeError);
  });

  it("rejects a negative timeout", async () => {
    const client = makeClient(fakeIiko().fetch);

    await expect(
      client.transport.commands.wait(
        { organizationId: ORG, correlationId: "cmd-1" },
        { intervalMs: 1, timeoutMs: -1 },
      ),
    ).rejects.toBeInstanceOf(RangeError);
  });
});

describe("dates", () => {
  it("formats and parses the iiko date format", () => {
    const date = new Date(Date.UTC(2019, 7, 24, 14, 15, 22, 123));
    expect(toIikoDateUtc(date)).toBe("2019-08-24 14:15:22.123");
    expect(fromIikoDateUtc("2019-08-24 14:15:22.123")).toEqual(date);
    expect(toIikoDateUtc(new Date(Date.UTC(2020, 0, 2, 3, 4, 5, 6)))).toBe(
      "2020-01-02 03:04:05.006",
    );
  });

  it("rejects garbage", () => {
    expect(() => fromIikoDateUtc("tomorrow")).toThrow(RangeError);
  });
});
