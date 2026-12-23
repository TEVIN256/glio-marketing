export * from "./types.ts";
export { TikTokConnector, type TikTokAdvertiser, type TikTokConnectorOptions } from "./tiktok/connector.ts";
export * as tiktokApi from "./tiktok/api.ts";
export { DEMO_EXTERNAL_ID, demoTikTokFetch } from "./demo.ts";
export * from "./campaigns.ts";
export {
  ZidConnector, type ZidConnectorOptions, type ZidTokens, type ZidStore, type RedactedOrder, type ZidOrdersDay,
  redactOrder, utcOffsetFor, ZID_ORDERS_ENDPOINT, ZID_PAGE_SIZE, ZID_WEBHOOKS_ENDPOINT,
} from "./zid/connector.ts";
export { ZID_APP_EVENTS, type ZidAppEvent, type ZidAppEventName, type ZidEventParse, parseZidEvent } from "./zid/events.ts";
export {
  SallaConnector, type SallaConnectorOptions, type SallaTokens, type SallaStore, type SallaRedactedOrder, type SallaOrdersDay,
  redactSallaOrder, storeDayOf, SALLA_ORDERS_ENDPOINT, SALLA_PAGE_SIZE, SALLA_SCOPE,
} from "./salla/connector.ts";
export {
  SnapchatConnector, type SnapchatConnectorOptions, type SnapchatTokens, type SnapchatAdAccount,
  microToDecimal, dayStart, localDate, SNAPCHAT_SCOPE, SNAPCHAT_MAX_DAYS,
} from "./snapchat/connector.ts";
export {
  MetaConnector, type MetaConnectorOptions, type MetaToken, type MetaAdAccount,
  appSecretProof, purchaseOf, META_API_BASE, META_GRAPH_VERSION, META_MAX_DAYS, META_PURCHASE_ACTION_TYPES,
} from "./meta/connector.ts";
export {
  GoogleAdsConnector, type GoogleAdsConnectorOptions, type GoogleTokens, type GoogleAdsAccount,
  parseGoogleAdsExternalId, GOOGLE_ADS_API_BASE, GOOGLE_ADS_API_VERSION, GOOGLE_ADS_SCOPE, GOOGLE_ADS_MAX_DAYS,
} from "./google-ads/connector.ts";
