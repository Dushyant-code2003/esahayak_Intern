import { NextResponse } from "next/server";
import {
  normalizeIndianState,
  ORDER_STATUSES,
  type OrderStatus,
} from "@/domain/stamp-order";
import { validationError } from "@/lib/errors";
import { assertAuthorized, jsonError, readJsonBody } from "@/lib/http";
import { parseCreateOrderInput } from "@/lib/validation";
import { withIdempotency } from "@/services/idempotency";
import { createOrder, listOrders } from "@/services/orders";

export async function GET(request: Request) {
  try {
    assertAuthorized(request);
    const { searchParams } = new URL(request.url);

    const statusParam = searchParams.get("status");
    let status: OrderStatus | undefined;
    if (statusParam) {
      if (!ORDER_STATUSES.includes(statusParam as OrderStatus)) {
        throw validationError(`Invalid status filter: "${statusParam}".`);
      }
      status = statusParam as OrderStatus;
    }

    const stateParam = searchParams.get("state");
    let state: string | undefined;
    if (stateParam) {
      const normalized = normalizeIndianState(stateParam.replace(/^IN-/i, ""));
      if (!normalized) {
        throw validationError(`Invalid state filter: "${stateParam}".`);
      }
      state = normalized;
    }

    const limit = searchParams.get("limit") ? Number(searchParams.get("limit")) : 50;
    const offset = searchParams.get("offset") ? Number(searchParams.get("offset")) : 0;

    const result = await listOrders({
      status,
      state,
      limit: Number.isFinite(limit) ? limit : 50,
      offset: Number.isFinite(offset) ? offset : 0,
    });

    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    assertAuthorized(request);
    const rawBody = await readJsonBody(request);
    const parsedInput = parseCreateOrderInput(rawBody);
    const idempotencyKey = request.headers.get("idempotency-key");
    const urlPath = new URL(request.url).pathname;

    const result = await withIdempotency({
      idempotencyKey,
      method: "POST",
      path: urlPath,
      requestBody: parsedInput,
      handler: async () => {
        const created = await createOrder(parsedInput);
        return {
          status: 201,
          body: created,
        };
      },
    });

    const headers: Record<string, string> = {};
    if (result.replayed) {
      headers["Idempotent-Replayed"] = "true";
    }

    return NextResponse.json(result.body, {
      status: result.status,
      headers,
    });
  } catch (err) {
    return jsonError(err);
  }
}
