import { NextResponse } from "next/server";
import { validationError } from "@/lib/errors";
import { assertAuthorized, jsonError, validateUuidParam } from "@/lib/http";
import { listWebhookDeliveries } from "@/services/webhook";

export async function GET(request: Request) {
  try {
    assertAuthorized(request);
    const { searchParams } = new URL(request.url);
    const orderIdParam = searchParams.get("orderId");
    const statusParam = searchParams.get("status");

    const orderId = orderIdParam ? validateUuidParam(orderIdParam, "orderId") : undefined;
    let status: "pending" | "delivered" | "failed" | undefined;
    if (statusParam) {
      if (!["pending", "delivered", "failed"].includes(statusParam)) {
        throw validationError(`Invalid webhook status filter: "${statusParam}".`);
      }
      status = statusParam as "pending" | "delivered" | "failed";
    }

    const deliveries = await listWebhookDeliveries({ orderId, status });
    return NextResponse.json({ deliveries });
  } catch (err) {
    return jsonError(err);
  }
}
