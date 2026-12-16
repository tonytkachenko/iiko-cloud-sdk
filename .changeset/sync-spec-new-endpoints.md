---
"iiko-cloud-sdk": major
---

Sync the SDK with the new iikoCloud OpenAPI document.

Added operations: `transport.dictionaries.deliveryRestrictionsV2` and
`transport.dictionaries.allowedDeliveryRestrictionsV2`; Office employee reports and salaries
(`employees.reports.*`, `employees.salary.*`); inventory v2 document operations, including restore
methods and `incomingInventory`, `salesDocument`, and other v2 document endpoints; and
`inventory.priceList.listV1`.

Breaking renames from the upstream spec: `pricing.priceList.list` moved to
`inventory.priceList.listV1`, and `inventory.substitutionRecord.*` became
`inventory.transformationDocument.*` (with a new `restore` method). `CreateOrder` modifiers gain
optional `payableAmount`, sales document items gain optional `ingredients`, and schedule creation
now requires `scheduleTypeId`.
