---
"iiko-cloud-sdk": major
---

Sync the SDK with the new iikoCloud OpenAPI document.

Added Office operations: `inventory.costings.slidingAvgListV1`,
`inventory.departmentUnCode.listV1`, `inventory.hierarchy.getV1`,
`inventory.incomingInvoice.modifyCancelPaymentV1` and
`inventory.incomingInvoice.modifyCancelPaymentV2`, and
`nomenclature.priceCategory.listV1`.

Breaking type changes from the upstream spec: `defaultContainerId` is removed from the nomenclature
product create, update and response types; organization, incoming invoice list items and payment
responses gain fields (`departmentId`, `status`, `invoice`, and others).
