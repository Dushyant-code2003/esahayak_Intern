import { DOCUMENT_TYPES, ORDER_STATUSES, SUPPORTED_STATES } from "@/domain/stamp-order";

export function buildOpenApiSpec(baseUrl = "http://localhost:3000") {
  return {
    openapi: "3.1.0",
    info: {
      title: "eSahayak Stamp Paper Order API",
      version: "1.0.0",
      description:
        "Idempotent B2B order API for Indian e-stamp paper procurement with strict state machine transitions, PostgreSQL transactional outbox, and HMAC-SHA256 signed webhooks.",
    },
    servers: [{ url: baseUrl }],
    paths: {
      "/api/v1/health": {
        get: {
          summary: "Health check",
          description: "Checks database connectivity and active Postgres driver.",
          responses: {
            "200": { description: "Healthy" },
          },
        },
      },
      "/api/v1/orders": {
        post: {
          summary: "Create a stamp paper order",
          description:
            "Creates an order in `created` state. Supports `Idempotency-Key` header to safely retry network failures without creating duplicate orders.",
          parameters: [
            {
              name: "Idempotency-Key",
              in: "header",
              required: false,
              schema: { type: "string", maxLength: 255 },
              description: "Unique client key to guarantee at-most-once creation.",
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["state", "documentType", "amount"],
                  properties: {
                    state: {
                      type: "string",
                      example: "Maharashtra",
                      description: `Indian state or UT name/code (${SUPPORTED_STATES.slice(0, 5).join(", ")}, ...)`,
                    },
                    documentType: {
                      type: "string",
                      example: "rent_agreement",
                      description: `Canonical types: ${DOCUMENT_TYPES.map((d) => d.id).join(", ")}`,
                    },
                    amount: {
                      type: "number",
                      example: 500,
                      description: "Stamp duty amount in INR (> 0).",
                    },
                    webhookUrl: {
                      type: "string",
                      format: "uri",
                      example: "http://localhost:3000/api/v1/sandbox/webhook-sink",
                    },
                    metadata: {
                      type: "object",
                      additionalProperties: true,
                    },
                  },
                },
              },
            },
          },
          responses: {
            "201": { description: "Order created (or replayed with Idempotent-Replayed: true)" },
            "400": { description: "Validation error" },
            "409": { description: "Concurrent in-progress idempotent request" },
            "422": { description: "Idempotency-Key reused with different payload" },
          },
        },
        get: {
          summary: "List stamp paper orders",
          parameters: [
            { name: "status", in: "query", schema: { type: "string", enum: ORDER_STATUSES } },
            { name: "state", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 50 } },
            { name: "offset", in: "query", schema: { type: "integer", default: 0 } },
          ],
          responses: { "200": { description: "Paginated orders list" } },
        },
      },
      "/api/v1/orders/{id}": {
        get: {
          summary: "Get order details, audit events, and webhook deliveries",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
          responses: {
            "200": { description: "Order details" },
            "404": { description: "Order not found" },
          },
        },
      },
      "/api/v1/orders/{id}/transition": {
        post: {
          summary: "Transition order status (created -> stamped -> shipped -> delivered)",
          description:
            "Atomically advances an order to its next valid lifecycle status, writes an audit event, and queues + delivers an HMAC-SHA256 signed webhook. Supports Idempotency-Key and optional expectedVersion.",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
            { name: "Idempotency-Key", in: "header", required: false, schema: { type: "string" } },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["status"],
                  properties: {
                    status: { type: "string", enum: ["stamped", "shipped", "delivered"] },
                    actor: { type: "string", example: "ops_operator_1" },
                    note: { type: "string", example: "SHCIL e-stamp certificate generated" },
                    expectedVersion: { type: "integer", example: 1 },
                  },
                },
              },
            },
          },
          responses: {
            "200": { description: "Transition succeeded (or replayed)" },
            "404": { description: "Order not found" },
            "409": { description: "Invalid status transition or version conflict" },
            "422": { description: "Idempotency-Key reused with different payload" },
          },
        },
      },
      "/api/v1/orders/{id}/stamp": {
        post: { summary: "Shortcut to transition order to stamped", responses: { "200": { description: "Stamped" } } },
      },
      "/api/v1/orders/{id}/ship": {
        post: { summary: "Shortcut to transition order to shipped", responses: { "200": { description: "Shipped" } } },
      },
      "/api/v1/orders/{id}/deliver": {
        post: { summary: "Shortcut to transition order to delivered", responses: { "200": { description: "Delivered" } } },
      },
      "/api/v1/orders/{id}/events": {
        get: { summary: "Get immutable order status history", responses: { "200": { description: "Event list" } } },
      },
      "/api/v1/webhooks/deliveries": {
        get: { summary: "List webhook delivery attempts", responses: { "200": { description: "Deliveries list" } } },
      },
      "/api/v1/webhooks/deliveries/{id}/retry": {
        post: { summary: "Manually retry a webhook delivery", responses: { "200": { description: "Delivery result" } } },
      },
      "/api/v1/sandbox/webhook-sink": {
        get: { summary: "Inspect webhooks received by the built-in sandbox sink", responses: { "200": { description: "Logs" } } },
        post: { summary: "Built-in HMAC-verifying webhook receiver for local testing", responses: { "200": { description: "Accepted" } } },
        delete: { summary: "Clear sandbox webhook logs", responses: { "200": { description: "Cleared" } } },
      },
    },
  };
}
