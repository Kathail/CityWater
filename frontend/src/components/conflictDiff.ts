export interface FieldDiffRow {
  field: string;
  serverValue: unknown;
  localValue: unknown;
  changed: boolean;
}

export interface LiveTargetResolution {
  url: string;
  /** When patching a nested route stop (`/work-orders/<wo>/assets/<uid>`),
   * extract the matching item from the parent WO's `assets` array. */
  nestedAssetUid?: string;
}

const DIRECT_READABLE_RESOURCES = new Set([
  "work-orders",
  "service-requests",
  "inspections",
  "assets",
  "schedules",
]);

/**
 * Resolve a queued PATCH/PUT URL to the safe GET URL of the live server record.
 */
export function resolveLiveTarget(method: string, rawUrl: string): LiveTargetResolution | null {
  if (method !== "PATCH" && method !== "PUT") return null;
  const pathname = rawUrl.split("?")[0];
  const segments = pathname
    .replace(/^\/api\/v1\//, "")
    .split("/")
    .filter(Boolean);
  if (segments.length === 2 && DIRECT_READABLE_RESOURCES.has(segments[0])) {
    return { url: `/api/v1/${segments[0]}/${segments[1]}` };
  }
  if (segments.length === 4 && segments[0] === "work-orders" && segments[2] === "assets") {
    return {
      url: `/api/v1/work-orders/${segments[1]}`,
      nestedAssetUid: decodeURIComponent(segments[3]),
    };
  }
  return null;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

function flattenEntries(
  obj: Record<string, unknown>,
  prefix = "",
  depth = 0,
): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isPlainObject(value) && depth < 4 && Object.keys(value).length > 0) {
      for (const [subPath, subVal] of flattenEntries(value, path, depth + 1)) {
        out.set(subPath, subVal);
      }
    } else {
      out.set(path, value);
    }
  }
  return out;
}

function getNestedValue(obj: Record<string, unknown>, dotPath: string): unknown {
  const parts = dotPath.split(".");
  let curr: unknown = obj;
  for (const part of parts) {
    if (!isPlainObject(curr) || !Object.prototype.hasOwnProperty.call(curr, part)) {
      return undefined;
    }
    curr = curr[part];
  }
  return curr;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return false;
  if (typeof a === "object" && typeof b === "object") {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Compute field-by-field diff rows for every key modified in `queuedPayload`
 * compared against the live `serverRecord`.
 */
export function computeFieldDiff(
  serverRecord: Record<string, unknown>,
  queuedPayload: Record<string, unknown>,
): FieldDiffRow[] {
  const flatLocal = flattenEntries(queuedPayload);
  const rows: FieldDiffRow[] = [];
  for (const [field, localValue] of flatLocal.entries()) {
    const serverValue = getNestedValue(serverRecord, field);
    rows.push({
      field,
      serverValue,
      localValue,
      changed: !valuesEqual(serverValue, localValue),
    });
  }
  rows.sort((a, b) => Number(b.changed) - Number(a.changed) || a.field.localeCompare(b.field));
  return rows;
}

export function formatDiffValue(val: unknown): string {
  if (val === undefined || val === null || val === "") return "—";
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}
