import crypto from "node:crypto";
import { getDb } from "@/db/client";
import {
  ALLOWED_TRANSITIONS,
  canTransition,
  type OrderEvent,
  type OrderStatus,
  type StampOrder,
  type WebhookDelivery,
} from "@/domain/stamp-order";
import { conflictError, notFoundError } from "@/lib/errors";
import type { ParsedCreateOrderInput, ParsedTransitionInput } from "@/lib/validation";
import {
  buildStatusChangedPayload,
  dispatchWebhookDelivery,
  listWebhookDeliveries,
  signWebhookPayload,
  type DispatchOptions,
} from "./webhook";

interface OrderRow {
  id: string;
  order_number: string;
  state: string;
  document_type: string;
  amount_paise: string | number;
  currency: string;
  status: OrderStatus;
  version: number;
  webhook_url: string | null;
  metadata: Record<string, unknown>;
  stamped_at: string | Date | null;
  shipped_at: string | Date | null;
  delivered_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

interface OrderEventRow {
  id: string;
  order_id: string;
  from_status: OrderStatus | null;
  to_status: OrderStatus;
  actor: string;
  note: string | null;
  metadata: Record<string, unknown>;
  created_at: string | Date;
}

function toIso(val: string | Date | null): string | null {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function mapOrderRow(row: OrderRow): StampOrder {
  const amountPaise = Number(row.amount_paise);
  return {
    id: row.id,
    orderNumber: row.order_number,
    state: row.state,
    documentType: row.document_type,
    amount: Number((amountPaise / 100).toFixed(2)),
    amountPaise,
    currency: row.currency,
    status: row.status,
    version: Number(row.version),
    webhookUrl: row.webhook_url,
    metadata: row.metadata ?? {},
    stampedAt: toIso(row.stamped_at),
    shippedAt: toIso(row.shipped_at),
    deliveredAt: toIso(row.delivered_at),
    createdAt: toIso(row.created_at)!,
    updatedAt: toIso(row.updated_at)!,
  };
}

function mapEventRow(row: OrderEventRow): OrderEvent {
  return {
    id: row.id,
    orderId: row.order_id,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    actor: row.actor,
    note: row.note,
    metadata: row.metadata ?? {},
    createdAt: toIso(row.created_at)!,
  };
}

export async function createOrder(
  input: ParsedCreateOrderInput
): Promise<{ order: StampOrder; event: OrderEvent }> {
  const db = await getDb();
  const effectiveWebhookUrl =
    input.webhookUrl ?? (process.env.DEFAULT_WEBHOOK_URL?.trim() || null);

  return db.withTransaction(async (tx) => {
    const seqRes = await tx.query<{ seq: string | number }>(
      `SELECT nextval('order_number_seq') AS seq`
    );
    const seqNum = Number(seqRes.rows[0].seq);
    const orderNumber = `ESK-${String(seqNum).padStart(6, "0")}`;
    const orderId = crypto.randomUUID();

    const orderRes = await tx.query<OrderRow>(
      `INSERT INTO orders (
         id, order_number, state, document_type, amount_paise, currency,
         status, version, webhook_url, metadata
       )
       VALUES ($1, $2, $3, $4, $5, 'INR', 'created', 1, $6, $7::jsonb)
       RETURNING *`,
      [
        orderId,
        orderNumber,
        input.state,
        input.documentType,
        input.amountPaise,
        effectiveWebhookUrl,
        JSON.stringify(input.metadata),
      ]
    );

    const eventId = crypto.randomUUID();
    const eventRes = await tx.query<OrderEventRow>(
      `INSERT INTO order_events (id, order_id, from_status, to_status, actor, note, metadata)
       VALUES ($1, $2, NULL, 'created', 'api', 'Order created', $3::jsonb)
       RETURNING *`,
      [eventId, orderId, JSON.stringify({ state: input.state, documentType: input.documentType })]
    );

    return {
      order: mapOrderRow(orderRes.rows[0]),
      event: mapEventRow(eventRes.rows[0]),
    };
  });
}

export async function listOrders(filters?: {
  status?: OrderStatus;
  state?: string;
  limit?: number;
  offset?: number;
}): Promise<{ orders: StampOrder[]; total: number }> {
  const db = await getDb();
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters?.status) {
    params.push(filters.status);
    conditions.push(`status = $${params.length}`);
  }
  if (filters?.state) {
    params.push(filters.state);
    conditions.push(`state = $${params.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const countRes = await db.query<{ count: string | number }>(
    `SELECT COUNT(*) AS count FROM orders ${whereClause}`,
    params
  );

  const limit = Math.min(Math.max(filters?.limit ?? 50, 1), 100);
  const offset = Math.max(filters?.offset ?? 0, 0);
  const listParams = [...params, limit, offset];

  const rowsRes = await db.query<OrderRow>(
    `SELECT * FROM orders ${whereClause}
     ORDER BY created_at DESC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams
  );

  return {
    orders: rowsRes.rows.map(mapOrderRow),
    total: Number(countRes.rows[0].count),
  };
}

export async function getOrderById(orderId: string): Promise<{
  order: StampOrder;
  events: OrderEvent[];
  webhookDeliveries: WebhookDelivery[];
}> {
  const db = await getDb();
  const orderRes = await db.query<OrderRow>(`SELECT * FROM orders WHERE id = $1`, [orderId]);
  const row = orderRes.rows[0];
  if (!row) {
    throw notFoundError(`Order "${orderId}" not found.`);
  }

  const eventsRes = await db.query<OrderEventRow>(
    `SELECT * FROM order_events WHERE order_id = $1 ORDER BY created_at ASC`,
    [orderId]
  );

  const webhookDeliveries = await listWebhookDeliveries({ orderId, limit: 50 });

  return {
    order: mapOrderRow(row),
    events: eventsRes.rows.map(mapEventRow),
    webhookDeliveries,
  };
}

export async function getOrderEvents(orderId: string): Promise<OrderEvent[]> {
  const db = await getDb();
  const exists = await db.query<{ id: string }>(`SELECT id FROM orders WHERE id = $1`, [orderId]);
  if (exists.rows.length === 0) {
    throw notFoundError(`Order "${orderId}" not found.`);
  }

  const res = await db.query<OrderEventRow>(
    `SELECT * FROM order_events WHERE order_id = $1 ORDER BY created_at ASC`,
    [orderId]
  );
  return res.rows.map(mapEventRow);
}

const STATUS_TIMESTAMP_COL: Partial<Record<OrderStatus, string>> = {
  stamped: "stamped_at",
  shipped: "shipped_at",
  delivered: "delivered_at",
};

/**
 * Atomically transitions an order along the strict lifecycle:
 * created -> stamped -> shipped -> delivered.
 * Uses SELECT ... FOR UPDATE + Transactional Outbox for webhook_deliveries,
 * then dispatches the signed webhook after committing.
 */
export async function transitionOrder(
  orderId: string,
  input: ParsedTransitionInput,
  dispatchOptions?: DispatchOptions
): Promise<{
  order: StampOrder;
  event: OrderEvent;
  webhookDelivery: WebhookDelivery | null;
}> {
  const db = await getDb();

  const txResult = await db.withTransaction(async (tx) => {
    const lockedRes = await tx.query<OrderRow>(
      `SELECT * FROM orders WHERE id = $1 FOR UPDATE`,
      [orderId]
    );

    const currentRow = lockedRes.rows[0];
    if (!currentRow) {
      throw notFoundError(`Order "${orderId}" not found.`);
    }

    if (input.expectedVersion !== null && Number(currentRow.version) !== input.expectedVersion) {
      throw conflictError(
        "VERSION_CONFLICT",
        `Order version mismatch: expected ${input.expectedVersion}, actual ${currentRow.version}.`,
        { expectedVersion: input.expectedVersion, currentVersion: Number(currentRow.version) }
      );
    }

    const fromStatus = currentRow.status;
    const toStatus = input.toStatus;

    if (!canTransition(fromStatus, toStatus)) {
      throw conflictError(
        "INVALID_STATUS_TRANSITION",
        `Cannot transition order from "${fromStatus}" to "${toStatus}".`,
        {
          currentStatus: fromStatus,
          requestedStatus: toStatus,
          allowedNextStatuses: ALLOWED_TRANSITIONS[fromStatus],
        }
      );
    }

    const tsCol = STATUS_TIMESTAMP_COL[toStatus];
    const tsSetClause = tsCol ? `, ${tsCol} = NOW()` : "";

    const updatedRes = await tx.query<OrderRow>(
      `UPDATE orders
       SET status = $1,
           version = version + 1,
           updated_at = NOW()
           ${tsSetClause}
       WHERE id = $2
       RETURNING *`,
      [toStatus, orderId]
    );

    const updatedOrder = mapOrderRow(updatedRes.rows[0]);
    const eventId = crypto.randomUUID();
    const eventRes = await tx.query<OrderEventRow>(
      `INSERT INTO order_events (id, order_id, from_status, to_status, actor, note, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       RETURNING *`,
      [
        eventId,
        orderId,
        fromStatus,
        toStatus,
        input.actor,
        input.note,
        JSON.stringify(input.metadata),
      ]
    );

    const event = mapEventRow(eventRes.rows[0]);

    let queuedDeliveryId: string | null = null;
    if (updatedOrder.webhookUrl) {
      const payload = buildStatusChangedPayload(updatedOrder, event);
      const rawBody = JSON.stringify(payload);
      const signature = signWebhookPayload(Math.floor(Date.now() / 1000), rawBody);
      queuedDeliveryId = crypto.randomUUID();

      await tx.query(
        `INSERT INTO webhook_deliveries (
           id, order_id, event_id, event_type, target_url, payload, signature, status
         )
         VALUES ($1, $2, $3, 'order.status_changed', $4, $5::jsonb, $6, 'pending')
         ON CONFLICT (event_id, target_url) DO NOTHING`,
        [
          queuedDeliveryId,
          updatedOrder.id,
          event.id,
          updatedOrder.webhookUrl,
          rawBody,
          signature,
        ]
      );
    }

    return {
      order: updatedOrder,
      event,
      queuedDeliveryId,
    };
  });

  let webhookDelivery: WebhookDelivery | null = null;
  if (txResult.queuedDeliveryId) {
    webhookDelivery = await dispatchWebhookDelivery(
      txResult.queuedDeliveryId,
      dispatchOptions
    );
  }

  return {
    order: txResult.order,
    event: txResult.event,
    webhookDelivery,
  };
}
