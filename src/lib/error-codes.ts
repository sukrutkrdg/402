/**
 * What each HTTP status of a paid path means, and whether money moved.
 *
 * One list for openapi.json, llms.txt and /agents, so the three cannot disagree.
 * Coinbase asks for documented errors before it features a seller
 * (docs.cdp.coinbase.com/x402/seller/get-discovered), and an agent that knows a
 * 502 was free can retry without asking its owner.
 */
export const ERROR_CODES = {
  "400": "An input is missing or wrong; the message says which. Not charged. Fix the input before you retry.",
  "402": "Payment required. The body carries the price, the inputs and an example.",
  "403": "The owner's policy for this fleet token does not allow the call. Not charged.",
  "404": "No service with that name. Not charged.",
  "409": "This payment or discount was already used. Ask again for a new price.",
  "429": "Too many requests. Wait a moment, then retry.",
  "500": "A fault on our side. Not charged.",
  "502": "A data source did not answer, so there is no result to sell. Not charged. Retry shortly.",
  "503": "Payment or storage is briefly unavailable. Not charged. Retry shortly.",
  "504": "The service did not finish in time. Not charged. Retry shortly.",
} as const;
