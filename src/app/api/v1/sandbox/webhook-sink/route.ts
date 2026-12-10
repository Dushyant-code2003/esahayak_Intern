import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { jsonError } from "@/lib/http";
import { verifyWebhookSignature } from "@/services/webhook";

interface SandboxWebhookRow {
  id: string;
  delivery_id: string | null;
  event_type: string | null;
  signature_header: string | null;
  signature_valid: boolean;
  payload: Record<string, unknown>;
  received_at: string | Date;
}

export async function GET() {
  try {
    const db = await getDb();
    const res = await db.query<SandboxWebhookRow>(
      `SELECT * FROM sandbox_webhook_logs ORDER BY received_at DESC LIMIT 50`
    );

    const logs = res.rows.map((r) => ({
      id: r.id,
      deliveryId: r.delivery_id,
      eventType: r.event_type,
      signatureHeader: r.signature_header,
      signatureValid: Boolean(r.signature_valid),
      payload: r.payload,
      receivedAt:
        r.received_at instanceof Date
          ? r.received_at.toISOString()
          : new Date(r.received_at).toISOString(),
    }));

    return NextResponse.json({ logs });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const rawBody = await request.text();
    const signatureHeader = request.headers.get("x-esahayak-signature");
    const deliveryId = request.headers.get("x-esahayak-delivery-id");
    const eventType = request.headers.get("x-esahayak-event");

    const signatureValid = verifyWebhookSignature(signatureHeader, rawBody);
    const parsedPayload = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};

    const db = await getDb();
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO sandbox_webhook_logs (
         id, delivery_id, event_type, signature_header, signature_valid, payload
       )
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [
        id,
        deliveryId,
        eventType,
        signatureHeader,
        signatureValid,
        JSON.stringify(parsedPayload),
      ]
    );

    return NextResponse.json({
      received: true,
      id,
      signatureValid,
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE() {
  try {
    const db = await getDb();
    await db.query(`DELETE FROM sandbox_webhook_logs`);
    return NextResponse.json({ cleared: true });
  } catch (err) {
    return jsonError(err);
  }
}
