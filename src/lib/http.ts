import crypto from "node:crypto";
import { NextResponse } from "next/server";
import type { OrderStatus } from "@/domain/stamp-order";
import { formatErrorResponse, unauthorizedError, validationError } from "./errors";
import { parseTransitionInput, uuidSchema } from "./validation";
import { withIdempotency } from "@/services/idempotency";
import { transitionOrder } from "@/services/orders";
import type { DispatchOptions } from "@/services/webhook";

export function assertAuthorized(request: Request): void {
  const configuredKey = process.env.API_KEY?.trim();
  if (!configuredKey) return;

  const authHeader = request.headers.get("authorization");
  const bearer = authHeader?.startsWith("Bearer ")
    ? authHeader.slice("Bearer ".length).trim()
    : null;
  const headerKey = request.headers.get("x-api-key")?.trim() ?? bearer;

  if (!headerKey) {
    throw unauthorizedError();
  }

  const expectedBuf = Buffer.from(configuredKey, "utf8");
  const actualBuf = Buffer.from(headerKey, "utf8");
  if (
    expectedBuf.length !== actualBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, actualBuf)
  ) {
    throw unauthorizedError();
  }
}

export async function readJsonBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text.trim()) {
    return {};
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw validationError("Request body must be valid JSON.");
  }
}

export function validateUuidParam(id: string, label = "id"): string {
  const res = uuidSchema.safeParse(id);
  if (!res.success) {
    throw validationError(`${label} must be a valid UUID.`);
  }
  return res.data;
}

export function jsonError(err: unknown): NextResponse {
  const { status, body } = formatErrorResponse(err);
  return NextResponse.json(body, { status });
}

export async function handleOrderTransitionRequest(
  request: Request,
  rawOrderId: string,
  forcedStatus?: OrderStatus,
  dispatchOptions?: DispatchOptions
): Promise<NextResponse> {
  try {
    assertAuthorized(request);
    const orderId = validateUuidParam(rawOrderId, "orderId");
    const rawBody = await readJsonBody(request);
    const parsedInput = parseTransitionInput(rawBody, forcedStatus);

    const idempotencyKey = request.headers.get("idempotency-key");
    const urlPath = new URL(request.url).pathname;

    const result = await withIdempotency({
      idempotencyKey,
      method: "POST",
      path: urlPath,
      requestBody: { orderId, ...parsedInput },
      handler: async () => {
        const res = await transitionOrder(orderId, parsedInput, dispatchOptions);
        return {
          status: 200,
          body: res,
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
