import crypto from "node:crypto";
import { getDb } from "@/db/client";
import { conflictError, unprocessableError, validationError } from "@/lib/errors";

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const v = record[key];
      if (v !== undefined) {
        sorted[key] = sortKeysDeep(v);
      }
    }
    return sorted;
  }
  return value;
}

export function hashRequestPayload(payload: unknown): string {
  const canonical = JSON.stringify(sortKeysDeep(payload ?? null));
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

interface IdempotencyRow {
  idempotency_key: string;
  method: string;
  path: string;
  request_hash: string;
  status: "in_progress" | "completed";
  response_status: number | null;
  response_body: unknown;
  expires_at: string | Date;
}

export interface IdempotentResult<T> {
  status: number;
  body: T;
  replayed: boolean;
}

/**
 * Executes a mutating handler safely under an optional Idempotency-Key.
 * - Identical key + identical payload -> replays stored response without re-running handler.
 * - Identical key + different payload -> throws 422 IDEMPOTENCY_KEY_REUSED.
 * - Concurrent in-flight request -> throws 409 IDEMPOTENCY_IN_PROGRESS.
 */
export async function withIdempotency<T>(params: {
  idempotencyKey: string | null;
  method: string;
  path: string;
  requestBody: unknown;
  handler: () => Promise<{ status: number; body: T }>;
}): Promise<IdempotentResult<T>> {
  const rawKey = params.idempotencyKey?.trim() || null;
  if (!rawKey) {
    const res = await params.handler();
    return { ...res, replayed: false };
  }

  if (rawKey.length > 255) {
    throw validationError("Idempotency-Key header must be 255 characters or fewer.");
  }

  const db = await getDb();
  const method = params.method.toUpperCase();
  const requestHash = hashRequestPayload(params.requestBody);

  // Clean up if an existing key is already expired
  await db.query(
    `DELETE FROM idempotency_keys
     WHERE idempotency_key = $1 AND method = $2 AND path = $3 AND expires_at <= NOW()`,
    [rawKey, method, params.path]
  );

  // Attempt atomic lock acquisition via INSERT ... ON CONFLICT DO NOTHING
  const inserted = await db.query<{ idempotency_key: string }>(
    `INSERT INTO idempotency_keys (idempotency_key, method, path, request_hash, status)
     VALUES ($1, $2, $3, $4, 'in_progress')
     ON CONFLICT (idempotency_key, method, path) DO NOTHING
     RETURNING idempotency_key`,
    [rawKey, method, params.path, requestHash]
  );

  if (inserted.rows.length === 0) {
    const existingRes = await db.query<IdempotencyRow>(
      `SELECT idempotency_key, method, path, request_hash, status, response_status, response_body, expires_at
       FROM idempotency_keys
       WHERE idempotency_key = $1 AND method = $2 AND path = $3`,
      [rawKey, method, params.path]
    );

    const existing = existingRes.rows[0];
    if (!existing) {
      // Extremely rare race where key expired/deleted between INSERT and SELECT
      throw conflictError(
        "IDEMPOTENCY_CONFLICT",
        "Idempotency state changed concurrently; please retry."
      );
    }

    if (existing.request_hash !== requestHash) {
      throw unprocessableError(
        "IDEMPOTENCY_KEY_REUSED",
        "Idempotency-Key cannot be reused with a different request payload."
      );
    }

    if (existing.status === "in_progress") {
      throw conflictError(
        "IDEMPOTENCY_IN_PROGRESS",
        "A request with this Idempotency-Key is currently being processed. Please retry shortly."
      );
    }

    return {
      status: existing.response_status ?? 200,
      body: existing.response_body as T,
      replayed: true,
    };
  }

  try {
    const result = await params.handler();

    await db.query(
      `UPDATE idempotency_keys
       SET status = 'completed',
           response_status = $1,
           response_body = $2::jsonb
       WHERE idempotency_key = $3 AND method = $4 AND path = $5`,
      [result.status, JSON.stringify(result.body), rawKey, method, params.path]
    );

    return { ...result, replayed: false };
  } catch (err) {
    // Release the lock on error so clients can fix/retry safely
    await db
      .query(
        `DELETE FROM idempotency_keys
         WHERE idempotency_key = $1 AND method = $2 AND path = $3 AND status = 'in_progress'`,
        [rawKey, method, params.path]
      )
      .catch(() => undefined);
    throw err;
  }
}
