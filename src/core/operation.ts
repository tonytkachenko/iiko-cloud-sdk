export type OperationReadWrite = "read" | "write" | "unknown";
export type OperationRetry = "429-only";

export interface OperationMetadata {
  method: "POST";
  readWrite: OperationReadWrite;
  idempotency: "unknown";
  retry: OperationRetry;
  rateLimitGroup?: string;
}
