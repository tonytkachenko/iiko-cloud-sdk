---
"iiko-cloud-sdk": patch
---

Reject already aborted requests before serialization or fetch, and give token requests their own 429 retry budget and attempt numbering instead of consuming the API request's retries.
