# eSahayak Stamp Paper Order API

A production-minded **Stamp Paper Order API** built with **Next.js (App Router), TypeScript, and PostgreSQL**, designed for reliability, safe retries, and developer ergonomics.

It includes:
- **Strict Order Lifecycle**: `created -> stamped -> shipped -> delivered` enforced in Postgres transactions with `SELECT ... FOR UPDATE` row locking and optional optimistic concurrency (`expectedVersion`).
- **Safe Repeated Requests (Idempotency)**: `Idempotency-Key` support on order creation and status transitions using canonical SHA-256 request payload hashing, atomic Postgres key locking, replay headers (`Idempotent-Replayed: true`), and mismatch protection (`422 IDEMPOTENCY_KEY_REUSED`).
- **Reliable Signed Webhooks (Transactional Outbox)**: Every status change atomically writes an audit event (`order_events`) and a webhook job (`webhook_deliveries`) in the same DB transaction, then delivers an **HMAC-SHA256** signed `order.status_changed` payload with exponential-backoff retries and manual replay support.
- **Zero-Config Postgres + Standard Postgres Support**: Uses `pg` when `DATABASE_URL` is configured (Docker, Neon, Supabase, Vercel Postgres) and automatically falls back to embedded PostgreSQL (`@electric-sql/pglite`) when `DATABASE_URL` is omitted so reviewers can run the app and real Postgres tests immediately with zero local setup.
- **Interactive Developer Sandbox & API Docs**: Built-in UI at `/` with a live **Signed Webhook Inspector** (`/api/v1/sandbox/webhook-sink`), API docs at `/docs`, and OpenAPI 3.1 spec at `/api/openapi.json`.

---

## Quick Start

### Option A: Zero-Config Local Run (Embedded Postgres via PGlite)

```bash
npm install
npm run dev
```

Open:
- **Interactive Sandbox**: http://localhost:3000
- **API Docs**: http://localhost:3000/docs
- **OpenAPI Spec**: http://localhost:3000/api/openapi.json

### Option B: With PostgreSQL 16 (Docker Compose)

```bash
cp .env.example .env
# Uncomment DATABASE_URL=postgresql://esahayak:esahayak@localhost:5432/esahayak_orders in .env
docker compose up -d
npm install
npm run db:migrate
npm run dev
```

### Run Tests & Checks

```bash
npm run typecheck
npm test
npm run build
```

---

## Architecture & Reliability Guarantees

### 1. Strict Order State Machine
Orders begin in `created` and advance strictly along one path:

```text
created ──▶ stamped ──▶ shipped ──▶ delivered
```

- Attempting to skip a stage (e.g., `created -> delivered`), reverse a stage (`shipped -> stamped`), or mutate `delivered` returns **`409 Conflict`** (`INVALID_STATUS_TRANSITION`) with `allowedNextStatuses`.
- Every transition locks the order row inside a database transaction (`SELECT ... FOR UPDATE`), increments `version`, stamps the stage timestamp (`stamped_at`, `shipped_at`, `delivered_at`), and appends an immutable row to `order_events`.

### 2. Making Repeated Requests Safe (3 Layers)
1. **Atomic `Idempotency-Key` Locking (`idempotency_keys` table)**  
   - `INSERT INTO idempotency_keys (...) ON CONFLICT DO NOTHING` guarantees only one concurrent request acquires the execution lock (`in_progress`).
   - **Same key + same payload**: Returns the exact original HTTP status and JSON body with `Idempotent-Replayed: true`, without creating a duplicate order or firing a duplicate webhook.
   - **Same key + different payload**: Returns **`422 Unprocessable Entity`** (`IDEMPOTENCY_KEY_REUSED`) using deterministic sorted-key SHA-256 hashing (so `{ "amount": 500, "state": "MH" }` and `{ "state": "Maharashtra", "amount": 500 }` match safely after normalization).
   - **Concurrent in-flight duplicate**: Returns **`409 Conflict`** (`IDEMPOTENCY_IN_PROGRESS`).
   - **Transient failure cleanup**: If a handler fails before committing, the `in_progress` lock is released so clients can safely retry.
2. **Optimistic Concurrency Control (`expectedVersion`)**  
   - Callers can pass `expectedVersion` when transitioning an order; stale updates fail cleanly with **`409 VERSION_CONFLICT`**.
3. **Outbox Deduplication (`UNIQUE (event_id, target_url)`)**  
   - Each status-change event can enqueue at most one webhook delivery per target URL.

### 3. Signed Webhooks & Retries
When an order's status changes (`stamped`, `shipped`, `delivered`) and a `webhookUrl` is configured:
- Payload (`order.status_changed`) is persisted in `webhook_deliveries` in the **same transaction** as the order update.
- Dispatched with headers:
  - `X-eSahayak-Event: order.status_changed`
  - `X-eSahayak-Delivery-Id: <uuid>`
  - `X-eSahayak-Signature: t=<unix_timestamp>,v1=<hmac_sha256_hex>`
- Signed message format: `${timestamp}.${rawJsonBody}` using `WEBHOOK_SIGNING_SECRET`.
- Automatically retries `408`, `429`, `5xx`, and network errors (up to 3 attempts with exponential backoff).
- Even if the client's webhook receiver is completely down, the order transition succeeds and the failed delivery stays queryable and replayable via `POST /api/v1/webhooks/deliveries/:id/retry`.

---

## API Reference

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/v1/health` | Health check + active Postgres driver (`pg` or `pglite`) |
| `POST` | `/api/v1/orders` | Create stamp paper order (`state`, `documentType`, `amount`, optional `webhookUrl`, `Idempotency-Key`) |
| `GET` | `/api/v1/orders` | List orders (filters: `status`, `state`, `limit`, `offset`) |
| `GET` | `/api/v1/orders/:id` | Get order details, `events` audit trail, and `webhookDeliveries` |
| `POST` | `/api/v1/orders/:id/transition` | Advance order status (`stamped`, `shipped`, `delivered`; supports `Idempotency-Key` & `expectedVersion`) |
| `POST` | `/api/v1/orders/:id/stamp` | Shortcut for transitioning to `stamped` |
| `POST` | `/api/v1/orders/:id/ship` | Shortcut for transitioning to `shipped` |
| `POST` | `/api/v1/orders/:id/deliver` | Shortcut for transitioning to `delivered` |
| `GET` | `/api/v1/orders/:id/events` | List immutable audit events for an order |
| `GET` | `/api/v1/webhooks/deliveries` | List webhook delivery records |
| `POST` | `/api/v1/webhooks/deliveries/:id/retry` | Manually retry a failed/pending webhook delivery |
| `GET/POST/DELETE` | `/api/v1/sandbox/webhook-sink` | Built-in HMAC-verifying webhook receiver for local testing |
| `GET` | `/api/openapi.json` | OpenAPI 3.1 specification |

### Example `curl` Flow

```bash
# 1. Create order (with Idempotency-Key)
curl -s -X POST http://localhost:3000/api/v1/orders \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: req-order-001" \
  -d '{
    "state": "Maharashtra",
    "documentType": "rent_agreement",
    "amount": 500,
    "webhookUrl": "http://localhost:3000/api/v1/sandbox/webhook-sink"
  }'

# 2. Repeat exact same request -> returns 201 with Idempotent-Replayed: true
curl -i -X POST http://localhost:3000/api/v1/orders \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: req-order-001" \
  -d '{
    "state": "Maharashtra",
    "documentType": "rent_agreement",
    "amount": 500,
    "webhookUrl": "http://localhost:3000/api/v1/sandbox/webhook-sink"
  }'

# 3. Move through stamped -> shipped -> delivered
curl -s -X POST http://localhost:3000/api/v1/orders/<ORDER_ID>/stamp \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: req-stamp-001" \
  -d '{"note": "SHCIL e-stamp certificate issued"}'

curl -s -X POST http://localhost:3000/api/v1/orders/<ORDER_ID>/ship \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: req-ship-001" \
  -d '{"note": "Dispatched via courier"}'

curl -s -X POST http://localhost:3000/api/v1/orders/<ORDER_ID>/deliver \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: req-deliver-001" \
  -d '{"note": "Delivered to recipient"}'

# 4. Inspect verified webhooks received by built-in sink
curl -s http://localhost:3000/api/v1/sandbox/webhook-sink
```

---

## How I Used AI Tools

This project was built using an AI-assisted engineering workflow (Antigravity / agentic coding assistant) with deliberate architecture review, constraint checking, and end-to-end verification against real PostgreSQL semantics.

### 1. Architecture & Specification First
Before generating code, I broke down the take-home requirements and eSahayak's production context (Next.js + TypeScript + Postgres, B2B API sandbox, safe retries):
- Decided on a **Transactional Outbox** (`webhook_deliveries` + `order_events` inside the same `BEGIN/COMMIT` block as `orders`) rather than fire-and-forget HTTP calls inside request handlers.
- Chose **integer paise (`amount_paise BIGINT`)** in Postgres to avoid floating-point rounding bugs while exposing clean INR amounts in JSON.
- Designed a **dual Postgres adapter** (`pg` when `DATABASE_URL` is set, `@electric-sql/pglite` WASM Postgres otherwise) so SQL constraints, `SELECT ... FOR UPDATE`, `ON CONFLICT`, and `nextval()` sequences work identically in production and zero-config tests without mocking the database.

### 2. Where AI Accelerated Implementation
- Scaffolding the Next.js App Router structure, Zod validation schemas, OpenAPI 3.1 spec, and the interactive Developer Sandbox UI (`/` and `/docs`).
- Generating canonical Indian state/UT normalization tables and Vitest integration test boilerplate.

### 3. Critical Bugs & Edge Cases Caught During Review
Rather than accepting AI-generated code at face value, I reviewed and tightened several subtle edge cases:
1. **Idempotency Race Conditions & Stuck Locks**: Naive "SELECT then INSERT" idempotency checks fail under concurrent duplicate requests. I enforced `INSERT ... ON CONFLICT (idempotency_key, method, path) DO NOTHING` for atomic lock acquisition, plus cleanup of `in_progress` rows if a handler throws so clients are never permanently locked out after transient errors.
2. **Canonical Payload Hashing**: JSON key reordering (`{"amount": 500, "state": "MH"}` vs `{"state": "Maharashtra", "amount": 500}`) should not trigger false `422` conflicts. Hashing the normalized domain object with recursive key sorting resolved this cleanly.
3. **PGlite Transaction Serialization & Next.js Bundling**: PGlite runs over a single embedded connection, so concurrent `withTransaction` calls could interleave `BEGIN`/`COMMIT` without queuing. Adding an async transaction queue in `src/db/client.ts` and marking `@electric-sql/pglite` in `serverExternalPackages` in `next.config.mjs` prevented concurrency errors and Next.js WASM bundling failures.
4. **SSRF Protection on `webhookUrl`**: Added validation blocking cloud metadata IPs (`169.254.169.254`) and configurable private-network restrictions (`ALLOW_PRIVATE_WEBHOOK_URLS`).

### 4. Verification
All domain logic, HTTP route handlers, concurrent idempotency checks, strict transition errors, and real HTTP HMAC-signed webhook retries are verified with automated Vitest suites (`tests/domain-validation.test.ts` and `tests/orders-api.test.ts`) running against real Postgres SQL (`PGlite`) and a live local HTTP webhook server.
