import { IikoCommandError, IikoTimeoutError } from "../core/errors.js";
import { redact, type RedactionOptions } from "../core/redact.js";
import { linkSignals } from "../core/signals.js";
import { sleep } from "../core/sleep.js";
import type { CallOptions } from "../core/types.js";
import type { CommandsStatusParams, CommandsStatusResponse } from "../transport/generated/types.js";

export type CommandStatus = CommandsStatusResponse;

export interface CommandTimeoutDetails {
  correlationId: string;
  lastStatus?: CommandStatus;
  elapsedMs: number;
}

export interface WaitOptions {
  /** Give up after this long. Defaults to 120 s; must be non-negative. */
  timeoutMs?: number;
  /** Delay between status calls. Defaults to 2 s; must be positive. */
  intervalMs?: number;
  /** Cancels the wait, including the sleep between polls and an in-flight status request. */
  signal?: AbortSignal;
  /** Called for every status returned by iiko, including terminal states. */
  onProgress?: (status: CommandStatus) => void;
}

const abortReason = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException("The operation was aborted.", "AbortError");

/** Adds `wait` to the generated `commands` resource. */
export function commandsExtension(
  status: (body: CommandsStatusParams, options?: CallOptions) => Promise<CommandsStatusResponse>,
  redaction?: RedactionOptions,
) {
  return {
    /**
     * Polls until the command succeeds.
     *
     * @throws RangeError when `timeoutMs` or `intervalMs` is invalid.
     * @throws IikoCommandError when iiko reports state `Error`.
     * @throws IikoTimeoutError when the command is still running at the deadline.
     * @throws IikoCommandExpiredError when the status call answers 410.
     * @throws IikoApiError when another status call fails.
     */
    async wait(
      body: CommandsStatusParams,
      { timeoutMs = 120_000, intervalMs = 2_000, signal, onProgress }: WaitOptions = {},
    ) {
      if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
        throw new RangeError("iiko: commands.wait timeoutMs must be a non-negative number");
      }
      if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
        throw new RangeError("iiko: commands.wait intervalMs must be a positive number");
      }

      const startedAt = Date.now();
      const deadlineAt = startedAt + timeoutMs;
      const deadlineController = new AbortController();
      const deadlineTimer = setTimeout(
        () =>
          deadlineController.abort(
            new DOMException("iiko command wait deadline exceeded", "TimeoutError"),
          ),
        timeoutMs,
      );
      const wait = linkSignals([signal, deadlineController.signal]);
      let lastStatus: CommandStatus | undefined;

      const timeoutError = (): IikoTimeoutError => {
        const safeStatus =
          lastStatus === undefined ? undefined : (redact(lastStatus, redaction) as CommandStatus);
        const details: CommandTimeoutDetails = {
          correlationId: body.correlationId,
          lastStatus: safeStatus,
          elapsedMs: Date.now() - startedAt,
        };
        return new IikoTimeoutError(
          `iiko: command ${body.correlationId} still in progress after ${timeoutMs} ms`,
          {
            correlationId: details.correlationId,
            lastStatus: details.lastStatus,
            elapsedMs: details.elapsedMs,
          },
        );
      };

      try {
        for (;;) {
          if (signal?.aborted) throw abortReason(signal);
          if (deadlineController.signal.aborted || Date.now() >= deadlineAt) {
            throw timeoutError();
          }

          let current: CommandsStatusResponse;
          try {
            current = await status(body, { signal: wait.signal });
          } catch (error) {
            if (signal?.aborted) throw abortReason(signal);
            if (deadlineController.signal.aborted || Date.now() >= deadlineAt) {
              throw timeoutError();
            }
            throw error;
          }

          if (signal?.aborted) throw abortReason(signal);
          if (deadlineController.signal.aborted || Date.now() >= deadlineAt) {
            throw timeoutError();
          }
          lastStatus = current;
          onProgress?.(current);
          if (current.state === "Success") return current;
          if (current.state === "Error") {
            throw new IikoCommandError(
              body.correlationId,
              current.errorReason ?? undefined,
              current.exception,
              { redaction },
            );
          }

          const remaining = deadlineAt - Date.now();
          if (remaining <= 0 || intervalMs >= remaining) throw timeoutError();
          try {
            await sleep(intervalMs, wait.signal);
          } catch (error) {
            if (signal?.aborted) throw abortReason(signal);
            if (deadlineController.signal.aborted || Date.now() >= deadlineAt) {
              throw timeoutError();
            }
            throw error;
          }
        }
      } finally {
        clearTimeout(deadlineTimer);
        wait.cleanup();
      }
    },
  };
}
