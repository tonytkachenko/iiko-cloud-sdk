---
"iiko-cloud-sdk": minor
---

Add bounded retry delays, overall request deadlines and AbortSignal propagation through token waits and backoff. Configuration now rejects `retries` above 10, `deadlineMs` above 3,600,000, and `retryBaseMs` greater than `retryMaxDelayMs`.
