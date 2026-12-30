import { NO_BODY_PATHS } from "../generated/no-body.js";
import { OPERATION_METADATA } from "../generated/operation-metadata.js";
import type { ILogger } from "../logger.js";
import { AuthService } from "./auth.js";
import type { ResolvedConfig } from "./config.js";
import {
  IikoApiError,
  IikoAuthError,
  IikoError,
  IikoNetworkError,
  IikoRateLimitError,
  IikoTimeoutError,
  responseError,
} from "./errors.js";
import { redact } from "./redact.js";
import { sleep } from "./sleep.js";
import type { CallArgs, CallOptions, Path, ResponseOf } from "./types.js";

export interface AttemptEvent {
  path: string;
  /** 0 for the first try, 1 for the first retry, and so on. */
  attempt: number;
  status?: number;
  durationMs: number;
  correlationId?: string;
  /** The error that ended this attempt, if any. Bodies are already redacted. */
  error?: IikoError;
}

/** The client gives up this long after the server-side timeout. */
const CLIENT_GRACE_SEC = 5;

/** Only 429 is retried: iiko refuses it before running the operation. */
function isRetryEligible(path: string, error: unknown): error is IikoRateLimitError {
  if (!(error instanceof IikoRateLimitError)) return false;
  if (path === "/api/v2/access_token") return true;
  return OPERATION_METADATA[path]?.retry === "429-only";
}

function retryDelay(error: IikoRateLimitError, attempt: number, baseMs: number): number {
  if (error.retryAfterMs !== undefined) return error.retryAfterMs;
  const delay = baseMs * 2 ** attempt;
  return delay + Math.random() * delay * 0.2;
}

const parse = (text: string): unknown => {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const serialize = (body: unknown): string | undefined => {
  if (body === undefined) return undefined;
  try {
    return JSON.stringify(body);
  } catch (error) {
    throw new TypeError("iiko: request body is not JSON-serializable", { cause: error });
  }
};

const correlationOf = (body: unknown): string | undefined => {
  if (body === null || typeof body !== "object") return undefined;
  const value = (body as { correlationId?: unknown }).correlationId;
  return typeof value === "string" ? value : undefined;
};

export class Transport {
  readonly #config: ResolvedConfig;
  readonly #fetch: typeof fetch;
  readonly #logger: ILogger;
  readonly #tokens: AuthService;

  constructor(config: ResolvedConfig) {
    this.#config = config;
    this.#fetch = config.fetch;
    this.#logger = config.logger;
    this.#tokens = new AuthService((timeoutSec) =>
      this.#requestToken(timeoutSec ?? this.#config.timeoutSec),
    );
  }

  async call<P extends Path>(path: P, ...args: CallArgs<P>): Promise<ResponseOf<P>> {
    const [rawBody, options] = args as [unknown, CallOptions?];
    // iiko rejects a POST with a documented JSON body when the body is missing. Generated
    // wrappers already default to {}, so the escape hatch must do the same.
    const body = rawBody === undefined && !NO_BODY_PATHS.has(path) ? {} : rawBody;
    const timeoutSec = options?.timeoutSec;
    if (timeoutSec !== undefined && (!Number.isInteger(timeoutSec) || timeoutSec <= 0)) {
      throw new TypeError('iiko: option "timeoutSec" must be a positive integer');
    }
    for (let attempt = 0; ; attempt++) {
      try {
        return (await this.#authed(path, body, options ?? {}, attempt)) as ResponseOf<P>;
      } catch (error) {
        if (!isRetryEligible(path, error) || attempt >= this.#config.retries) throw error;
        const delay = retryDelay(error, attempt, this.#config.retryBaseMs);
        this.#logger.warn("iiko: retrying", {
          path,
          attempt,
          status: error instanceof IikoApiError ? error.status : undefined,
          delayMs: Math.round(delay),
        });
        await sleep(delay, options?.signal);
      }
    }
  }

  async #requestToken(timeoutSec: number): Promise<string> {
    const body = await this.#once(
      "/api/v2/access_token",
      {
        apiKey: this.#config.apiKey,
        appId: this.#config.appId,
        clientSecret: this.#config.clientSecret,
      },
      { timeoutSec },
      0,
    );
    const token =
      body !== null && typeof body === "object" ? (body as { token?: unknown }).token : undefined;
    if (typeof token !== "string" || token === "") {
      throw new IikoAuthError("iiko: access token response did not contain a token", {
        endpoint: "/api/v2/access_token",
        method: "POST",
        responseBody: body,
        attempt: 0,
        retryable: false,
        outcome: "rejected",
        redaction: this.#config.redaction,
        includeErrorBodies: this.#config.includeErrorBodies,
      });
    }
    return token;
  }

  async #authed(
    path: string,
    body: unknown,
    options: CallOptions,
    attempt: number,
  ): Promise<unknown> {
    const timeoutSec = options.timeoutSec ?? this.#config.timeoutSec;
    try {
      return await this.#once(
        path,
        body,
        options,
        attempt,
        await this.#tokens.getToken(timeoutSec),
      );
    } catch (error) {
      // iiko documents 401, 402 and 423 as "get a new token once and replay":
      // the request was rejected before it ran. A 403 is an access error and is not replayed.
      // A rejected token request is not an API auth error and must not be replayed.
      if (
        !(error instanceof IikoAuthError) ||
        (error.status !== 401 && error.status !== 402 && error.status !== 423) ||
        error.endpoint === "/api/v2/access_token" ||
        path === "/api/v2/access_token"
      ) {
        throw error;
      }
      this.#tokens.invalidate();
      return this.#once(path, body, options, attempt, await this.#tokens.getToken(timeoutSec));
    }
  }

  async #once(
    path: string,
    body: unknown,
    options: CallOptions,
    attempt: number,
    token?: string,
  ): Promise<unknown> {
    const payload = serialize(body);
    const timeoutSec = options.timeoutSec ?? this.#config.timeoutSec;
    const controller = new AbortController();
    const caller = options.signal;
    const abortFromCaller = () => controller.abort(caller?.reason);
    if (caller?.aborted) controller.abort(caller.reason);
    else caller?.addEventListener("abort", abortFromCaller, { once: true });
    const timer = setTimeout(
      () => controller.abort(new DOMException("iiko request timed out", "TimeoutError")),
      (timeoutSec + CLIENT_GRACE_SEC) * 1000,
    );

    const headers: Record<string, string> = { "User-Agent": this.#config.userAgent };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token !== undefined) headers.Authorization = `Bearer ${token}`;
    headers.Timeout = String(timeoutSec);

    const started = Date.now();
    const event: AttemptEvent = { path, attempt, durationMs: 0 };
    let failure: unknown;

    if (this.#config.debug) {
      this.#logger.debug("iiko: request", { path, body: redact(body, this.#config.redaction) });
    }

    try {
      const response = await this.#fetch(`${this.#config.baseUrl}${path}`, {
        method: "POST",
        headers,
        body: payload,
        signal: controller.signal,
      });
      event.status = response.status;
      const text = await response.text();
      const data = parse(text);
      event.correlationId = correlationOf(data);

      if (!response.ok) {
        throw responseError(response, data, {
          endpoint: path,
          method: "POST",
          requestBody: body,
          attempt,
          redaction: this.#config.redaction,
          includeErrorBodies: this.#config.includeErrorBodies,
        });
      }
      if (text && data === undefined) {
        throw new IikoError("iiko: response is not valid JSON", {
          status: response.status,
          endpoint: path,
          method: "POST",
          attempt,
          retryable: false,
          outcome: "unknown",
        });
      }
      if (this.#config.debug) {
        this.#logger.debug("iiko: response body", {
          path,
          status: response.status,
          body: redact(data, this.#config.redaction),
        });
      }
      return data;
    } catch (error) {
      if (error instanceof IikoError) {
        failure = error;
        throw error;
      }
      if (caller?.aborted) {
        failure = error;
        throw error;
      }
      const timeout =
        controller.signal.aborted && !caller?.aborted
          ? new IikoTimeoutError(`iiko: ${path} did not answer in ${timeoutSec}s`, {
              endpoint: path,
              method: "POST",
              requestBody: body,
              attempt,
              retryable: false,
              outcome: "unknown",
              redaction: this.#config.redaction,
              includeErrorBodies: this.#config.includeErrorBodies,
              cause: error,
            })
          : undefined;
      if (timeout) {
        failure = timeout;
        throw timeout;
      }
      const network = new IikoNetworkError("iiko: network request failed", {
        endpoint: path,
        method: "POST",
        requestBody: body,
        attempt,
        retryable: false,
        outcome: "unknown",
        redaction: this.#config.redaction,
        includeErrorBodies: this.#config.includeErrorBodies,
        cause: error,
      });
      failure = network;
      throw network;
    } finally {
      clearTimeout(timer);
      caller?.removeEventListener("abort", abortFromCaller);
      event.durationMs = Date.now() - started;
      if (failure instanceof IikoError) event.error = failure;
      this.#logger.debug("iiko: response", {
        path,
        status: event.status,
        attempt,
        durationMs: event.durationMs,
        correlationId: event.correlationId,
      });
      try {
        this.#config.onAttempt?.(event);
      } catch {
        // a broken observer must not break the call
      }
    }
  }
}
