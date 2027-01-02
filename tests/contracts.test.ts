import { describe, expect, it } from "vitest";
import {
  IikoApiError,
  IikoAuthError,
  IikoCommandError,
  IikoCommandExpiredError,
  IikoError,
  IikoRateLimitError,
  IikoValidationError,
} from "../src/index.js";
import {
  commandError,
  commandInProgress,
  commandSuccess,
  deliveriesCreateRequest,
  deliveriesCreateResponse,
  menuByIdV3Response,
  officeErrorEnvelope,
  organizationsListResponse,
  productListResponse,
  storageListResponse,
  tokenResponse,
  transportErrorEnvelope,
} from "./fixtures/contracts.js";
import { fakeIiko, json, makeClient, ORG } from "./helpers.js";

describe("contract: auth and organizations", () => {
  it("sends token credentials and bearer headers, then returns organizations", async () => {
    const iiko = fakeIiko(() => organizationsListResponse, { token: tokenResponse });
    const client = makeClient(iiko.fetch);

    const result = await client.transport.organizations.list();

    expect(result).toEqual(organizationsListResponse);
    expect(iiko.tokenRequests()).toBe(1);
    const tokenCall = iiko.calls.find((call) => call.path === "/api/v2/access_token");
    expect(tokenCall?.method).toBe("POST");
    expect(tokenCall?.body).toEqual({
      apiKey: "key",
      appId: "app",
      clientSecret: "secret",
    });

    const call = iiko.api()[0];
    expect(call?.method).toBe("POST");
    expect(call?.path).toBe("/api/1/organizations");
    expect(call?.body).toEqual({});
    expect(call?.headers.get("authorization")).toBe("Bearer contract-token");
    expect(call?.headers.get("content-type")).toBe("application/json");
    expect(call?.headers.get("timeout")).toBe("15");
    expect(call?.headers.get("user-agent")).toMatch(/^iiko-cloud-sdk\//);
  });
});

describe("contract: deliveries and commands", () => {
  it("creates a delivery order with the documented body", async () => {
    const iiko = fakeIiko(() => deliveriesCreateResponse);
    const client = makeClient(iiko.fetch);

    const result = await client.transport.deliveries.create(deliveriesCreateRequest);

    expect(result).toEqual(deliveriesCreateResponse);
    const call = iiko.api()[0];
    expect(call?.method).toBe("POST");
    expect(call?.path).toBe("/api/1/deliveries/create");
    expect(call?.body).toEqual(deliveriesCreateRequest);
  });

  it("reads command status and waits through InProgress to Success", async () => {
    const statusIiko = fakeIiko(() => commandInProgress);
    const statusClient = makeClient(statusIiko.fetch);

    await expect(
      statusClient.transport.commands.status({ organizationId: ORG, correlationId: "cmd-1" }),
    ).resolves.toEqual(commandInProgress);
    expect(statusIiko.api().map((call) => call.path)).toEqual(["/api/1/commands/status"]);

    const waitAnswers = [commandInProgress, commandSuccess];
    const waitIiko = fakeIiko(() => waitAnswers.shift()!);
    const waitClient = makeClient(waitIiko.fetch);

    await expect(
      waitClient.transport.commands.wait(
        { organizationId: ORG, correlationId: "cmd-1" },
        { intervalMs: 1, timeoutMs: 50 },
      ),
    ).resolves.toEqual(commandSuccess);
    expect(waitIiko.api().map((call) => call.path)).toEqual([
      "/api/1/commands/status",
      "/api/1/commands/status",
    ]);
  });

  it("maps command Error to IikoCommandError", async () => {
    const iiko = fakeIiko(() => commandError);
    const client = makeClient(iiko.fetch);

    const error = await client.transport.commands
      .wait({ organizationId: ORG, correlationId: "cmd-1" }, { intervalMs: 1, timeoutMs: 50 })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IikoCommandError);
    expect(error).toMatchObject({
      correlationId: "cmd-1",
      reason: "front rejected",
      retryable: false,
    });
  });

  it("passes a missing command through as a typed API error", async () => {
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
    const client = makeClient(iiko.fetch);

    const error = await client.transport.commands
      .wait({ organizationId: ORG, correlationId: "cmd-missing" }, { intervalMs: 1, timeoutMs: 50 })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IikoCommandExpiredError);
    expect(error).toBeInstanceOf(IikoApiError);
    expect(error).toMatchObject({
      status: 410,
      code: "PASSED_COMMAND_NOT_FOUND",
      outcome: "rejected",
      retryable: false,
    });
  });
});

describe("contract: menu and office", () => {
  it("fetches external menu v3", async () => {
    const iiko = fakeIiko(() => menuByIdV3Response);
    const client = makeClient(iiko.fetch);

    const result = await client.transport.menu.byIdV3({
      organizationId: ORG,
      externalMenuId: "menu-1",
    });

    expect(result).toEqual(menuByIdV3Response);
    const call = iiko.api()[0];
    expect(call?.path).toBe("/api/menu/v3/by_id");
    expect(call?.body).toEqual({ organizationId: ORG, externalMenuId: "menu-1" });
  });

  it("lists nomenclature products and inventory storages", async () => {
    const iiko = fakeIiko(() => productListResponse);
    const client = makeClient(iiko.fetch);

    const products = await client.office.nomenclature.product.listV2({ limit: 100, offset: 0 });
    expect(products).toEqual(productListResponse);
    expect(iiko.api()[0]).toMatchObject({
      method: "POST",
      path: "/api/nomenclature/v2/product/list",
      body: { limit: 100, offset: 0 },
    });

    const storages = fakeIiko(() => storageListResponse);
    const officeClient = makeClient(storages.fetch);
    const stores = await officeClient.office.inventory.storages.listV2({});
    expect(stores).toEqual(storageListResponse);
    expect(storages.api()[0]).toMatchObject({
      method: "POST",
      path: "/api/inventory/v2/storages/list",
      body: {},
    });
  });
});

describe("contract: error envelopes", () => {
  it("maps the Transport error envelope to a typed error", async () => {
    const iiko = fakeIiko(() => json(transportErrorEnvelope, 400));
    const client = makeClient(iiko.fetch);

    const error = await client.transport.organizations.list().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IikoValidationError);
    expect(error).toMatchObject({
      message: "Invalid request",
      status: 400,
      code: "BAD_INPUT",
      correlationId: "c-400",
      outcome: "rejected",
      retryable: false,
    });
    expect((error as IikoError).requestBody).toBeUndefined();
    expect((error as IikoError).responseBody).toBeUndefined();
  });

  it("maps the Office error envelope to a typed error", async () => {
    const iiko = fakeIiko(() => json(officeErrorEnvelope, 400));
    const client = makeClient(iiko.fetch);

    const error = await client.office.nomenclature.product
      .listV2({ limit: 1 })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IikoValidationError);
    expect(error).toMatchObject({
      message: "Incorrect phone",
      status: 400,
      code: "Validation_IncorrectPhone",
      outcome: "rejected",
      retryable: false,
    });
  });

  it("keeps public error classes distinct for auth and rate limits", async () => {
    const auth = fakeIiko(() => json({ message: "forbidden" }, 403));
    const authError = await makeClient(auth.fetch)
      .transport.organizations.list()
      .catch((caught: unknown) => caught);
    expect(authError).toBeInstanceOf(IikoAuthError);

    const limit = fakeIiko(() => json({ message: "slow" }, 429));
    const limitError = await makeClient(limit.fetch, { retries: 0 })
      .transport.organizations.list()
      .catch((caught: unknown) => caught);
    expect(limitError).toBeInstanceOf(IikoRateLimitError);
  });
});
