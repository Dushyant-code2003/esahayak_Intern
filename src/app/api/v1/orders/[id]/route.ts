import { NextResponse } from "next/server";
import { assertAuthorized, jsonError, validateUuidParam } from "@/lib/http";
import { getOrderById } from "@/services/orders";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    assertAuthorized(request);
    const { id } = await context.params;
    const orderId = validateUuidParam(id, "orderId");
    const details = await getOrderById(orderId);
    return NextResponse.json(details);
  } catch (err) {
    return jsonError(err);
  }
}
