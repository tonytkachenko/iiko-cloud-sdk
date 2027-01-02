---
"iiko-cloud-sdk": patch
---

Keep a refreshed access token when a delayed 401/402/423 response from an older request arrives, and replay that request with the current token instead of requesting another one.
