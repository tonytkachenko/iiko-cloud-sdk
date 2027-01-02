---
"iiko-cloud-sdk": minor
---

HTTP 403 responses now throw `IikoForbiddenError`, a subclass of `IikoAuthError`. Existing
`instanceof IikoAuthError` checks keep working, `error.name` is now `IikoForbiddenError`, and 403
is still not replayed.
