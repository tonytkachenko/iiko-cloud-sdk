import { describe, expect, it } from "vitest";
import { redact } from "../src/core/redact.js";
import { IikoCommandError, IikoError, type AttemptEvent, type ILogger } from "../src/index.js";
import { fakeIiko, json, makeClient, ORG } from "./helpers.js";

function recorder() {
  const entries: { message: string; meta?: Record<string, unknown> }[] = [];
  const log =
    (level: string): ILogger["debug"] =>
    (message, meta) =>
      entries.push({ message: `${level}: ${message}`, meta });
  const logger: ILogger = {
    debug: log("debug"),
    info: log("info"),
    warn: log("warn"),
    error: log("error"),
  };
  return { logger, entries };
}

describe("redact", () => {
  it("redacts PII keys and customer names while keeping identifiers", () => {
    const input = {
      organizationId: "org-1",
      productId: "prod-1",
      correlationId: "corr-1",
      phone: "+7 999 123-45-67",
      email: "a@b.c",
      customer: { name: "Ivan" },
      deliveryPoint: { address: "Street 1" },
      comment: "call me",
    };

    const result = redact(input) as Record<string, unknown>;

    expect(result.organizationId).toBe("org-1");
    expect(result.productId).toBe("prod-1");
    expect(result.correlationId).toBe("corr-1");
    expect(result.phone).toBe("[redacted]");
    expect(result.email).toBe("[redacted]");
    expect((result.customer as Record<string, unknown>).name).toBe("[redacted]");
    expect((result.deliveryPoint as Record<string, unknown>).address).toBe("[redacted]");
    expect(result.comment).toBe("[redacted]");
  });

  it("redacts secrets and Bearer tokens", () => {
    const result = redact({
      apiKey: "key",
      clientSecret: "secret",
      authorization: "auth",
      password: "pass",
      credential: "cred",
      appId: "app",
      apiLogin: "login",
      token: "tok",
      other: "keep",
      note: "Bearer abc.def",
    }) as Record<string, unknown>;

    for (const key of [
      "apiKey",
      "clientSecret",
      "authorization",
      "password",
      "credential",
      "appId",
      "apiLogin",
      "token",
    ]) {
      expect(result[key]).toBe("[redacted]");
    }
    expect(result.other).toBe("keep");
    expect(result.note).toContain("[redacted]");
    expect(result.note).not.toContain("abc.def");
  });

  it("redacts email and phone values inside free text without mangling dates", () => {
    const result = redact({
      contact: "phone +7 999 123-45-67 email a@b.c",
      note: "born 1990-01-01 00:00:00.000",
    }) as Record<string, unknown>;

    expect(result.contact).toContain("[redacted]");
    expect(result.contact).not.toContain("+7 999 123-45-67");
    expect(result.contact).not.toContain("a@b.c");
    expect(result.note).toBe("born 1990-01-01 00:00:00.000");
  });

  it("redacts customer request and response fields including root-level name", () => {
    const result = redact({
      organizationId: "org-1",
      phone: "+7 999 123-45-67",
      name: "Ivan",
      middleName: "Petrovich",
      surName: "Petrov",
      birthday: "1990-01-01 00:00:00.000",
      cardTrack: "1234567890",
      cardNumber: "1234567890",
      email: "a@b.c",
      comment: "VIP",
      customers: [{ name: "Anna", surname: "Ivanova" }],
    }) as Record<string, unknown>;

    expect(result.organizationId).toBe("org-1");
    for (const key of [
      "phone",
      "name",
      "middleName",
      "surName",
      "birthday",
      "cardTrack",
      "cardNumber",
      "email",
      "comment",
    ]) {
      expect(result[key]).toBe("[redacted]");
    }
    expect(result.customers).toEqual([{ name: "[redacted]", surname: "[redacted]" }]);
  });

  it("keeps PII when pii redaction is explicitly disabled, but still hides secrets", () => {
    const result = redact(
      {
        phone: "+7 999 123-45-67",
        email: "a@b.c",
        customer: { name: "Ivan" },
        deliveryPoint: { address: "Street 1" },
        comment: "call me",
        apiKey: "key",
        note: "Bearer abc.def",
      },
      { pii: false },
    ) as Record<string, unknown>;

    expect(result.phone).toBe("+7 999 123-45-67");
    expect(result.email).toBe("a@b.c");
    expect((result.customer as Record<string, unknown>).name).toBe("Ivan");
    expect((result.deliveryPoint as Record<string, unknown>).address).toBe("Street 1");
    expect(result.comment).toBe("call me");
    expect(result.apiKey).toBe("[redacted]");
    expect(result.note).not.toContain("abc.def");
  });
});

describe("safe errors", () => {
  it("redacts PII in server error messages", async () => {
    const iiko = fakeIiko(() =>
      json({ errorDescription: "bad phone +7 999 123-45-67 email a@b.c" }, 400),
    );
    const error = (await makeClient(iiko.fetch)
      .transport.organizations.list()
      .catch((caught: unknown) => caught)) as IikoError;

    expect(error.message).toContain("[redacted]");
    expect(error.message).not.toContain("+7 999 123-45-67");
    expect(error.message).not.toContain("a@b.c");
  });

  it("redacts command error reasons and exceptions", async () => {
    const iiko = fakeIiko(() => ({
      state: "Error",
      errorReason: "bad phone +7 999 123-45-67 email a@b.c",
      exception: { phone: "+7 999 123-45-67", note: "email a@b.c" },
    }));
    const error = (await makeClient(iiko.fetch)
      .transport.commands.wait(
        { organizationId: ORG, correlationId: "cmd-1" },
        { intervalMs: 1, timeoutMs: 50 },
      )
      .catch((caught: unknown) => caught)) as IikoCommandError;

    expect(error).toBeInstanceOf(IikoCommandError);
    expect(error.reason).toContain("[redacted]");
    expect(error.reason).not.toContain("+7 999 123-45-67");
    expect(error.reason).not.toContain("a@b.c");
    expect(JSON.stringify(error.exception)).not.toContain("+7 999 123-45-67");
    expect(JSON.stringify(error.exception)).not.toContain("a@b.c");
  });

  it("omits request and response bodies on errors by default", async () => {
    const iiko = fakeIiko(() =>
      json(
        {
          errorDescription: "rejected",
          phone: "+7 999 123-45-67",
          apiKey: "response-secret",
        },
        400,
      ),
    );
    const error = (await makeClient(iiko.fetch)
      .transport.organizations.list({
        phone: "+7 999 123-45-67",
        apiKey: "request-secret",
      } as never)
      .catch((caught: unknown) => caught)) as IikoError;

    expect(error.requestBody).toBeUndefined();
    expect(error.responseBody).toBeUndefined();
  });

  it("includes redacted bodies only with explicit opt-in", async () => {
    const iiko = fakeIiko(() =>
      json(
        {
          errorDescription: "rejected",
          phone: "+7 999 123-45-67",
          apiKey: "response-secret",
        },
        400,
      ),
    );
    const error = (await makeClient(iiko.fetch, { includeErrorBodies: true })
      .transport.organizations.list({
        phone: "+7 999 123-45-67",
        apiKey: "request-secret",
      } as never)
      .catch((caught: unknown) => caught)) as IikoError;

    expect(error.requestBody).toEqual({ phone: "[redacted]", apiKey: "[redacted]" });
    expect(error.responseBody).toMatchObject({
      errorDescription: "rejected",
      phone: "[redacted]",
      apiKey: "[redacted]",
    });
  });

  it("handles circular bodies when bodies are enabled", () => {
    const body: Record<string, unknown> = { phone: "+7 999 123-45-67" };
    body.self = body;

    const error = new IikoError("boom", { requestBody: body, includeErrorBodies: true });

    expect((error.requestBody as Record<string, unknown>).phone).toBe("[redacted]");
    expect((error.requestBody as Record<string, unknown>).self).toBe("[circular]");
  });

  it("keeps PII out of debug logs and attempt events", async () => {
    const { logger, entries } = recorder();
    const events: AttemptEvent[] = [];
    const iiko = fakeIiko(() =>
      json(
        {
          errorDescription: "boom",
          phone: "+7 999 123-45-67",
          email: "a@b.c",
        },
        500,
      ),
    );

    await makeClient(iiko.fetch, {
      logger,
      debug: true,
      onAttempt: (event) => events.push(event),
    })
      .transport.organizations.list({ phone: "+7 999 123-45-67", email: "a@b.c" } as never)
      .catch(() => undefined);

    const logged = JSON.stringify(entries);
    const attempt = JSON.stringify(events);
    expect(logged).toContain("[redacted]");
    expect(logged).not.toContain("+7 999 123-45-67");
    expect(logged).not.toContain("a@b.c");
    expect(attempt).not.toContain("+7 999 123-45-67");
    expect(attempt).not.toContain("a@b.c");
  });

  it("rejects invalid redaction options", () => {
    expect(() => makeClient(fakeIiko().fetch, { redaction: { pii: "yes" as never } })).toThrow(
      TypeError,
    );
    expect(() => makeClient(fakeIiko().fetch, { redaction: null as never })).toThrow(TypeError);
    expect(() => makeClient(fakeIiko().fetch, { redaction: [] as never })).toThrow(TypeError);
  });
});
