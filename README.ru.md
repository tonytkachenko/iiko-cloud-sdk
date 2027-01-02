# iiko-cloud-sdk

[![npm version](https://img.shields.io/npm/v/iiko-cloud-sdk.svg)](https://www.npmjs.com/package/iiko-cloud-sdk)

[English](README.md) | Русский

Неофициальный TypeScript SDK для iikoCloud API (`https://api-ru.iiko.services`).
**Не связан с iiko.** Обёртка над публичными API iikoCloud Transport и Office, сгенерированная из официального OpenAPI-документа.

- 423 активные операции: 128 Transport, 295 Office.
- Типизированные запросы и ответы, включая размеченные объединения для оплат, клиентов и позиций заказов.
- JWT-аутентификация с единым кешем токена, повтором при 401/402/423, повторами при 429 и типизированными ошибками.
- Ноль runtime-зависимостей. ESM и CommonJS. Node.js 22.12+.

## Установка

```bash
npm install iiko-cloud-sdk
# или: pnpm add iiko-cloud-sdk
```

## Быстрый старт

```ts
import { createIikoClient, IikoError, IikoRateLimitError } from "iiko-cloud-sdk";

const iiko = createIikoClient({
  appId: process.env.IIKO_APP_ID!,
  clientSecret: process.env.IIKO_CLIENT_SECRET!,
  apiKey: process.env.IIKO_API_KEY!,
});

try {
  const { organizations } = await iiko.transport.organizations.list();

  const { correlationId } = await iiko.transport.deliveries.create({
    organizationId: organizations[0]!.id,
    terminalGroupId: "terminal-group-id",
    order: {
      phone: "+10000000000",
      orderServiceType: "DeliveryByCourier",
      items: [{ type: "Product", productId: "product-id", price: 450, amount: 1 }],
    },
  });

  // Многие изменения — это команды: дождитесь обработки на фронте.
  await iiko.transport.commands.wait({
    organizationId: organizations[0]!.id,
    correlationId,
  });

  // Office API, тот же клиент:
  const { products } = await iiko.office.nomenclature.product.listV2({ limit: 100 });
} catch (error) {
  if (error instanceof IikoRateLimitError) {
    console.error("rate limited, retry after", error.retryAfterMs);
  } else if (error instanceof IikoError) {
    console.error(error.name, error.status, error.message, error.correlationId);
  }
}
```

## Примеры использования

### Заказ доставки

```ts
import { createIikoClient, type RequestOf } from "iiko-cloud-sdk";

const iiko = createIikoClient({
  appId: process.env.IIKO_APP_ID!,
  clientSecret: process.env.IIKO_CLIENT_SECRET!,
  apiKey: process.env.IIKO_API_KEY!,
});

type CreateOrderBody = RequestOf<"/api/1/deliveries/create">;
type OrderItem = NonNullable<NonNullable<CreateOrderBody["order"]>["items"]>[number];

const item: OrderItem = { type: "Product", productId: "product-id", price: 450, amount: 1 };

const { organizations } = await iiko.transport.organizations.list();
const organizationId = organizations[0]!.id;

const { terminalGroups } = await iiko.transport.terminalGroups.list({
  organizationIds: [organizationId],
});
const terminalGroupId = terminalGroups[0]!.items[0]!.id;

const { correlationId, orderInfo } = await iiko.transport.deliveries.create({
  organizationId,
  terminalGroupId,
  order: {
    phone: "+10000000000",
    orderServiceType: "DeliveryByCourier",
    items: [item],
  },
});

const status = await iiko.transport.commands.wait({ organizationId, correlationId });
console.log("Статус команды:", status.state);

const { orders } = await iiko.transport.deliveries.byId({
  organizationId,
  orderIds: [orderInfo.id],
});
console.log("Заказы:", orders.length);

await iiko.transport.deliveries.cancel({ organizationId, orderId: orderInfo.id });
```

### Чтение номенклатуры и складов (Office)

```ts
const PAGE_SIZE = 100;
let offset = 0;

do {
  const page = await iiko.office.nomenclature.product.listV2({
    filters: [{ field: "type", op: "in", values: ["DISH"] }],
    limit: PAGE_SIZE,
    offset,
  });
  console.log(`Получено ${page.items?.length ?? 0} из ${page.totalCount ?? 0}`);
  offset += PAGE_SIZE;
} while (offset < (page.totalCount ?? 0));
```

```ts
const { stores } = await iiko.office.inventory.storages.listV2({ limit: 0 });
for (const store of stores ?? []) {
  console.log(store.id, store.name, store.deleted ? "(удалён)" : "");
}
```

### Обработка ошибок и отмена запроса

```ts
import { createIikoClient, IikoError } from "iiko-cloud-sdk";

const iiko = createIikoClient({
  appId: process.env.IIKO_APP_ID!,
  clientSecret: process.env.IIKO_CLIENT_SECRET!,
  apiKey: process.env.IIKO_API_KEY!,
});

const controller = new AbortController();

try {
  await iiko.transport.organizations.list(undefined, { signal: controller.signal });
} catch (error) {
  if (error instanceof IikoError) {
    console.error(`${error.name} ${error.status ?? ""}: ${error.message}`, error.correlationId);
  } else if (error instanceof Error && error.name === "AbortError") {
    console.error("Запрос отменён");
  } else {
    throw error;
  }
}
```

## Параметры клиента

| Параметр | По умолчанию | Значение |
|---|---|---|
| `appId`, `clientSecret`, `apiKey` | обязательны | Учётные данные приложения iiko и API-ключ организации |
| `baseUrl` | `https://api-ru.iiko.services` | HTTPS-хост API; HTTP разрешён только для localhost/loopback, если не включён `allowInsecureHttp`; учётные данные и строка запроса отклоняются |
| `allowInsecureHttp` | `false` | Разрешить обычный HTTP для base URL не на localhost |
| `timeoutSec` | `15` | Положительное целое число секунд, передаётся в заголовке `Timeout`; клиент ждёт на пять секунд дольше |
| `retries` | `3` | Повторы только для HTTP 429; целое от 0 до 10 |
| `retryBaseMs` | `1000` | Первая задержка backoff; удваивается со случайным разбросом, не больше `retryMaxDelayMs` |
| `retryMaxDelayMs` | `30000` | Максимальная задержка повтора в мс (до `300000`); больший `Retry-After` прекращает повторы |
| `deadlineMs` | — | Общий срок в мс (до `3600000`) на получение токена, попытки и backoff; `CallOptions.deadlineMs` переопределяет его для вызова |
| `fetch` | глобальный `fetch` | Свой fetch для тестов или прокси |
| `logger`, `debug` | выключено, `false` | Отладочное логирование; тела редактируются для учётных данных и PII |
| `redaction` | `{ pii: true }` | Редактировать PII в телах, логах и сообщениях ошибок; отключение требует `{ pii: false }` |
| `includeErrorBodies` | `false` | Прикладывать отредактированные тела запроса и ответа к ошибкам |
| `userAgent` | `iiko-cloud-sdk/<version>` | Переопределить User-Agent |
| `onAttempt` | — | Вызывается после каждой HTTP-попытки: путь, попытка, статус, длительность, correlationId, ошибка |

Учётные данные хранятся в памяти и никогда не логируются. Отладочный вывод, сообщения ошибок и (при явном включении) тела ошибок проходят через `redact()`, который удаляет учётные данные (`token`, `secret`, `password`, `credential`, `authorization`, `apiKey`, `apiLogin`, `appId`), любые значения `Bearer`, а по умолчанию PII: телефоны, email, имена клиентов, адреса и комментарии. Указывайте `redaction: { pii: false }` только при явной политике работы с данными. Тела ошибок по умолчанию не прикладываются; для метаданных без тел используйте `onAttempt`.

## Ошибки

Ошибки выбрасываются, а не возвращаются. У каждой ошибки есть `status`, `code`, `correlationId`, `endpoint`, `retryable`, `attempt` и, где применимо, `retryAfterMs`. `retryable` равен `true` только для HTTP 429; `attempt` — 0-based номер попытки, на которой возникла ошибка. `outcome` равен `rejected` (API отклонил запрос; 4xx, включая 429) или `unknown` (5xx, 408, таймаут, сетевая ошибка или некорректный JSON на 2xx — сервер мог выполнить запрос). Не повторяйте автоматически запись с `outcome: "unknown"`; выполняйте reconciliation через read-эндпоинты, например `deliveries.byId` или `commands.status`. Тела запроса и ответа по умолчанию не прикладываются; включите `includeErrorBodies: true`, чтобы получать их отредактированными.

| Класс | Когда |
|---|---|
| `IikoAuthError` | 401, 402 или 423 от API или токен-эндпоинта |
| `IikoForbiddenError` | 403; наследник `IikoAuthError`, не повторяется |
| `IikoValidationError` | 400, 404, 409, 422 |
| `IikoRateLimitError` | 429, с `retryAfterMs` |
| `IikoServerError` | 5xx |
| `IikoTimeoutError` | 408 и клиентские таймауты |
| `IikoNetworkError` | ошибка fetch |
| `IikoCommandError` | `commands.wait` получил состояние `Error` |
| `IikoCommandExpiredError` | `commands/status` ответил 410 для неизвестного или истёкшего `correlationId` |
| `IikoApiError`, `IikoError` | общие базовые классы |

Запрос токена, завершившийся 429, 5xx, сетевой ошибкой или таймаутом, сохраняет соответствующий класс; только 401, 402, 403 или 423 от токен-эндпоинта становятся `IikoAuthError` (`IikoForbiddenError` для 403).

`organizations.settings` отвечает 500, если `parameters` пуст, хотя в спеке поле помечено как необязательное; передавайте хотя бы один параметр, например `["Name"]`.

## Повторы и таймауты

- Повторяется только HTTP 429, и для чтения, и для записи: лимитер отклоняет запрос до его выполнения.
- Запросы токена подчиняются тому же правилу: 429 повторяется со своим бюджетом повторов; 5xx, сетевые ошибки и таймауты — нет.
- `Retry-After` учитывается как секунды или HTTP-дата при повторах 429; разобранное значение доступно как `retryAfterMs` в любой ошибке ответа.
- 5xx, сетевые ошибки и таймауты никогда не повторяются: операция могла уже выполниться.
- 401, 402 и 423 сбрасывают токен и повторяют запрос один раз; 403 не повторяется. Ошибка аутентификации от токен-эндпоинта не повторяется.
- `Retry-After` больше `retryMaxDelayMs` или оставшегося `deadlineMs` не приводит к ожиданию: возвращается ошибка 429 с `retryAfterMs`.
- `deadlineMs` — единый бюджет на получение токена, все попытки и backoff. По его истечении выбрасывается `IikoTimeoutError` с `outcome: "unknown"`; `deadlineMs` вызова переопределяет значение клиента.
- Отмена сигналом вызывающего немедленно прерывает ожидание между повторами при 429 и ожидание токена; общий запрос токена отменяется только когда отменяется последний ожидающий.
- Таймауты используют заголовок `Timeout` iiko; клиент сдаётся на пять секунд позже.

## Команды

Многие изменения возвращают `correlationId` до обработки на фронте. `commands.wait` опрашивает `commands.status` до состояния `Success`:

```ts
await iiko.transport.commands.wait(
  { organizationId, correlationId },
  { timeoutMs: 60_000, intervalMs: 2_000, signal },
);
```

Он выбрасывает `IikoCommandError` при состоянии `Error` и `IikoTimeoutError` по истечении срока; ошибка таймаута содержит `elapsedMs` и последний отредактированный статус в `lastStatus`. `onProgress` получает каждый статус, включая терминальные. Неудачный вызов `status` проходит как соответствующая типизированная ошибка: неизвестный или истёкший `correlationId` — это 410 `PASSED_COMMAND_NOT_FOUND` (`IikoCommandExpiredError`). iiko хранит статус команды 30 минут после выполнения. Срок по умолчанию — 120 с, интервал опроса — 2 с; `intervalMs` должен быть положительным, `timeoutMs` — неотрицательным. Сигнал вызывающего отменяет ожидание, включая текущий запрос статуса и паузу между опросами.

## Типы

У каждой операции есть именованные типы: `<Domain><Method>Params` и `<Domain><Method>Response` (`DeliveriesCreateParams`, `InventoryIncomingInvoiceCreateV1Params`, …). Также доступны алиасы по пути: `RequestOf<'/api/1/deliveries/create'>`, `ResponseOf<'/api/1/organizations'>`.

Тело, все поля которого необязательны, можно не передавать; клиент отправит `{}`, потому что iiko отклоняет POST без тела.

Размеченные схемы — настоящие объединения, поэтому неверный вид оплаты или отсутствующее поле позиции заказа — ошибка компиляции:

```ts
import type { DeliveriesCreateParams } from "iiko-cloud-sdk";

type Payment = NonNullable<NonNullable<DeliveriesCreateParams["order"]>["payments"]>[number];
const payment: Payment = { paymentTypeKind: "Cash", sum: 450, paymentTypeId };
```

Объединения замкнуты на варианты, известные текущей спеке. После обновления iiko перегенерируйте типы, чтобы увидеть новые.

Операторы фильтров тоже литеральные объединения: `op: "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "in" | "nin" | "like" | "blank" | "notblank"`, поэтому редактор подсказывает их, а опечатка не компилируется.

## Даты

`toIikoDateUtc(date)` и `fromIikoDateUtc(string)` работают с форматом iiko `yyyy-MM-dd HH:mm:ss.fff` для полей, документированных как UTC. Поля, документированные как локальное время терминала, не имеют часового пояса; форматируйте их сами.

## Устаревшие операции

У устаревших операций нет типизированных обёрток. Они по-прежнему доступны по пути:

```ts
await iiko.call("/api/2/menu/by_id", { externalMenuId, organizationIds });
```

`call` применяет то же правило тела, что и сгенерированные методы: тело с обязательными полями — обязательный аргумент.

## Обновление спеки

`spec/raw.json` хранится в репозитории; `spec/normalized.json` и `src/generated` создаются из него.

```bash
pnpm spec:sync    # скачать актуальный документ, нормализовать, перегенерировать
pnpm spec:build   # перегенерировать из закоммиченного документа
```

Генератор падает на безымянной активной операции, устаревшей записи в таблице имён, не-POST операции или дублирующемся имени/типе. Обновите имена в `scripts/names/transport.json` или `scripts/names/office.json` и запустите снова.

## Разработка

```bash
pnpm install
pnpm spec:build
pnpm check         # tsc + 539 тестов, пороги покрытия
pnpm build         # tsup: ESM + CJS + один общий .d.ts
```

Workflow релиза публикует теги `v*` в npm через trusted publishing; проверки стоит запускать и локально.

Публичный API заморожен в `tests/api.snapshot.txt`. Обновляйте его только через `pnpm exec vitest run tests/api.test.ts -u` и проверяйте diff: удалённое или переименованное имя — это мажорная версия.

См. `docs/ARCHITECTURE.md`, `docs/adr/` и `CONTRIBUTING.md`.

## Лицензия

MIT. Не официальный пакет iiko.
