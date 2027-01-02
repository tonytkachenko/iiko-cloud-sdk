---
"iiko-cloud-sdk": minor
---

`commands.wait` now enforces one deadline across in-flight status requests and polling sleeps, exposes `onProgress` and timeout details (`lastStatus`, `elapsedMs`), and maps HTTP 410 from `commands/status` to `IikoCommandExpiredError`.
