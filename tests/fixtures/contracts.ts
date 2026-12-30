import type {
  CommandsStatusResponse,
  DeliveriesCreateParams,
  DeliveriesCreateResponse,
  InventoryStoragesListV2Response,
  MenuByIdV3Response,
  NomenclatureProductListV2Response,
  OrganizationsListResponse,
} from "../../src/index.js";

export const tokenResponse = {
  correlationId: "token-c-1",
  token: "contract-token",
} satisfies { correlationId: string; token: string };

export const organizationsListResponse = {
  correlationId: "c-org",
  organizations: [{ responseType: "Simple", id: "org-1", name: "Contract Org" }],
} satisfies OrganizationsListResponse;

export const deliveriesCreateRequest = {
  organizationId: "org-1",
  terminalGroupId: "terminal-1",
  order: {
    phone: "+10000000000",
    orderServiceType: "DeliveryByCourier",
    items: [{ type: "Product", productId: "product-1", price: 450, amount: 1 }],
  },
} satisfies DeliveriesCreateParams;

export const deliveriesCreateResponse = {
  correlationId: "cmd-1",
  orderInfo: {
    id: "order-1",
    organizationId: "org-1",
    timestamp: 1700000000000,
    creationStatus: "Success",
  },
} satisfies DeliveriesCreateResponse;

export const menuByIdV3Response = {
  id: "menu-1",
  name: "Contract Menu",
  description: null,
  buttonImageUrl: null,
  products: null,
  modifiers: null,
  taxCategories: null,
  productCategories: null,
  allergenGroups: null,
  customerTagGroups: null,
  schedules: null,
  overrideTaxCategories: null,
  itemsGroups: null,
} satisfies MenuByIdV3Response;

export const productListResponse = {
  items: [{ productId: "product-1", name: "Dish" }],
  limit: 100,
  offset: 0,
  totalCount: 1,
} satisfies NomenclatureProductListV2Response;

export const storageListResponse = {
  stores: [{ id: "store-1", name: "Main Store" }],
} satisfies InventoryStoragesListV2Response;

export const commandInProgress = { state: "InProgress" } satisfies CommandsStatusResponse;
export const commandSuccess = { state: "Success" } satisfies CommandsStatusResponse;
export const commandError = {
  state: "Error",
  errorReason: "front rejected",
  exception: { message: "front rejected" },
} satisfies CommandsStatusResponse;

export const transportErrorEnvelope = {
  correlationId: "c-400",
  error: "BAD_INPUT",
  errorDescription: "Invalid request",
};

export const officeErrorEnvelope = {
  errorCode: "Validation_IncorrectPhone",
  message: "Incorrect phone",
};
