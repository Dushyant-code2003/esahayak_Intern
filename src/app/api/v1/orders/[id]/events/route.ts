import { NextResponse } from "next/server";
import { assertAuthorized, jsonError, validateUuidParam } from "@/lib/http";
import { getOrderEvents } from "@/services/orders";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    assertAuthorized(request);
    const { id } = await context.params;
    const orderId = validateUuidParam(id, "orderId");
    const events = await getOrderEvents(orderId);
    return NextResponse.json({ events });
  } catch (err) {
    return jsonError(err);
  }
}
