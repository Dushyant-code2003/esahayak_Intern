import { NextResponse } from "next/server";
import { assertAuthorized, jsonError, validateUuidParam } from "@/lib/http";
import { dispatchWebhookDelivery } from "@/services/webhook";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    assertAuthorized(request);
    const { id } = await context.params;
    const deliveryId = validateUuidParam(id, "deliveryId");
    const delivery = await dispatchWebhookDelivery(deliveryId);
    return NextResponse.json({ delivery });
  } catch (err) {
    return jsonError(err);
  }
}
