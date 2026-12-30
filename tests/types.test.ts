import { describe, expectTypeOf, it } from "vitest";
import type {
  CommandStatus,
  DeliveriesCreateParams,
  FinanceBalanceSheetListParams,
  NomenclatureProductListV2Params,
  RequestOf,
  ReservesCreateParams,
  ResponseOf,
  TableOrdersByIdResponse,
  TableOrdersCreateParams,
} from "../src/index.js";
import { fakeIiko, makeClient } from "./helpers.js";

type CreateOrderBody = RequestOf<"/api/1/deliveries/create">;
type CreateOrderItem = NonNullable<CreateOrderBody["order"]["items"]>[number];
type CreateOrderPayment = NonNullable<NonNullable<CreateOrderBody["order"]>["payments"]>[number];
type CreateOrderCustomer = NonNullable<NonNullable<CreateOrderBody["order"]>["customer"]>;

describe("response types", () => {
  it("keeps the payload of a documented JSON 200", () => {
    expectTypeOf<ResponseOf<"/api/1/organizations">>().toHaveProperty("organizations");
  });

  it("keeps the payload of a documented JSON 201", () => {
    expectTypeOf<ResponseOf<"/api/nomenclature/v2/product/create">>().toHaveProperty("productId");
    expectTypeOf<ResponseOf<"/api/inventory/v1/incoming_invoice/create">>().toHaveProperty(
      "documentId",
    );
    expectTypeOf<ResponseOf<"/api/inventory/v2/incoming_invoice/create">>().toHaveProperty(
      "documentId",
    );
    expectTypeOf<ResponseOf<"/api/finance/v1/account/create">>().toHaveProperty("id");
  });

  it("exposes the ingredients added to a sales document response", () => {
    type Item = NonNullable<ResponseOf<"/api/inventory/v1/sales_document/get">["items"]>[number];
    expectTypeOf<Item>().toHaveProperty("ingredients");
  });

  it("exposes the new inventory, nomenclature and payment responses", () => {
    expectTypeOf<ResponseOf<"/api/inventory/v1/costings/sliding_avg/list">>().toHaveProperty(
      "items",
    );
    expectTypeOf<ResponseOf<"/api/inventory/v1/department-un-code/list">>().toHaveProperty("items");
    expectTypeOf<ResponseOf<"/api/inventory/v1/hierarchy/get">>().toHaveProperty("items");
    expectTypeOf<
      ResponseOf<"/api/inventory/v1/incoming_invoice/modify/cancel_payment">
    >().toHaveProperty("cancelledCount");
    expectTypeOf<ResponseOf<"/api/nomenclature/v1/price-category/list">>().toHaveProperty("items");
  });

  it("exposes the fields added to existing responses", () => {
    type Invoice = ResponseOf<"/api/inventory/v1/incoming_invoice/list">[number];
    type Payment = ResponseOf<"/api/inventory/v1/incoming_invoice/modify/add_payment">;
    expectTypeOf<Invoice>().toHaveProperty("status");
    expectTypeOf<Payment>().toHaveProperty("departmentId");
  });

  it("is void for the one operation documented with an empty 200", () => {
    expectTypeOf<ResponseOf<"/api/1/deliveries/update_tracking_link">>().toEqualTypeOf<void>();
  });
});

describe("request types", () => {
  it("is undefined for a body-less operation", () => {
    expectTypeOf<RequestOf<"/api/2/menu">>().toEqualTypeOf<undefined>();
  });

  it("exports a named type per operation that matches the path type", () => {
    expectTypeOf<DeliveriesCreateParams>().toEqualTypeOf<CreateOrderBody>();
  });

  it("lets a caller omit a body only when its schema has no required fields", () => {
    const client = makeClient(fakeIiko().fetch);

    expectTypeOf(client.office.finance.balanceSheet.list)
      .parameter(0)
      .toEqualTypeOf<FinanceBalanceSheetListParams | undefined>();
    // @ts-expect-error deliveries.create still requires its body
    void (() => client.transport.deliveries.create());
  });

  it("requires a body in call() when the operation requires one", () => {
    const client = makeClient(fakeIiko().fetch);
    const body: CreateOrderBody = {
      organizationId: "org",
      terminalGroupId: "group",
      order: {
        phone: "+10000000000",
        orderServiceType: "DeliveryByCourier",
        items: [{ type: "Product", productId: "p", price: 0, amount: 1 }],
      },
    };

    // @ts-expect-error deliveries/create requires its body
    void (() => client.call("/api/1/deliveries/create"));
    void (() => client.call("/api/1/organizations"));
    void (() => client.call("/api/1/deliveries/create", body));
    expectTypeOf(body).toHaveProperty("organizationId");
  });
});

describe("order items", () => {
  it("requires productId and price on a product item", () => {
    const item: CreateOrderItem = { type: "Product", productId: "p-1", price: 0, amount: 1 };
    // @ts-expect-error productId is required for a product item
    const noProduct: CreateOrderItem = { type: "Product", price: 0, amount: 1 };
    // @ts-expect-error price is required for a product item
    const noPrice: CreateOrderItem = { type: "Product", productId: "p-1", amount: 1 };
    expectTypeOf(item).toHaveProperty("productId");
    expectTypeOf(noProduct).toEqualTypeOf<CreateOrderItem>();
    expectTypeOf(noPrice).toEqualTypeOf<CreateOrderItem>();
  });

  it("accepts a typed product item without a cast", () => {
    const item: CreateOrderItem = { type: "Product", productId: "p-1", price: 0, amount: 1 };
    const items: CreateOrderItem[] = [item];
    expectTypeOf(items).toEqualTypeOf<CreateOrderItem[]>();
  });
});

describe("payments", () => {
  it("is a discriminated union of the known kinds", () => {
    expectTypeOf<CreateOrderPayment["paymentTypeKind"]>().toEqualTypeOf<
      "Cash" | "Card" | "LoyaltyCard" | "External" | "Credit"
    >();

    const cash: CreateOrderPayment = { paymentTypeKind: "Cash", sum: 10, paymentTypeId: "p" };
    // @ts-expect-error a kind that is not in the discriminator mapping
    const bitcoin: CreateOrderPayment = { paymentTypeKind: "Bitcoin", sum: 10, paymentTypeId: "p" };
    // @ts-expect-error sum is required on every variant
    const noSum: CreateOrderPayment = { paymentTypeKind: "Cash", paymentTypeId: "p" };
    void [cash, bitcoin, noSum];
  });
});

describe("customers", () => {
  it("keeps the variant fields of a nested union", () => {
    expectTypeOf<CreateOrderCustomer["type"]>().toEqualTypeOf<"regular" | "one-time">();

    const regular: CreateOrderCustomer = { type: "regular", id: "c1", name: "Ann" };
    const anonymous: CreateOrderCustomer = { type: "one-time", name: "Guest" };
    // @ts-expect-error the one-time variant requires a name
    const nameless: CreateOrderCustomer = { type: "one-time" };
    // @ts-expect-error surname belongs to the regular variant only
    const mixed: CreateOrderCustomer = { type: "one-time", name: "Guest", surname: "Lee" };
    void [regular, anonymous, nameless, mixed];
  });
});

describe("customer unions", () => {
  it("accepts both customer kinds in reserves", () => {
    expectTypeOf<ReservesCreateParams["customer"]["type"]>().toEqualTypeOf<
      "regular" | "one-time"
    >();

    const regular: ReservesCreateParams["customer"] = { type: "regular", name: "Ann" };
    const oneTime: ReservesCreateParams["customer"] = { type: "one-time", name: "Guest" };
    void [regular, oneTime];
  });

  it("accepts both customer kinds in table orders", () => {
    type TableOrder = NonNullable<TableOrdersCreateParams["order"]>;
    type Customer = NonNullable<TableOrder["customer"]>;
    expectTypeOf<Customer["type"]>().toEqualTypeOf<"regular" | "one-time">();

    const regular: TableOrder["customer"] = { type: "regular", name: "Ann" };
    const oneTime: TableOrder["customer"] = { type: "one-time", name: "Guest" };
    void [regular, oneTime];
  });

  it("keeps customer.type in a table order response", () => {
    type Order = NonNullable<TableOrdersByIdResponse["orders"][number]["order"]>;
    type Customer = NonNullable<Order["customer"]>;
    expectTypeOf<Customer["type"]>().toEqualTypeOf<"regular" | "one-time">();
  });
});

describe("command status", () => {
  it("narrows by state", () => {
    const status = {} as CommandStatus;
    if (status.state === "Error") expectTypeOf(status).toHaveProperty("errorReason");
    expectTypeOf<CommandStatus["state"]>().toEqualTypeOf<"InProgress" | "Success" | "Error">();
  });
});

describe("filters", () => {
  it("suggests the documented comparison operators", () => {
    type Filter = NonNullable<NomenclatureProductListV2Params["filters"]>[number];

    const filter: Filter = { field: "type", op: "in", values: ["DISH"] };
    // @ts-expect-error an operator iiko does not document
    const unknown: Filter = { field: "type", op: "includes", values: ["DISH"] };

    expectTypeOf<NonNullable<Filter["op"]>>().toEqualTypeOf<
      "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "in" | "nin" | "like" | "blank" | "notblank"
    >();
    void [filter, unknown];
  });
});
