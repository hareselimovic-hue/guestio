import crypto from "crypto";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

/**
 * Bankart Payment Gateway API v3 request signature.
 * message = METHOD + "\n" + SHA512(body, hex) + "\n" + Content-Type + "\n" + Date header + "\n" + request path
 * signature = Base64(HMAC-SHA512(message, sharedSecret))
 */
function sign(method: string, path: string, body: string, contentType: string, dateHeader: string, sharedSecret: string): string {
  const bodyHash = crypto.createHash("sha512").update(body, "utf8").digest("hex");
  const message = [method, bodyHash, contentType, dateHeader, path].join("\n");
  return crypto.createHmac("sha512", sharedSecret).update(message, "utf8").digest("base64");
}

interface BankartCustomer {
  email: string;
  firstName?: string;
  lastName?: string;
  billingAddress1: string;
  billingCity: string;
  billingPostcode: string;
  billingCountry: string;
  ipAddress?: string;
}

interface CreateDebitParams {
  merchantTransactionId: string;
  amount: string; // e.g. "29.97"
  currency: string; // e.g. "BAM"
  successUrl: string;
  cancelUrl: string;
  errorUrl: string;
  callbackUrl: string;
  description?: string;
  language?: string;
  customer: BankartCustomer;
  /** Card on file: register the card with this (customer-initiated) first payment */
  withRegister?: boolean;
}

interface CreateDebitResult {
  redirectUrl: string;
  uuid: string | null;
  raw: unknown;
}

/** Signed POST to /transaction/{apiKey}/{endpoint}; throws on HTTP errors, returns the parsed JSON body. */
async function bankartPost(endpoint: "debit" | "deregister", payload: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const apiKey = requireEnv("BANKART_API_KEY");
  const apiUsername = requireEnv("BANKART_API_USERNAME");
  const apiPassword = requireEnv("BANKART_API_PASSWORD");
  const sharedSecret = requireEnv("BANKART_SHARED_SECRET");
  const apiRoot = process.env.BANKART_API_URL || "https://gateway.bankart.si/api/v3";

  const url = `${apiRoot}/transaction/${apiKey}/${endpoint}`;
  const path = new URL(url).pathname;
  const contentType = "application/json; charset=utf-8";
  const dateHeader = new Date().toUTCString();
  const body = JSON.stringify(payload);

  const signature = sign("POST", path, body, contentType, dateHeader, sharedSecret);
  const authHeader = "Basic " + Buffer.from(`${apiUsername}:${apiPassword}`).toString("base64");

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": contentType,
      "Date": dateHeader,
      "Authorization": authHeader,
      "X-Signature": signature,
    },
    body,
  });

  const raw = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    throw new Error(`Bankart ${endpoint} request failed (${res.status}): ${JSON.stringify(raw)}`);
  }
  return raw;
}

export async function createDebitTransaction(params: CreateDebitParams): Promise<CreateDebitResult> {
  const raw = await bankartPost("debit", {
    merchantTransactionId: params.merchantTransactionId,
    amount: params.amount,
    currency: params.currency,
    successUrl: params.successUrl,
    cancelUrl: params.cancelUrl,
    errorUrl: params.errorUrl,
    callbackUrl: params.callbackUrl,
    description: params.description,
    language: params.language ?? "bs",
    customer: params.customer,
    // The uuid of this transaction becomes the referenceUuid for later merchant-initiated charges
    ...(params.withRegister && { withRegister: true, transactionIndicator: "INITIAL" }),
  });

  const redirectUrl = raw?.redirectUrl as string | undefined;
  if (!redirectUrl) {
    throw new Error(`Bankart response missing redirectUrl: ${JSON.stringify(raw)}`);
  }

  return {
    redirectUrl,
    uuid: (raw?.uuid as string) ?? null,
    raw,
  };
}

export interface SavedCardChargeResult {
  /** FINISHED = charged, PENDING = wait for the callback, ERROR = declined/failed */
  status: "FINISHED" | "PENDING" | "ERROR";
  uuid: string | null;
  error: string | null;
  raw: unknown;
}

/**
 * Merchant-initiated charge on a card registered earlier (withRegister). No redirect, no customer
 * present: referenceUuid = uuid of the registering debit, transactionIndicator = RECURRING.
 * The callback still arrives on callbackUrl, so settlement must be idempotent.
 */
export async function chargeSavedCard(params: {
  merchantTransactionId: string;
  referenceUuid: string;
  amount: string;
  currency: string;
  callbackUrl: string;
  description?: string;
}): Promise<SavedCardChargeResult> {
  const raw = await bankartPost("debit", {
    merchantTransactionId: params.merchantTransactionId,
    referenceUuid: params.referenceUuid,
    transactionIndicator: "RECURRING",
    amount: params.amount,
    currency: params.currency,
    callbackUrl: params.callbackUrl,
    description: params.description,
  });

  const returnType = String(raw?.returnType ?? "");
  const errors = Array.isArray(raw?.errors) ? (raw!.errors as Record<string, unknown>[]) : [];
  const error = errors.map((e) => e.errorMessage ?? e.adapterMessage ?? e.errorCode).filter(Boolean).join("; ") || null;
  const status: SavedCardChargeResult["status"] =
    raw?.success === true && returnType === "FINISHED" ? "FINISHED"
    : raw?.success === true && returnType === "PENDING" ? "PENDING"
    : "ERROR";

  return { status, uuid: (raw?.uuid as string) ?? null, error: status === "ERROR" ? error ?? `returnType=${returnType || "?"}` : null, raw };
}

/** Removes a stored card at Bankart (user cancelled automatic renewal). */
export async function deregisterCard(params: { merchantTransactionId: string; referenceUuid: string }) {
  const raw = await bankartPost("deregister", {
    merchantTransactionId: params.merchantTransactionId,
    referenceUuid: params.referenceUuid,
  });
  if (raw?.success !== true) throw new Error(`Bankart deregister failed: ${JSON.stringify(raw)}`);
}

/** "VISA •••• 4242" from the callback's returnData (card adapters); null if not present. */
export function cardLabelFromCallback(payload: Record<string, unknown>): string | null {
  const rd = payload.returnData as Record<string, unknown> | undefined;
  if (!rd || typeof rd !== "object") return null;
  const last4 = typeof rd.lastFourDigits === "string" ? rd.lastFourDigits : null;
  if (!last4) return null;
  const brand = typeof rd.type === "string" ? rd.type.toUpperCase() : "Kartica";
  return `${brand} •••• ${last4}`;
}

// Bankart docs: reject callbacks whose Date header deviates too far from now (replay protection).
const MAX_CALLBACK_CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * Verifies an incoming Bankart callback: same HMAC scheme as requests, computed over the
 * incoming request's own values (path = our callback route path). Verified against the Sim gateway.
 */
export function verifyCallbackSignature(params: {
  rawBody: string;
  signatureHeader: string | null;
  contentType: string | null;
  dateHeader: string | null;
  path: string;
}): boolean {
  const sharedSecret = process.env.BANKART_SHARED_SECRET;
  if (!sharedSecret || !params.signatureHeader || !params.contentType || !params.dateHeader) {
    return false;
  }

  const sentAt = Date.parse(params.dateHeader);
  if (Number.isNaN(sentAt) || Math.abs(Date.now() - sentAt) > MAX_CALLBACK_CLOCK_SKEW_MS) {
    console.error("[bankart] callback rejected: Date header missing or outside allowed skew", params.dateHeader);
    return false;
  }

  const expected = Buffer.from(sign("POST", params.path, params.rawBody, params.contentType, params.dateHeader, sharedSecret));
  const received = Buffer.from(params.signatureHeader);
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    console.error("[bankart] callback rejected: signature mismatch", { path: params.path });
    return false;
  }
  return true;
}
