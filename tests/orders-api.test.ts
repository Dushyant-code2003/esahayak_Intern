import http from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetDbForTesting } from "@/db/client";
import { GET as getHealth } from "@/app/api/v1/health/route";
import { GET as listOrdersRoute, POST as createOrderRoute } from "@/app/api/v1/orders/route";
import { GET as getOrderRoute } from "@/app/api/v1/orders/[id]/route";
import { POST as transitionRoute } from "@/app/api/v1/orders/[id]/transition/route";
import { POST as stampRoute } from "@/app/api/v1/orders/[id]/stamp/route";
import { POST as shipRoute } from "@/app/api/v1/orders/[id]/ship/route";
import { POST as deliverRoute } from "@/app/api/v1/orders/[id]/deliver/route";
import { GET as getEventsRoute } from "@/app/api/v1/orders/[id]/events/route";
import { POST as retryWebhookRoute } from "@/app/api/v1/webhooks/deliveries/[id]/retry/route";
import {
  DELETE as clearSinkRoute,
  GET as getSinkRoute,
  POST as postSinkRoute,
} from "@/app/api/v1/sandbox/webhook-sink/route";
import { signWebhookPayload, verifyWebhookSignature } from "@/services/webhook";

interface CapturedWebhook {
  headers: http.IncomingHttpHeaders;
  rawBody: string;
  json: Record<string, unknown>;
}

describe("Stamp Paper Order API (Postgres integration)", () => {
  let server: http.Server;
  let webhookEndpointUrl: string;
  let webhookResponseQueue: number[] = [];
  let capturedWebhooks: CapturedWebhook[] = [];

  beforeAll(async () => {
    process.env.ALLOW_PRIVATE_WEBHOOK_URLS = "true";
    process.env.WEBHOOK_SIGNING_SECRET = "test_secret_123";

    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        const nextStatus = webhookResponseQueue.shift() ?? 200;
        if (nextStatus >= 200 && nextStatus < 300) {
          capturedWebhooks.push({
            headers: req.headers,
            rawBody,
            json: JSON.parse(rawBody) as Record<string, unknown>,
          });
        }
        res.statusCode = nextStatus;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ status: nextStatus }));
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to bind test HTTP webhook server");
    }
    webhookEndpointUrl = `http://127.0.0.1:${addr.port}/webhook`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  beforeEach(async () => {
    capturedWebhooks = [];
    webhookResponseQueue = [];
    await resetDbForTesting();
  });

  function jsonRequest(url: string, method: string, body?: unknown, headers?: Record<string, string>) {
    return new Request(url, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(headers ?? {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  it("reports healthy database connectivity", async () => {
    const res = await getHealth();
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.status).toBe("ok");
    expect(data.database.connected).toBe(true);
  });

  it("creates orders idempotently and rejects key reuse with mismatched payloads", async () => {
    const req1 = jsonRequest(
      "http://localhost:3000/api/v1/orders",
      "POST",
      {
        state: "Maharashtra",
        documentType: "rent_agreement",
        amount: 500,
        webhookUrl: webhookEndpointUrl,
      },
      { "Idempotency-Key": "create-key-001" }
    );

    const res1 = await createOrderRoute(req1);
    expect(res1.status).toBe(201);
    expect(res1.headers.get("Idempotent-Replayed")).toBeNull();
    const body1 = await res1.json();
    expect(body1.order.status).toBe("created");
    expect(body1.order.state).toBe("Maharashtra");
    expect(body1.order.amount).toBe(500);

    // Repeat with same Idempotency-Key and reordered JSON keys
    const req2 = jsonRequest(
      "http://localhost:3000/api/v1/orders",
      "POST",
      {
        webhookUrl: webhookEndpointUrl,
        amount: 500,
        documentType: "Rent Agreement",
        state: "MH",
      },
      { "Idempotency-Key": "create-key-001" }
    );

    const res2 = await createOrderRoute(req2);
    expect(res2.status).toBe(201);
    expect(res2.headers.get("Idempotent-Replayed")).toBe("true");
    const body2 = await res2.json();
    expect(body2.order.id).toBe(body1.order.id);

    // Reuse same key with different payload -> 422
    const req3 = jsonRequest(
      "http://localhost:3000/api/v1/orders",
      "POST",
      {
        state: "Maharashtra",
        documentType: "rent_agreement",
        amount: 1000,
      },
      { "Idempotency-Key": "create-key-001" }
    );

    const res3 = await createOrderRoute(req3);
    expect(res3.status).toBe(422);
    const errBody = await res3.json();
    expect(errBody.error.code).toBe("IDEMPOTENCY_KEY_REUSED");

    // Verify only 1 order exists in DB
    const listRes = await listOrdersRoute(new Request("http://localhost:3000/api/v1/orders"));
    const listData = await listRes.json();
    expect(listData.total).toBe(1);
    expect(capturedWebhooks).toHaveLength(0);
  });

  it("handles concurrent duplicate POST requests safely without duplicate rows", async () => {
    const makeConcurrentReq = () =>
      jsonRequest(
        "http://localhost:3000/api/v1/orders",
        "POST",
        {
          state: "Delhi",
          documentType: "affidavit",
          amount: 100,
        },
        { "Idempotency-Key": "race-key-99" }
      );

    const [r1, r2] = await Promise.all([
      createOrderRoute(makeConcurrentReq()),
      createOrderRoute(makeConcurrentReq()),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses.every((s) => s === 201 || s === 409)).toBe(true);
    expect(statuses).toContain(201);

    const listRes = await listOrdersRoute(new Request("http://localhost:3000/api/v1/orders"));
    const listData = await listRes.json();
    expect(listData.total).toBe(1);
  });

  it("moves order through created -> stamped -> shipped -> delivered and sends signed webhooks", async () => {
    const createRes = await createOrderRoute(
      jsonRequest("http://localhost:3000/api/v1/orders", "POST", {
        state: "Karnataka",
        documentType: "power_of_attorney",
        amount: 200,
        webhookUrl: webhookEndpointUrl,
      })
    );
    const { order } = await createRes.json();

    // 1. created -> stamped (with Idempotency-Key)
    const stampRes = await stampRoute(
      jsonRequest(
        `http://localhost:3000/api/v1/orders/${order.id}/stamp`,
        "POST",
        { actor: "ops_1", note: "e-Stamp issued" },
        { "Idempotency-Key": "tx-stamp-1" }
      ),
      { params: Promise.resolve({ id: order.id }) }
    );
    expect(stampRes.status).toBe(200);
    const stampData = await stampRes.json();
    expect(stampData.order.status).toBe("stamped");
    expect(stampData.order.version).toBe(2);
    expect(stampData.webhookDelivery.status).toBe("delivered");

    // Replay stamp transition -> must replay cached response and NOT send a 2nd webhook
    const stampReplayRes = await stampRoute(
      jsonRequest(
        `http://localhost:3000/api/v1/orders/${order.id}/stamp`,
        "POST",
        { actor: "ops_1", note: "e-Stamp issued" },
        { "Idempotency-Key": "tx-stamp-1" }
      ),
      { params: Promise.resolve({ id: order.id }) }
    );
    expect(stampReplayRes.status).toBe(200);
    expect(stampReplayRes.headers.get("Idempotent-Replayed")).toBe("true");
    expect(capturedWebhooks).toHaveLength(1);

    // 2. stamped -> shipped
    const shipRes = await shipRoute(
      jsonRequest(`http://localhost:3000/api/v1/orders/${order.id}/ship`, "POST", {
        note: "Dispatched via BlueDart",
      }),
      { params: Promise.resolve({ id: order.id }) }
    );
    expect(shipRes.status).toBe(200);
    expect((await shipRes.json()).order.status).toBe("shipped");

    // 3. shipped -> delivered
    const deliverRes = await deliverRoute(
      jsonRequest(`http://localhost:3000/api/v1/orders/${order.id}/deliver`, "POST", {
        note: "Signed by recipient",
      }),
      { params: Promise.resolve({ id: order.id }) }
    );
    expect(deliverRes.status).toBe(200);
    expect((await deliverRes.json()).order.status).toBe("delivered");

    // Verify all 3 webhooks arrived with valid HMAC signatures
    expect(capturedWebhooks).toHaveLength(3);
    const statusesSent = capturedWebhooks.map(
      (w) => (w.json.data as { status: string }).status
    );
    expect(statusesSent).toEqual(["stamped", "shipped", "delivered"]);

    for (const wh of capturedWebhooks) {
      const sig = wh.headers["x-esahayak-signature"] as string;
      expect(verifyWebhookSignature(sig, wh.rawBody, "test_secret_123")).toBe(true);
      expect(wh.json.event).toBe("order.status_changed");
    }

    // Verify order details & audit events
    const detailsRes = await getOrderRoute(
      new Request(`http://localhost:3000/api/v1/orders/${order.id}`),
      { params: Promise.resolve({ id: order.id }) }
    );
    const details = await detailsRes.json();
    expect(details.order.status).toBe("delivered");
    expect(details.events).toHaveLength(4);
    expect(details.webhookDeliveries).toHaveLength(3);

    const eventsRes = await getEventsRoute(
      new Request(`http://localhost:3000/api/v1/orders/${order.id}/events`),
      { params: Promise.resolve({ id: order.id }) }
    );
    const eventsBody = await eventsRes.json();
    expect(eventsBody.events.map((e: { toStatus: string }) => e.toStatus)).toEqual([
      "created",
      "stamped",
      "shipped",
      "delivered",
    ]);
  });

  it("rejects invalid transitions and version conflicts with 409", async () => {
    const createRes = await createOrderRoute(
      jsonRequest("http://localhost:3000/api/v1/orders", "POST", {
        state: "Delhi",
        documentType: "indemnity_bond",
        amount: 300,
      })
    );
    const { order } = await createRes.json();

    // Skipping stamped -> delivered directly must fail with 409
    const skipRes = await transitionRoute(
      jsonRequest(`http://localhost:3000/api/v1/orders/${order.id}/transition`, "POST", {
        status: "delivered",
      }),
      { params: Promise.resolve({ id: order.id }) }
    );
    expect(skipRes.status).toBe(409);
    expect((await skipRes.json()).error.code).toBe("INVALID_STATUS_TRANSITION");

    // Version conflict check
    const staleRes = await transitionRoute(
      jsonRequest(`http://localhost:3000/api/v1/orders/${order.id}/transition`, "POST", {
        status: "stamped",
        expectedVersion: 99,
      }),
      { params: Promise.resolve({ id: order.id }) }
    );
    expect(staleRes.status).toBe(409);
    expect((await staleRes.json()).error.code).toBe("VERSION_CONFLICT");

    // Advance properly to stamped, then try going backwards/repeating without Idempotency-Key
    await stampRoute(
      jsonRequest(`http://localhost:3000/api/v1/orders/${order.id}/stamp`, "POST", {}),
      { params: Promise.resolve({ id: order.id }) }
    );
    const repeatNoKey = await stampRoute(
      jsonRequest(`http://localhost:3000/api/v1/orders/${order.id}/stamp`, "POST", {}),
      { params: Promise.resolve({ id: order.id }) }
    );
    expect(repeatNoKey.status).toBe(409);
  });

  it("retries transient webhook failures and allows manual replay after total failure", async () => {
    const createRes = await createOrderRoute(
      jsonRequest("http://localhost:3000/api/v1/orders", "POST", {
        state: "Tamil Nadu",
        documentType: "sale_deed",
        amount: 1000,
        webhookUrl: webhookEndpointUrl,
      })
    );
    const { order } = await createRes.json();

    // Fail first 2 attempts with 500, succeed on 3rd attempt
    webhookResponseQueue = [500, 502, 200];

    const stampRes = await stampRoute(
      jsonRequest(`http://localhost:3000/api/v1/orders/${order.id}/stamp`, "POST", {}),
      { params: Promise.resolve({ id: order.id }) }
    );
    expect(stampRes.status).toBe(200);
    const stampBody = await stampRes.json();
    expect(stampBody.webhookDelivery.status).toBe("delivered");
    expect(stampBody.webhookDelivery.attempts).toBe(3);

    // Now fail all 3 attempts on ship transition; order still transitions, delivery saved as failed
    webhookResponseQueue = [500, 500, 500];
    const shipRes = await shipRoute(
      jsonRequest(`http://localhost:3000/api/v1/orders/${order.id}/ship`, "POST", {}),
      { params: Promise.resolve({ id: order.id }) }
    );
    expect(shipRes.status).toBe(200);
    const shipBody = await shipRes.json();
    expect(shipBody.order.status).toBe("shipped");
    expect(shipBody.webhookDelivery.status).toBe("failed");
    expect(shipBody.webhookDelivery.attempts).toBe(3);

    // Endpoint recovers -> manual retry succeeds
    webhookResponseQueue = [200];
    const retryRes = await retryWebhookRoute(
      new Request(
        `http://localhost:3000/api/v1/webhooks/deliveries/${shipBody.webhookDelivery.id}/retry`,
        { method: "POST" }
      ),
      { params: Promise.resolve({ id: shipBody.webhookDelivery.id }) }
    );
    expect(retryRes.status).toBe(200);
    const retryBody = await retryRes.json();
    expect(retryBody.delivery.status).toBe("delivered");
    expect(retryBody.delivery.attempts).toBe(4);
  });

  it("verifies signatures inside the built-in sandbox webhook sink", async () => {
    const payload = { id: "evt_1", event: "order.status_changed" };
    const raw = JSON.stringify(payload);
    const sig = signWebhookPayload(Math.floor(Date.now() / 1000), raw, "test_secret_123");

    const postRes = await postSinkRoute(
      new Request("http://localhost:3000/api/v1/sandbox/webhook-sink", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-eSahayak-Signature": sig,
          "X-eSahayak-Event": "order.status_changed",
          "X-eSahayak-Delivery-Id": "del_1",
        },
        body: raw,
      })
    );
    expect(postRes.status).toBe(200);
    const postData = await postRes.json();
    expect(postData.signatureValid).toBe(true);

    const getRes = await getSinkRoute();
    const getData = await getSinkRoute().then((r) => r.json());
    expect(getRes.status).toBe(200);
    expect(getData.logs).toHaveLength(1);
    expect(getData.logs[0].signatureValid).toBe(true);

    await clearSinkRoute();
    const afterClear = await getSinkRoute().then((r) => r.json());
    expect(afterClear.logs).toHaveLength(0);
  });
});
