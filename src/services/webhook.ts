import crypto from "node:crypto";
import { getDb } from "@/db/client";
import type { OrderEvent, StampOrder, WebhookDelivery } from "@/domain/stamp-order";
import { notFoundError } from "@/lib/errors";

export function getWebhookSigningSecret(): string {
  return process.env.WEBHOOK_SIGNING_SECRET?.trim() || "dev_esahayak_webhook_secret_change_in_prod";
}

export function signWebhookPayload(
  timestampUnix: number,
  rawBody: string,
  secret: string = getWebhookSigningSecret()
): string {
  const signedContent = `${timestampUnix}.${rawBody}`;
  const digest = crypto.createHmac("sha256", secret).update(signedContent).digest("hex");
  return `t=${timestampUnix},v1=${digest}`;
}

export function verifyWebhookSignature(
  signatureHeader: string | null,
  rawBody: string,
  secret: string = getWebhookSigningSecret(),
  toleranceSeconds = 300
): boolean {
  if (!signatureHeader) return false;
  const parts = Object.fromEntries(
    signatureHeader.split(",").map((kv) => {
      const idx = kv.indexOf("=");
      return idx > 0 ? [kv.slice(0, idx).trim(), kv.slice(idx + 1).trim()] : ["", ""];
    })
  );

  const timestamp = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isFinite(timestamp) || !v1) return false;

  const nowUnix = Math.floor(Date.now() / 1000);
  if (Math.abs(nowUnix - timestamp) > toleranceSeconds) {
    return false;
  }

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");

  const expectedBuf = Buffer.from(expected, "hex");
  const actualBuf = Buffer.from(v1, "hex");
  if (expectedBuf.length !== actualBuf.length) return false;

  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export function buildStatusChangedPayload(
  order: StampOrder,
  event: OrderEvent
): Record<string, unknown> {
  return {
    id: event.id,
    event: "order.status_changed",
    createdAt: event.createdAt,
    data: {
      orderId: order.id,
      orderNumber: order.orderNumber,
      previousStatus: event.fromStatus,
      status: order.status,
      state: order.state,
      documentType: order.documentType,
      amount: order.amount,
      amountPaise: order.amountPaise,
      currency: order.currency,
      version: order.version,
      actor: event.actor,
      note: event.note,
      updatedAt: order.updatedAt,
    },
  };
}

export interface WebhookDeliveryRow {
  id: string;
  order_id: string;
  event_id: string;
  event_type: string;
  target_url: string;
  payload: Record<string, unknown>;
  signature: string;
  status: "pending" | "delivered" | "failed";
  attempts: number;
  last_http_status: number | null;
  last_error: string | null;
  next_attempt_at: string | Date | null;
  delivered_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

function toIso(val: string | Date | null): string | null {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

export function mapWebhookDeliveryRow(row: WebhookDeliveryRow): WebhookDelivery {
  return {
    id: row.id,
    orderId: row.order_id,
    eventId: row.event_id,
    eventType: row.event_type,
    targetUrl: row.target_url,
    payload: row.payload,
    signature: row.signature,
    status: row.status,
    attempts: Number(row.attempts),
    lastHttpStatus: row.last_http_status !== null ? Number(row.last_http_status) : null,
    lastError: row.last_error,
    nextAttemptAt: toIso(row.next_attempt_at),
    deliveredAt: toIso(row.delivered_at),
    createdAt: toIso(row.created_at)!,
    updatedAt: toIso(row.updated_at)!,
  };
}

export type WebhookFetchFn = (
  url: string,
  init: RequestInit
) => Promise<{ ok: boolean; status: number; text?: () => Promise<string> }>;

export interface DispatchOptions {
  fetchFn?: WebhookFetchFn;
  maxAttempts?: number;
  baseDelayMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(httpStatus: number): boolean {
  return httpStatus === 408 || httpStatus === 429 || httpStatus >= 500;
}

/**
 * Dispatches a pending/failed webhook delivery with exponential backoff retries.
 * Always persists the final outcome in Postgres without throwing if remote endpoint fails.
 */
export async function dispatchWebhookDelivery(
  deliveryId: string,
  options: DispatchOptions = {}
): Promise<WebhookDelivery> {
  const db = await getDb();
  const res = await db.query<WebhookDeliveryRow>(
    `SELECT * FROM webhook_deliveries WHERE id = $1`,
    [deliveryId]
  );

  const row = res.rows[0];
  if (!row) {
    throw notFoundError(`Webhook delivery "${deliveryId}" not found.`);
  }

  if (row.status === "delivered") {
    return mapWebhookDeliveryRow(row);
  }

  const fetchFn: WebhookFetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
  const maxAttempts = options.maxAttempts ?? 3;
  const baseDelayMs = options.baseDelayMs ?? (process.env.NODE_ENV === "test" ? 5 : 150);

  const rawBody = JSON.stringify(row.payload);
  let attempts = Number(row.attempts);
  let lastHttpStatus: number | null = row.last_http_status;
  let lastError: string | null = row.last_error;
  let delivered = false;

  for (let i = 0; i < maxAttempts; i++) {
    attempts += 1;
    const timestampUnix = Math.floor(Date.now() / 1000);
    const freshSignature = signWebhookPayload(timestampUnix, rawBody);

    try {
      const response = await fetchFn(row.target_url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "eSahayak-StampOrderAPI/1.0",
          "X-eSahayak-Event": row.event_type,
          "X-eSahayak-Delivery-Id": row.id,
          "X-eSahayak-Signature": freshSignature,
        },
        body: rawBody,
        signal: AbortSignal.timeout(5000),
      });

      lastHttpStatus = response.status;
      if (response.ok) {
        delivered = true;
        lastError = null;
        await db.query(
          `UPDATE webhook_deliveries
           SET status = 'delivered',
               signature = $1,
               attempts = $2,
               last_http_status = $3,
               last_error = NULL,
               delivered_at = NOW(),
               updated_at = NOW()
           WHERE id = $4`,
          [freshSignature, attempts, lastHttpStatus, deliveryId]
        );
        break;
      }

      lastError = `Endpoint responded with HTTP ${response.status}`;
      if (!isRetryableStatus(response.status)) {
        break;
      }
    } catch (err) {
      lastHttpStatus = null;
      lastError = err instanceof Error ? err.message : "Network error while sending webhook";
    }

    if (i < maxAttempts - 1) {
      await sleep(baseDelayMs * Math.pow(2, i));
    }
  }

  if (!delivered) {
    await db.query(
      `UPDATE webhook_deliveries
       SET status = 'failed',
           attempts = $1,
           last_http_status = $2,
           last_error = $3,
           updated_at = NOW()
       WHERE id = $4`,
      [attempts, lastHttpStatus, lastError, deliveryId]
    );
  }

  const updated = await db.query<WebhookDeliveryRow>(
    `SELECT * FROM webhook_deliveries WHERE id = $1`,
    [deliveryId]
  );
  return mapWebhookDeliveryRow(updated.rows[0]);
}

export async function listWebhookDeliveries(filters?: {
  orderId?: string;
  status?: "pending" | "delivered" | "failed";
  limit?: number;
}): Promise<WebhookDelivery[]> {
  const db = await getDb();
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters?.orderId) {
    params.push(filters.orderId);
    conditions.push(`order_id = $${params.length}`);
  }
  if (filters?.status) {
    params.push(filters.status);
    conditions.push(`status = $${params.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const limit = Math.min(Math.max(filters?.limit ?? 50, 1), 200);
  params.push(limit);

  const res = await db.query<WebhookDeliveryRow>(
    `SELECT * FROM webhook_deliveries ${whereClause} ORDER BY created_at DESC LIMIT $${params.length}`,
    params
  );

  return res.rows.map(mapWebhookDeliveryRow);
}
