import { gunzipSync, inflateSync } from "node:zlib";

import { request as undiciRequest, type Dispatcher } from "undici";

import { InstagramApiError } from "../errors.js";
import type { InstagramErrorCode } from "../errors.js";
import {
  API_V1_PREFIX,
  APP_ID,
  BASE_URL,
  BLOKS_VERSIONING_ID,
  CAPABILITIES,
  CONNECTION_TYPE
} from "./constants.js";
import { mapIgError } from "./ig-errors.js";
import { buildProxyDispatcher } from "./proxy-agent.js";
import { generateSignature } from "./signature.js";
import { harvestResponse, serializeCookies, type IgSessionState } from "./session.js";

/**
 * The single path every Instagram Private API call goes through.
 *
 * Two things make this more than a fetch wrapper. Instagram checks the *shape*
 * of a client — a missing or inconsistent header is a signal that raises a
 * challenge on the account — so the header set is transcribed from aiograpi
 * rather than trimmed to what seems necessary. And Instagram rotates
 * credentials on ordinary responses, so every reply is folded back into the
 * session state.
 */

export type IgRequestContext = {
  session: IgSessionState;
  /** Residential proxy for this account; requests go direct when absent. */
  proxy?: string | null;
  timeoutMs?: number;
  /** Invoked when the response rotated a credential, so the caller can persist. */
  onSessionChanged?: (state: IgSessionState) => Promise<void> | void;
  /**
   * Invoked once per HTTP request that reached Instagram (including retries),
   * so the caller can account API usage. Must not throw.
   */
  onApiCall?: () => void;
};

export type IgRequestOptions = {
  /** Path under /api/v1, e.g. "users/search/". A leading "/" is treated as absolute. */
  path: string;
  method?: "GET" | "POST";
  query?: Record<string, string | number | undefined>;
  /** POST payload; serialized into signed_body. */
  data?: Record<string, unknown>;
  /** Skip the credential headers (used by the pre-login handshake). */
  anonymous?: boolean;
  /**
   * Send `data` exactly as given, without the _uuid/_uid/device_id/guid
   * defaults. Login builds its own payload and has no user id yet.
   */
  skipDefaultData?: boolean;
  /**
   * Return the body instead of throwing when Instagram reports a failure.
   * Login needs to read a rejection — a two-factor challenge arrives as
   * `{"status":"fail","two_factor_required":true,...}` and the identifier
   * inside it is required to continue.
   */
  allowFailureBody?: boolean;
  /**
   * Send a plain form body rather than `signed_body=SIGNATURE.…`.
   *
   * The direct-messaging endpoints reject the signed form; upstream marks them
   * `with_signature=False`. It is per-endpoint, not a global choice.
   */
  unsigned?: boolean;
};

const DEFAULT_TIMEOUT_MS = 60_000;

/** Media transfers are minutes, not seconds — a video can be 100 MiB. */
const UPLOAD_TIMEOUT_MS = 300_000;

// Matches the aiograpi-era policy: only retry idempotent reads, and only for
// failures that come back immediately. A timeout has already consumed the whole
// window, and an Instagram rate limit lasts minutes to hours, so retrying either
// makes things worse rather than better.
const MAX_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 500;
const RETRIABLE: ReadonlySet<InstagramErrorCode> = new Set<InstagramErrorCode>([
  "SERVICE_UNAVAILABLE",
  "BAD_GATEWAY"
]);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildUrl(path: string, query?: IgRequestOptions["query"]): string {
  const suffix = path.startsWith("/") ? path : `${API_V1_PREFIX}/${path}`;
  const url = new URL(suffix, BASE_URL);

  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== "") {
        url.searchParams.set(key, String(value));
      }
    }
  }

  return url.toString();
}

export function buildHeaders(session: IgSessionState, anonymous = false): Record<string, string> {
  const { device } = session;

  const headers: Record<string, string> = {
    "User-Agent": device.userAgent,
    Accept: "*/*",
    "Accept-Encoding": "gzip, deflate",
    "Accept-Language": session.locale.replace("_", "-"),
    "X-IG-App-Locale": session.locale,
    "X-IG-Device-Locale": session.locale,
    "X-IG-Mapped-Locale": session.locale,
    "X-IG-App-ID": APP_ID,
    // Device-ID is the uuid and Family-Device-ID is the phone_id — they are
    // distinct values and Instagram cross-checks them.
    "X-IG-Device-ID": device.uuid,
    "X-IG-Family-Device-ID": device.phoneId,
    "X-IG-Android-ID": device.androidDeviceId,
    "X-IG-Timezone-Offset": String(session.timezoneOffset),
    "X-IG-Connection-Type": CONNECTION_TYPE,
    "x-fb-connection-type": CONNECTION_TYPE,
    "X-IG-Capabilities": CAPABILITIES,
    "X-Bloks-Version-Id": BLOKS_VERSIONING_ID,
    "X-Bloks-Is-Layout-RTL": "false",
    "X-Bloks-Is-Panorama-Enabled": "true",
    "X-IG-WWW-Claim": session.wwwClaim ?? "0",
    "X-FB-HTTP-Engine": "Tigon/MNS/TCP",
    Host: new URL(BASE_URL).host,
    Connection: "keep-alive"
  };

  if (session.mid) headers["X-MID"] = session.mid;

  // Echo the routing state Instagram handed out. These travel as headers rather
  // than cookies — a response from this API carries no Set-Cookie at all — and
  // omitting them makes each request look like a new client.
  for (const [name, value] of Object.entries(session.igU ?? {})) {
    headers[name] = value;
  }

  if (!anonymous) {
    if (session.authorization) headers.Authorization = session.authorization;
    headers["IG-INTENDED-USER-ID"] = session.dsUserId ?? "0";

    const cookies = serializeCookies(session.cookies);
    if (cookies) headers.Cookie = cookies;
    if (session.cookies.csrftoken) headers["X-CSRFToken"] = session.cookies.csrftoken;
  }

  return headers;
}

/**
 * Inject the identifiers Instagram expects alongside a POST payload.
 * Callers supply the meaningful fields; these are boilerplate on every call.
 */
export function withDefaultData(
  session: IgSessionState,
  data: Record<string, unknown>
): Record<string, unknown> {
  return {
    _uuid: session.device.uuid,
    _uid: session.dsUserId ?? "",
    device_id: session.device.androidDeviceId,
    guid: session.device.uuid,
    ...data
  };
}

/**
 * Record what Instagram actually said when a call fails.
 *
 * Without this the mapped error is all that survives, and an unrecognised body
 * collapses into the generic failure message — true but useless for working
 * out whether the client's shape was rejected, the session expired, or a
 * checkpoint was raised.
 *
 * Bodies carry error text and checkpoint URLs, never credentials; request
 * headers do carry credentials and are deliberately not logged.
 */
function logFailure(method: string, path: string, status: number, payload: unknown): void {
  const body = typeof payload === "string" ? payload : JSON.stringify(payload ?? null);
  console.error(`[hirogram-api] ${method} ${path} → ${status} ${body?.slice(0, 500) ?? ""}`);
}

/**
 * undici's low-level `request` does not decompress, unlike `fetch`.
 * The Accept-Encoding header is kept because dropping it would change how the
 * client looks to Instagram, so the body is inflated here instead.
 */
async function readBody(
  body: AsyncIterable<Buffer | Uint8Array>,
  contentEncoding: string
): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk));

  let buffer = Buffer.concat(chunks);
  if (buffer.length === 0) return null;

  try {
    if (contentEncoding.includes("gzip")) buffer = gunzipSync(buffer);
    else if (contentEncoding.includes("deflate")) buffer = inflateSync(buffer);
  } catch {
    // Fall through with the raw bytes; the parse below will surface the shape.
  }

  const text = buffer.toString("utf8");
  if (!text) return null;

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** Re-expose undici's header bag as a Headers so the session code can read Set-Cookie. */
function toHeaders(raw: Record<string, string | string[] | undefined>): Headers {
  const headers = new Headers();

  for (const [name, value] of Object.entries(raw)) {
    if (Array.isArray(value)) {
      for (const entry of value) headers.append(name, entry);
    } else if (value !== undefined) {
      headers.append(name, value);
    }
  }

  return headers;
}

/**
 * The HTTP status of a failure that `allowFailureBody` handed back instead of
 * throwing.
 *
 * `allowFailureBody` exists so login can read a rejection, but returning the
 * body alone throws away the status — and a 429 or a 403 is a fact the caller
 * can act on without parsing anything. Losing it means a rate-limited login
 * reaches `mapIgError` as a plain 400 and falls through to the generic
 * failure message, which tells the caller nothing about waiting.
 *
 * Carried as a non-enumerable symbol property so `JSON.stringify`, spreads and
 * the failure log all see exactly what they saw before.
 */
export const IG_FAILURE_STATUS = Symbol("ig.failureStatus");

export function failureStatus(payload: unknown): number | null {
  if (!payload || typeof payload !== "object") return null;
  const status = (payload as Record<symbol, unknown>)[IG_FAILURE_STATUS];
  return typeof status === "number" ? status : null;
}

/**
 * Fold a reply back into the session and decide whether it was a failure.
 *
 * Shared by the JSON and the binary-upload paths: both rotate credentials and
 * both can report a failure in the body of a 200.
 */
async function handleResponse(
  response: Dispatcher.ResponseData,
  context: IgRequestContext,
  method: string,
  path: string,
  allowFailureBody: boolean
): Promise<unknown> {
  const responseHeaders = toHeaders(response.headers);

  // Harvest before branching on status: Instagram rotates the www-claim and
  // authorization on failures too, and dropping those would invalidate the
  // session on the next call.
  const harvested = harvestResponse(responseHeaders, context.session);
  if (harvested.changed) {
    context.session = harvested.state;
    await context.onSessionChanged?.(harvested.state);
  }

  const payload = await readBody(
    response.body,
    String(response.headers["content-encoding"] ?? "")
  );

  const failedByStatus = response.statusCode >= 400;
  // A 200 can still carry {"status": "fail"}.
  const failedByBody =
    payload !== null &&
    typeof payload === "object" &&
    (payload as { status?: unknown }).status === "fail";

  if (failedByStatus || failedByBody) {
    logFailure(method, path, response.statusCode, payload);

    if (allowFailureBody) {
      // Only stamp a real HTTP failure. A 200 carrying {"status":"fail"} has no
      // status worth passing on, and stamping 200 would slip past the caller's
      // `?? 400` fallback and change how body-only failures are classified.
      if (failedByStatus && payload && typeof payload === "object") {
        Object.defineProperty(payload, IG_FAILURE_STATUS, {
          value: response.statusCode,
          enumerable: false,
          configurable: true
        });
      }
      return payload;
    }

    throw mapIgError(failedByStatus ? response.statusCode : 400, payload);
  }

  return payload;
}

export type IgUploadOptions = {
  /** Absolute path on the API host, e.g. "/rupload_igphoto/<name>". */
  path: string;
  body: Buffer;
  /** The rupload-specific headers: X-Instagram-Rupload-Params, X-Entity-*, Offset. */
  headers: Record<string, string>;
  timeoutMs?: number;
};

/**
 * Send media bytes to the rupload endpoints.
 *
 * These sit outside /api/v1 and take a raw octet-stream rather than a signed
 * form body, but they are the same client to Instagram: the identity headers
 * still have to match, and the reply still rotates credentials. Never retried —
 * a repeat would upload the bytes a second time.
 */
export async function igUpload<T>(
  options: IgUploadOptions,
  context: IgRequestContext
): Promise<T> {
  const dispatcher = context.proxy ? buildProxyDispatcher(context.proxy) : undefined;
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? UPLOAD_TIMEOUT_MS
  );

  try {
    const response = await undiciRequest(new URL(options.path, BASE_URL).toString(), {
      method: "POST",
      headers: { ...buildHeaders(context.session), ...options.headers },
      body: options.body,
      signal: controller.signal,
      dispatcher
    });

    context.onApiCall?.();

    return (await handleResponse(response, context, "POST", options.path, false)) as T;
  } catch (error) {
    throw toInstagramError(error);
  } finally {
    clearTimeout(timeout);
  }
}

async function once(
  options: IgRequestOptions,
  context: IgRequestContext,
  dispatcher: Dispatcher | undefined
): Promise<unknown> {
  const method = options.method ?? "GET";
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    context.timeoutMs ?? DEFAULT_TIMEOUT_MS
  );

  try {
    const headers = buildHeaders(context.session, options.anonymous);
    let body: string | undefined;

    if (method === "POST") {
      headers["Content-Type"] = "application/x-www-form-urlencoded; charset=UTF-8";
      const data = options.skipDefaultData
        ? (options.data ?? {})
        : withDefaultData(context.session, options.data ?? {});

      if (options.unsigned) {
        const form = new URLSearchParams();
        for (const [key, value] of Object.entries(data)) {
          if (value !== undefined && value !== null) form.set(key, String(value));
        }
        body = form.toString();
      } else {
        body = generateSignature(data);
      }
    }

    // Deliberately undici's low-level `request` rather than `fetch`.
    // A spec-compliant fetch adds Sec-Fetch-Site / -Mode / -Dest to every
    // request, and those are forbidden header names so they cannot be removed.
    // The real Instagram app never sends them, and Instagram rejects a client
    // that claims to be the app but does, with "SecFetch Policy violation".
    const response = await undiciRequest(buildUrl(options.path, options.query), {
      method,
      headers,
      body,
      signal: controller.signal,
      dispatcher
    });

    context.onApiCall?.();

    return handleResponse(
      response,
      context,
      method,
      options.path,
      options.allowFailureBody ?? false
    );
  } finally {
    clearTimeout(timeout);
  }
}

function toInstagramError(error: unknown): InstagramApiError {
  if (error instanceof InstagramApiError) return error;

  if (error && typeof error === "object" && "name" in error && error.name === "AbortError") {
    return new InstagramApiError({ code: "TIMEOUT", status: 504, retryable: true });
  }

  return new InstagramApiError({ code: "SERVICE_UNAVAILABLE", status: 503, retryable: true });
}

export async function igRequest<T>(
  options: IgRequestOptions,
  context: IgRequestContext
): Promise<T> {
  const dispatcher = context.proxy ? buildProxyDispatcher(context.proxy) : undefined;
  const canRetry = (options.method ?? "GET") === "GET";

  let lastError: InstagramApiError | null = null;

  for (let attempt = 0; attempt <= (canRetry ? MAX_RETRIES : 0); attempt += 1) {
    try {
      return (await once(options, context, dispatcher)) as T;
    } catch (error) {
      lastError = toInstagramError(error);

      if (!canRetry || !RETRIABLE.has(lastError.code) || attempt === MAX_RETRIES) {
        throw lastError;
      }

      await delay(RETRY_BASE_DELAY_MS * 2 ** attempt);
    }
  }

  throw lastError ?? new InstagramApiError({ code: "UNKNOWN", status: 502, retryable: false });
}
