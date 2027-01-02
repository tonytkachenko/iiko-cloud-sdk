import { describe, expect, it } from "vitest";
import {
  IikoAuthError,
  IikoApiError,
  IikoCommandError,
  IikoCommandExpiredError,
  IikoError,
  IikoForbiddenError,
  IikoNetworkError,
  IikoRateLimitError,
  IikoServerError,
  IikoTimeoutError,
  IikoValidationError,
} from "../src/index.js";
import { fakeIiko, json, makeClient, ORG } from "./helpers.js";

const cases: [number, typeof IikoError][] = [
  [400, IikoValidationError],
  [404, IikoValidationError],
  [409, IikoValidationError],
  [422, IikoValidationError],
  [402, IikoAuthError],
  [403, IikoForbiddenError],
  [423, IikoAuthError],
  [429, IikoRateLimitError],
  [500, IikoServerError],
  [502, IikoServerError],
  [503, IikoServerError],
  [408, IikoTimeoutError],
];

describe("error mapping", () => {
  it.each(cases)("maps HTTP %i to the right class", async (status, expected) => {
    const iiko = fakeIiko(() => json({ message: "boom" }, status));
    const client = makeClient(iiko.fetch);

    const error = await client.transport.organizations.list().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(expected);
    expect(error).toMatchObject({
      status,
      outcome: status === 408 || status >= 500 ? "unknown" : "rejected",
      retryable: status === 429,
      attempt: 0,
    });
  });

  it("marks network failures as unknown and unrecoverable by retry", async () => {
    const iiko = fakeIiko(() => {
      throw new TypeError("fetch failed");
    });
    const error = (await makeClient(iiko.fetch)
      .transport.organizations.list()
      .catch((caught: unknown) => caught)) as IikoNetworkError;

    expect(error).toBeInstanceOf(IikoNetworkError);
    expect(error).toMatchObject({ outcome: "unknown", retryable: false, attempt: 0 });
  });

  it("marks invalid JSON on a 2xx response as unknown", async () => {
    const iiko = fakeIiko(() => new Response("<html>ok</html>", { status: 200 }));
    const error = (await makeClient(iiko.fetch)
      .transport.organizations.list()
      .catch((caught: unknown) => caught)) as IikoError;

    expect(error).toBeInstanceOf(IikoError);
    expect(error).toMatchObject({
      status: 200,
      outcome: "unknown",
      retryable: false,
      attempt: 0,
    });
  });

  it("keeps attempt and outcome on a network error after a 429 retry", async () => {
    let attempts = 0;
    const iiko = fakeIiko(() => {
      if (++attempts === 1) return json({ message: "slow down" }, 429, { "retry-after": "0" });
      throw new TypeError("fetch failed");
    });
    const error = (await makeClient(iiko.fetch, { retries: 1 })
      .transport.organizations.list()
      .catch((caught: unknown) => caught)) as IikoNetworkError;

    expect(error).toBeInstanceOf(IikoNetworkError);
    expect(error).toMatchObject({ outcome: "unknown", retryable: false, attempt: 1 });
  });

  it("keeps attempt 0 on auth replay errors", async () => {
    for (const status of [401, 402, 423]) {
      const iiko = fakeIiko(() => json({ message: "token rejected" }, status));
      const error = (await makeClient(iiko.fetch)
        .transport.organizations.list()
        .catch((caught: unknown) => caught)) as IikoError;

      expect(error).toMatchObject({
        status,
        outcome: "rejected",
        retryable: false,
        attempt: 0,
      });
    }
  });

  it("marks a token endpoint 429 as retryable with its own attempt count", async () => {
    const iiko = fakeIiko(() => ({}), {
      token: () => json({ message: "slow down" }, 429, { "retry-after": "0" }),
    });
    const error = (await makeClient(iiko.fetch, { retries: 2 })
      .transport.organizations.list()
      .catch((caught: unknown) => caught)) as IikoRateLimitError;

    expect(error).toBeInstanceOf(IikoRateLimitError);
    expect(error).toMatchObject({
      status: 429,
      outcome: "rejected",
      retryable: true,
      attempt: 2,
    });
  });

  it("maps 410 from commands/status to IikoCommandExpiredError", async () => {
    const iiko = fakeIiko(() =>
      json(
        {
          correlationId: "c-410",
          error: "PASSED_COMMAND_NOT_FOUND",
          errorDescription: "Unknown command",
        },
        410,
      ),
    );
    const error = await makeClient(iiko.fetch)
      .transport.commands.status({ organizationId: ORG, correlationId: "cmd-1" })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IikoCommandExpiredError);
    expect(error).toBeInstanceOf(IikoApiError);
    expect(error).toMatchObject({ status: 410, outcome: "rejected", retryable: false });
  });

  it("keeps 410 from other endpoints as a generic API error", async () => {
    const iiko = fakeIiko(() => json({ message: "gone" }, 410));
    const error = await makeClient(iiko.fetch)
      .transport.organizations.list()
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IikoApiError);
    expect(error).not.toBeInstanceOf(IikoCommandExpiredError);
  });

  it("does not attach outcome or attempt metadata to command errors", async () => {
    const iiko = fakeIiko(() => ({ state: "Error", errorReason: "front rejected" }));
    const error = (await makeClient(iiko.fetch)
      .transport.commands.wait(
        { organizationId: ORG, correlationId: "cmd-1" },
        { intervalMs: 1, timeoutMs: 50 },
      )
      .catch((caught: unknown) => caught)) as IikoCommandError;

    expect(error).toBeInstanceOf(IikoCommandError);
    expect(error.retryable).toBe(false);
    expect(error.outcome).toBeUndefined();
    expect(error.attempt).toBeUndefined();
  });

  it("reads both iiko and Office error envelopes", async () => {
    const iiko = fakeIiko(() =>
      json(
        { correlationId: "c-1", error: "BAD_INPUT", errorDescription: "Bad organizationId" },
        400,
      ),
    );
    const error = (await makeClient(iiko.fetch)
      .transport.organizations.list()
      .catch((caught: unknown) => caught)) as IikoError;

    expect(error.message).toBe("Bad organizationId");
    expect(error.correlationId).toBe("c-1");
    expect(error.code).toBe("BAD_INPUT");
  });

  it("falls back to errorCode when the flat code fields are absent", async () => {
    const iiko = fakeIiko(() =>
      json({ errorCode: "Validation_IncorrectPhone", message: "Incorrect phone" }, 400),
    );
    const error = (await makeClient(iiko.fetch)
      .transport.organizations.list()
      .catch((caught: unknown) => caught)) as IikoError;

    expect(error.code).toBe("Validation_IncorrectPhone");
    expect(error.message).toBe("Incorrect phone");
  });

  it("falls back to `message` when there is no errorDescription", async () => {
    const iiko = fakeIiko(() => json({ message: "Not found", details: null }, 404));
    const error = await makeClient(iiko.fetch)
      .transport.organizations.list()
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({ message: "Not found", status: 404 });
  });

  it("keeps status and Retry-After when the body is not JSON", async () => {
    const iiko = fakeIiko(
      () =>
        new Response("<html>Bad gateway</html>", { status: 502, headers: { "retry-after": "2" } }),
    );
    const error = (await makeClient(iiko.fetch, { retries: 0 })
      .transport.organizations.list()
      .catch((caught: unknown) => caught)) as IikoError;

    expect(error).toBeInstanceOf(IikoServerError);
    expect(error.responseBody).toBeUndefined();
    expect(error.message).toContain("502");
    expect(error.retryAfterMs).toBe(2000);
  });

  it("exposes retryAfterMs on a 429", async () => {
    const iiko = fakeIiko(() => json({ message: "slow down" }, 429, { "retry-after": "5" }));
    const error = (await makeClient(iiko.fetch, { retries: 0 })
      .transport.organizations.list()
      .catch((caught: unknown) => caught)) as IikoRateLimitError;

    expect(error).toBeInstanceOf(IikoRateLimitError);
    expect(error.retryAfterMs).toBe(5000);
  });

  it("never puts credentials into errors or logs", async () => {
    const records: string[] = [];
    const logger = {
      debug: (message: string, meta?: unknown) =>
        records.push(`${message} ${JSON.stringify(meta)}`),
      info: (message: string, meta?: unknown) => records.push(`${message} ${JSON.stringify(meta)}`),
      warn: (message: string, meta?: unknown) => records.push(`${message} ${JSON.stringify(meta)}`),
      error: (message: string, meta?: unknown) =>
        records.push(`${message} ${JSON.stringify(meta)}`),
    };
    const request = {
      appId: "test-app",
      clientSecret: "test-secret",
      apiKey: "test-key",
      authToken: "test-hook-token",
      credential: "test-card-credential",
      apiLogin: "test-login",
      certificateNumber: "keep-certificate",
      seoKeywords: "keep-keywords",
    };
    const iiko = fakeIiko(() => json({ errorDescription: "rejected", ...request }, 500));
    const client = makeClient(iiko.fetch, { logger, debug: true, includeErrorBodies: true });

    const error = (await client.transport.organizations
      .list(request as never)
      .catch((caught: unknown) => caught)) as IikoError;

    const serialized = [
      error.message,
      error.stack,
      JSON.stringify(error),
      JSON.stringify(error.requestBody),
      JSON.stringify(error.responseBody),
      ...records,
    ].join(" ");

    expect(serialized).not.toContain("test-secret");
    expect(serialized).not.toContain("test-key");
    expect(serialized).not.toContain("test-app");
    expect(serialized).not.toContain("test-hook-token");
    expect(serialized).not.toContain("test-card-credential");
    expect(serialized).not.toContain("test-login");
    expect(serialized).toContain("keep-certificate");
    expect(serialized).toContain("keep-keywords");
    expect(serialized).toContain("[redacted]");
  });
});
