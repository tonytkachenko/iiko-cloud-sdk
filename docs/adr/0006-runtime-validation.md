# ADR-0006: Runtime validation via Ajv and generated JSON Schema

## Context

`iiko-cloud-sdk` validates responses only at compile time through generated TypeScript types.
`iiko-cloud-sdk-spec/02-runtime-validation.md` asks for optional runtime validation of real
iikoCloud JSON, generated from the same OpenAPI document as the types, with `off`, `warn` and
`strict` modes, a typed validation error without payloads, unknown fields accepted by default,
and no mandatory runtime dependency.

A spike compared two candidates on one representative operation (`POST /api/1/organizations`,
response `GetOrganizationsResponse`, with its 10 reachable schema definitions from
`spec/normalized.json`, pinned spec SHA-256
`508784800c18d8d6cf08f8884f5784ea4184a3b7b58329413441ca71162efdb8`):

- **Ajv 8.21.0 + JSON Schema** (`ajv`, 4 transitive dependencies);
- **Zod 4.6.7** with `json-schema-to-zod` 2.8.1 for code generation (0 runtime dependencies for
  Zod itself; `json-schema-to-zod` is a dev/codegen tool and is marked deprecated in its README
  for March 2026).

Measured in temporary Node.js projects on Node v26.13.1 (minimum supported Node 22.12 was not
separately installed in this spike; ESM and CommonJS imports both loaded in Node 26):

| Metric | Ajv + JSON Schema | Zod + generated module |
|---|---|---|
| `node_modules` size (`du -sk`) | 2,808 KB | 8,256 KB (8,668 KB with `json-schema-to-zod`) |
| Generated schema for this operation | 6,502 B relaxed JSON Schema (6,687 B strict) | 2,489 B generated Zod module after stripping TypeScript annotations |
| Valid fixture | passes | passes |
| Missing required field | fails, `instancePath`/`keyword`/`message` | fails, structured issue path/code |
| Wrong type | fails | fails |
| Extra unknown field accepted (VAL-006) | passes, input unchanged | passes validation, but default `z.object` **stripped** unknown keys from parsed data |
| 1,000 valid runs | 1.97 ms total, ~2 µs/run | 278.54 ms total, ~279 µs/run |
| One 1,000-organization payload | 0.79 ms | 226.39 ms |
| ESM and CommonJS import | both work | both work |

Two conversion findings matter more than the timings:

1. The raw OpenAPI schema is not valid JSON Schema as-is. Ajv rejected `nullable` without a
   sibling `type`, and `additionalProperties: false` combined with `allOf`/discriminator made a
   valid `SimpleOrganizationInfo` fail. A generated validator needs explicit normalization:
   convert OpenAPI `nullable` to a null union, relax `additionalProperties` unless a strict
   contract requires it, and remove OpenAPI-only keywords (`discriminator`, `example`, `title`).
2. Zod generated from JSON Schema required a separate converter, emitted TypeScript-only syntax
   that had to be stripped for a plain Node consumer, and its default object parsing removes
   unknown keys. Preserving the response for `warn` mode requires generating loose objects
   explicitly (`passthrough`/`looseObject`).

## Decision

Use **Ajv + JSON Schema** as the runtime validation implementation, behind an **optional peer
dependency and a separate entry point** (`iiko-cloud-sdk/validation`) in a future implementation
plan. The base `iiko-cloud-sdk` entry point stays zero-dependency and does not import Ajv unless
the consumer opts in.

Implementation constraints for that follow-up plan:

- Generate JSON Schema from the same pinned `spec/normalized.json` in the existing spec pipeline;
  do not maintain a second hand-written model. Record the spec hash in the generated artifact.
- Normalize OpenAPI to JSON Schema as part of generation: `nullable` → null union, strip
  OpenAPI-only keywords, and allow unknown object fields by default (relax
  `additionalProperties: false` unless a future schema explicitly requires strictness).
- Add Ajv only as an optional peer dependency; keep `pnpm-lock.yaml`/tarball checks aware that
  consumers without the validation entry point do not install it.
- Compile schemas lazily per operation to avoid paying the full spec compile cost on client
  creation.
- Modes: `off` (default, no work), `warn` (safe diagnostic event without full payloads) and
  `strict` (throw `IikoResponseValidationError` with `endpoint`, safe message and structured
  `issues`; no secrets/PII/full body in the message).
- Validation must not mutate the response object; `warn` mode returns the original response.
- Validate inputs only where runtime checks are practical and security-relevant (client config,
  required fields, URL/header safety); do not duplicate every TypeScript check.
- Unknown fields and future additive API fields are not errors.

## Alternatives rejected

- **Zod in core.** Adds a runtime dependency unless isolated behind an optional entry point,
  requires a code-generation tool (deprecated), is roughly two orders of magnitude slower on
  this union schema in the spike, and changes response data by default unless generated with
  loose objects. Revisit only if Zod becomes the project-wide validation standard or a faster
  generated representation is validated.
- **Ajv in the base client.** Would force every consumer to install Ajv and pay compile/load
  cost even when validation is off. It contradicts the zero-dependency core and optionality
  requirement.
- **Hand-written validators.** Duplicate the OpenAPI model and drift on spec updates; the spec
  explicitly rejects two independently maintained models.
- **Using raw OpenAPI schemas directly in Ajv.** Fails valid payloads because of `nullable`,
  `allOf`/`additionalProperties` and OpenAPI-only keywords; normalization is required.

## Consequences

- P0 adds no runtime validation code and no dependency to `package.json`; this ADR records the
  decision and constraints for a separate implementation plan.
- The future validation entry point adds a second build artifact and an optional peer dependency;
  the main entry point and existing bundle remain unchanged.
- Ajv format handling needs a follow-up decision (e.g. `ajv-formats` or a small custom format
  set for iiko's `yyyy-MM-dd HH:mm:ss.fff` dates); `validateFormats` was disabled in this spike.
- Unknown-field behavior, non-mutation, error redaction and schema reproducibility must be
  covered by unit/contract tests in that follow-up plan.

## Spike notes

Measurements are from one operation and one machine (Node v26.13.1); they are directional, not
a full-spec benchmark. Temp projects were created under
`/private/var/folders/q4/vpmkxzd5561gxdbvsmhvj0bw0000gn/T/opencode/validation-spike/` and are not
committed. The spike used the contract fixture from `tests/fixtures/contracts.ts` with
UUID-shaped values (the contract fixture's readable IDs like `"c-org"` fail Zod's UUID format
check, while Ajv had `validateFormats: false`).
