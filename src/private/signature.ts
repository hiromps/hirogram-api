/**
 * Body encoding for Instagram Private API POST requests.
 *
 * Despite the name there is no cryptographic signature any more: the current
 * app version sends the literal prefix "SIGNATURE." followed by URL-encoded
 * JSON. Transcribed from aiograpi's `generate_signature` / `generate_jazoest`.
 */

const ASCII_PRINTABLE_MAX = 0x7e; // "~" — Python escapes everything above this

/**
 * Escape everything Python's `json.dumps(..., ensure_ascii=True)` would escape.
 * Matters in practice: captions and DM text are Japanese, and Instagram
 * receives \uXXXX escapes from the official client rather than raw UTF-8.
 * Surrogate pairs are emitted as two escapes, which is also what Python does.
 */
function escapeNonAscii(input: string): string {
  let output = "";

  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);

    if (code > ASCII_PRINTABLE_MAX) {
      output += `\\u${code.toString(16).padStart(4, "0")}`;
    } else {
      output += input[index];
    }
  }

  return output;
}

type Separators = { item: string; key: string };

/** Python's `json.dumps` defaults. */
const DEFAULT_SEPARATORS: Separators = { item: ", ", key: ": " };

/** What `json.dumps(..., separators=(",", ":"))` produces. */
const COMPACT_SEPARATORS: Separators = { item: ",", key: ":" };

function dumps(value: unknown, separators: Separators): string {
  if (value === null || value === undefined) return "null";

  switch (typeof value) {
    case "string":
      return escapeNonAscii(JSON.stringify(value));
    case "number":
      return Number.isFinite(value) ? JSON.stringify(value) : "null";
    case "boolean":
      return value ? "true" : "false";
    default:
      break;
  }

  if (Array.isArray(value)) {
    return `[${value.map((entry) => dumps(entry, separators)).join(separators.item)}]`;
  }

  if (typeof value === "object") {
    const body = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .map(
        ([key, entryValue]) =>
          `${escapeNonAscii(JSON.stringify(key))}${separators.key}${dumps(entryValue, separators)}`
      )
      .join(separators.item);
    return `{${body}}`;
  }

  return "null";
}

/**
 * Serialize the way Python's `json.dumps` does by default: ", " between items,
 * ": " between key and value, and non-ASCII escaped.
 */
export function pythonJsonDumps(value: unknown): string {
  return dumps(value, DEFAULT_SEPARATORS);
}

/**
 * The same, without the spaces.
 *
 * Upstream serializes the insights query parameters with
 * `separators=(",", ":")`, and the result is a *value* inside the signed body
 * rather than the body itself — so the spacing is part of what Instagram
 * receives, not an internal formatting choice.
 */
export function pythonJsonDumpsCompact(value: unknown): string {
  return dumps(value, COMPACT_SEPARATORS);
}

/**
 * Python's `urllib.parse.quote_plus`: percent-encode everything outside
 * [A-Za-z0-9_.-~] and encode space as "+". `encodeURIComponent` leaves
 * !*'() alone, so those are escaped explicitly.
 */
export function quotePlus(input: string): string {
  return encodeURIComponent(input)
    .replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, "+");
}

/** Build the `signed_body=SIGNATURE.<url-encoded json>` request body. */
export function generateSignature(data: unknown): string {
  const json = typeof data === "string" ? data : pythonJsonDumps(data);
  return `signed_body=SIGNATURE.${quotePlus(json)}`;
}

/** `jazoest` is the sum of the phone_id's char codes, prefixed with "2". */
export function generateJazoest(phoneId: string): string {
  let sum = 0;

  for (let index = 0; index < phoneId.length; index += 1) {
    sum += phoneId.charCodeAt(index);
  }

  return `2${sum}`;
}
