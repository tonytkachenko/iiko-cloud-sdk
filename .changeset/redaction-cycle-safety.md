---
"iiko-cloud-sdk": patch
---

Fix redaction of circular arrays and repeated object references, keep non-plain values such as `Date` intact, and avoid redacting ordinary diagnostic keys such as `commentCount` or `emailVerified`.
