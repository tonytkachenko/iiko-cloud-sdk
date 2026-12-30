import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { OPERATION_METADATA } from "../src/generated/operation-metadata.js";
import { DEPRECATED_OPERATIONS } from "../src/generated/operations.js";
import { IikoRateLimitError } from "../src/index.js";
import { fakeIiko, json, jwt, makeClient } from "./helpers.js";

const spec = JSON.parse(
  readFileSync(fileURLToPath(new URL("../spec/raw.json", import.meta.url)), "utf8"),
) as {
  paths: Record<string, { post?: { deprecated?: boolean; description?: string } }>;
};

const groupOf = (description = "") => /Restriction group:\s*`([^`]+)`/.exec(description)?.[1];

const postPaths = Object.entries(spec.paths)
  .filter(([urlPath, item]) => item.post && urlPath !== "/api/v2/access_token")
  .map(([urlPath, item]) => ({
    path: urlPath,
    active: !item.post?.deprecated,
    rateLimitGroup: groupOf(item.post?.description),
  }));

describe("operation metadata", () => {
  it("covers every non-token POST path and excludes the token endpoint", () => {
    const paths = postPaths.map((op) => op.path).toSorted();

    expect(Object.keys(OPERATION_METADATA).toSorted()).toEqual(paths);
    expect(OPERATION_METADATA["/api/v2/access_token"]).toBeUndefined();
    expect(paths).toHaveLength(479);
  });

  it("copies every documented restriction group and invents none", () => {
    for (const op of postPaths) {
      expect(OPERATION_METADATA[op.path]?.rateLimitGroup).toBe(op.rateLimitGroup);
    }

    const expectedGroups = new Set(
      postPaths.map((op) => op.rateLimitGroup).filter((group): group is string => Boolean(group)),
    );
    const actualGroups = new Set(
      Object.values(OPERATION_METADATA)
        .map((metadata) => metadata.rateLimitGroup)
        .filter((group): group is string => Boolean(group)),
    );
    expect(actualGroups).toEqual(expectedGroups);
    expect(postPaths.filter((op) => op.active && op.rateLimitGroup)).toHaveLength(122);
    expect(
      Object.values(OPERATION_METADATA).filter((metadata) => metadata.rateLimitGroup),
    ).toHaveLength(postPaths.filter((op) => op.rateLimitGroup).length);
  });

  it("uses verified read/write overrides and safe unknown defaults", () => {
    expect(OPERATION_METADATA["/api/1/organizations"]?.readWrite).toBe("read");
    expect(OPERATION_METADATA["/api/1/commands/status"]?.readWrite).toBe("read");
    expect(OPERATION_METADATA["/api/menu/v3/by_id"]?.readWrite).toBe("read");
    expect(OPERATION_METADATA["/api/nomenclature/v2/product/list"]?.readWrite).toBe("read");
    expect(OPERATION_METADATA["/api/inventory/v2/storages/list"]?.readWrite).toBe("read");
    expect(OPERATION_METADATA["/api/1/deliveries/create"]?.readWrite).toBe("write");
    expect(OPERATION_METADATA["/api/1/regions"]?.readWrite).toBe("unknown");

    for (const metadata of Object.values(OPERATION_METADATA)) {
      expect(metadata.method).toBe("POST");
      expect(metadata.idempotency).toBe("unknown");
      expect(metadata.retry).toBe("429-only");
    }
  });

  it("retries 429 for documented operations but not for an unknown path", async () => {
    const known = fakeIiko(() => json({ message: "slow" }, 429, { "retry-after": "0" }));
    const knownError = await makeClient(known.fetch, { retries: 1 })
      .call("/api/1/organizations", {})
      .catch((error: unknown) => error);
    expect(knownError).toBeInstanceOf(IikoRateLimitError);
    expect(known.api()).toHaveLength(2);

    const unknown = fakeIiko(() => json({ message: "slow" }, 429, { "retry-after": "0" }));
    const unknownClient = makeClient(unknown.fetch, { retries: 2 });
    const callUnknown = unknownClient.call as unknown as (
      path: string,
      body: unknown,
    ) => Promise<unknown>;
    const unknownError = await callUnknown("/api/1/not_in_metadata", {}).catch(
      (error: unknown) => error,
    );
    expect(unknownError).toBeInstanceOf(IikoRateLimitError);
    expect(unknown.api()).toHaveLength(1);
  });

  it("retries a token endpoint 429 even for an unknown call path", async () => {
    let tokenCalls = 0;
    const iiko = fakeIiko(() => ({}), {
      token: () => {
        tokenCalls++;
        return tokenCalls === 1
          ? json({ message: "slow" }, 429, { "retry-after": "0" })
          : { correlationId: "t", token: jwt(Date.now() + 3_600_000) };
      },
    });
    const client = makeClient(iiko.fetch, { retries: 2 });
    const callUnknown = client.call as unknown as (path: string, body: unknown) => Promise<unknown>;

    await callUnknown("/api/1/not_in_metadata", {});

    expect(iiko.tokenRequests()).toBe(2);
    expect(iiko.api()).toHaveLength(1);
  });

  it("keeps retry eligibility for deprecated POST operations", async () => {
    const deprecatedPath = DEPRECATED_OPERATIONS[0];
    expect(deprecatedPath).toBeDefined();
    const iiko = fakeIiko(() => json({ message: "slow" }, 429, { "retry-after": "0" }));
    const client = makeClient(iiko.fetch, { retries: 1 });
    const callDeprecated = client.call as unknown as (
      path: string,
      body: unknown,
    ) => Promise<unknown>;
    const error = await callDeprecated(deprecatedPath, {}).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IikoRateLimitError);
    expect(iiko.api()).toHaveLength(2);
  });

  it("fails generation on an unknown metadata override path", () => {
    const temp = mkdtempSync(path.join(tmpdir(), "iiko-metadata-"));
    try {
      cpSync("scripts", path.join(temp, "scripts"), { recursive: true });
      mkdirSync(path.join(temp, "spec"));
      cpSync("spec/normalized.json", path.join(temp, "spec", "normalized.json"));
      writeFileSync(
        path.join(temp, "scripts", "operation-metadata.json"),
        JSON.stringify({ readWrite: { "/api/1/does-not-exist": "read" } }),
      );

      const result = spawnSync(process.execPath, [path.join(temp, "scripts", "generate.mjs")], {
        cwd: temp,
        encoding: "utf8",
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("/api/1/does-not-exist");
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
