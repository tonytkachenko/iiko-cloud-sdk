export interface RedactionOptions {
  /** Redact personal data in addition to credentials. Defaults to true. */
  pii?: boolean;
}

const SECRET_KEY = /(token|secret|password|credentials?|authorization|apiKey|apiLogin|appId)$/i;
const PII_KEY =
  /(phone|mobile|email|address|comment|firstName|lastName|fullName|customerName|guestName|clientName|surname|middleName|birthday|birthdate|cardTrack|cardNumber)/i;
const PII_PARENTS = /^(customer|guest|client)s?$/i;
const PII_MARKERS = new Set([
  "phone",
  "mobile",
  "email",
  "surname",
  "surName",
  "middleName",
  "birthday",
  "birthdate",
  "cardTrack",
  "cardNumber",
]);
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

/**
 * Replaces credentials and, by default, personal data found in keys and values, recursively.
 */
export function redact(
  value: unknown,
  options?: RedactionOptions,
  seen = new WeakSet<object>(),
  parentKey?: string,
): unknown {
  const resolved = resolveOptions(options);
  if (typeof value === "string") return redactString(value, resolved);
  if (Array.isArray(value)) {
    return value.map((item) => redact(item, resolved, seen, parentKey));
  }
  if (value !== null && typeof value === "object") {
    if (seen.has(value)) return "[circular]";
    seen.add(value);
    const result: Record<string, unknown> = {};
    const entries = Object.entries(value);
    const customerContext =
      (parentKey !== undefined && PII_PARENTS.test(parentKey)) ||
      entries.some(([key]) => PII_MARKERS.has(key));
    for (const [key, item] of entries) {
      const secret = SECRET_KEY.test(key);
      const pii = resolved.pii && (PII_KEY.test(key) || (key === "name" && customerContext));
      result[key] = secret || pii ? REDACTED : redact(item, resolved, seen, key);
    }
    return result;
  }
  return value;
}
