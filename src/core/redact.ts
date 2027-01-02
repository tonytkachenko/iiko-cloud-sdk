export interface RedactionOptions {
  /** Redact personal data in addition to credentials. Defaults to true. */
  pii?: boolean;
}

const SECRET_KEY = /(token|secret|password|credentials?|authorization|apiKey|apiLogin|appId)$/i;
const PII_KEY =
  /(?:phone(?:Number)?|mobile|email|address(?:es)?|comments?|firstName|lastName|middleName|fullName(?:English)?|surName|surname|birthday|birthdate|cardTrack|cardNumber|customerName|guestName|clientName)$/i;
const CUSTOMER_MARKER =
  /(?:phone(?:Number)?|mobile|email|surname|surName|middleName|birthday|birthdate|cardTrack|cardNumber)$/i;
const PII_PARENTS = /^(customer|guest|client)s?$/i;
const BEARER = /(Bearer\s+)[\w.~+/-]+=*/gi;
const SECRET_ASSIGNMENT =
  /\b(apiKey|apiLogin|appId|clientSecret|token|secret|password|credential|authorization)\b(\s*[:=]\s*)([^\s,;]+)/gi;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{1,}\b/gi;
const PHONE = /(?<![0-9a-f-])\+?\d[\d\s().-]{7,18}\d(?![0-9a-f-])/gi;
const DATE = /^\d{4}-\d{2}-\d{2}/;
const REDACTED = "[redacted]";

const resolveOptions = (options?: RedactionOptions): Required<RedactionOptions> => ({
  pii: options?.pii ?? true,
});

function redactString(value: string, options: Required<RedactionOptions>): string {
  let result = value.replace(BEARER, `$1${REDACTED}`).replace(SECRET_ASSIGNMENT, `$1$2${REDACTED}`);
  if (options.pii) {
    result = result
      .replace(EMAIL, REDACTED)
      .replace(PHONE, (match) => (DATE.test(match) ? match : REDACTED));
  }
  return result;
}

/** Redacts credentials and, by default, personal data in strings. */
export function redactText(value: string, options?: RedactionOptions): string {
  return redactString(value, resolveOptions(options));
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function redactValue(
  value: unknown,
  options: Required<RedactionOptions>,
  active: WeakSet<object>,
  parentKey?: string,
): unknown {
  if (typeof value === "string") return redactString(value, options);
  if (Array.isArray(value)) {
    if (active.has(value)) return "[circular]";
    active.add(value);
    try {
      return value.map((item) => redactValue(item, options, active, parentKey));
    } finally {
      active.delete(value);
    }
  }
  if (value !== null && typeof value === "object") {
    if (!isPlainObject(value)) return value;
    if (active.has(value)) return "[circular]";
    active.add(value);
    try {
      const result: Record<string, unknown> = {};
      const entries = Object.entries(value);
      const customerContext =
        (parentKey !== undefined && PII_PARENTS.test(parentKey)) ||
        entries.some(([key]) => CUSTOMER_MARKER.test(key));
      for (const [key, item] of entries) {
        const secret = SECRET_KEY.test(key);
        const pii =
          options.pii &&
          typeof item !== "boolean" &&
          (PII_KEY.test(key) || (key === "name" && customerContext));
        result[key] = secret || pii ? REDACTED : redactValue(item, options, active, key);
      }
      return result;
    } finally {
      active.delete(value);
    }
  }
  return value;
}

/**
 * Replaces credentials and, by default, personal data found in keys and values, recursively.
 */
export function redact(value: unknown, options?: RedactionOptions): unknown {
  return redactValue(value, resolveOptions(options), new WeakSet<object>());
}
