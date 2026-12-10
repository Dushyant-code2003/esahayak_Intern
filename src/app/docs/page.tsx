import Link from "next/link";
import { ArrowLeft, KeyRound, ShieldCheck, Workflow } from "lucide-react";

export default function DocsPage() {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4 sm:px-6">
          <div>
            <h1 className="text-lg font-semibold">eSahayak Stamp Paper Order API — Docs</h1>
            <p className="text-xs text-slate-500">
              Developer Quickstart, Idempotency Guarantees & Webhook Verification
            </p>
          </div>
          <div className="flex items-center gap-3">
            <a
              href="/api/openapi.json"
              target="_blank"
              rel="noreferrer"
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              OpenAPI 3.1 JSON
            </a>
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to Sandbox
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-8 px-4 py-8 sm:px-6">
        <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <Workflow className="h-5 w-5 text-blue-600" />
            <h2 className="mt-2 text-sm font-semibold">Strict State Machine</h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Orders move strictly through{" "}
              <code className="font-mono">created → stamped → shipped → delivered</code>.
              Skipping or reversing steps returns <code className="font-mono">409 Conflict</code>{" "}
              with <code className="font-mono">INVALID_STATUS_TRANSITION</code>.
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <KeyRound className="h-5 w-5 text-indigo-600" />
            <h2 className="mt-2 text-sm font-semibold">Safe Repeated Requests</h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Pass <code className="font-mono">Idempotency-Key</code> on{" "}
              <code className="font-mono">POST /orders</code> and transitions. Retrying with
              the same payload replays the original response without duplicating orders or
              webhooks.
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <ShieldCheck className="h-5 w-5 text-emerald-600" />
            <h2 className="mt-2 text-sm font-semibold">Signed Webhooks</h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Every status transition writes to a Postgres outbox and sends an HMAC-SHA256
              signed <code className="font-mono">order.status_changed</code> event with
              exponential-backoff retries.
            </p>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="text-base font-semibold">Quickstart with cURL</h2>

          <div className="mt-4 space-y-4">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                1. Create an order (with Idempotency-Key)
              </h3>
              <pre className="mt-1.5 overflow-x-auto rounded-lg bg-slate-900 p-4 font-mono text-xs text-slate-100">{`curl -X POST http://localhost:3000/api/v1/orders \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: ord-req-1001" \\
  -d '{
    "state": "Maharashtra",
    "documentType": "rent_agreement",
    "amount": 500,
    "webhookUrl": "http://localhost:3000/api/v1/sandbox/webhook-sink"
  }'`}</pre>
            </div>

            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                2. Transition status: created → stamped → shipped → delivered
              </h3>
              <pre className="mt-1.5 overflow-x-auto rounded-lg bg-slate-900 p-4 font-mono text-xs text-slate-100">{`curl -X POST http://localhost:3000/api/v1/orders/<ORDER_ID>/transition \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: stamp-req-1001" \\
  -d '{"status": "stamped", "note": "SHCIL e-stamp issued"}'`}</pre>
            </div>

            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                3. Verify Webhook Signature (Node.js / TypeScript)
              </h3>
              <pre className="mt-1.5 overflow-x-auto rounded-lg bg-slate-900 p-4 font-mono text-xs text-slate-100">{`import crypto from "node:crypto";

// Header format: X-eSahayak-Signature: t=1735000000,v1=<hex_hmac>
function verify(header: string, rawBody: string, secret: string) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  const expected = crypto
    .createHmac("sha256", secret)
    .update(\`\${parts.t}.\${rawBody}\`)
    .digest("hex");
  return crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(parts.v1, "hex"));
}`}</pre>
            </div>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="text-base font-semibold">Idempotency Matrix</h2>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pr-4">Scenario</th>
                  <th className="py-2 pr-4">HTTP Status</th>
                  <th className="py-2">Behavior</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700">
                <tr>
                  <td className="py-2.5 pr-4 font-medium">Same key + same payload</td>
                  <td className="py-2.5 pr-4 font-mono">201 / 200</td>
                  <td className="py-2.5">
                    Replays cached response with <code className="font-mono">Idempotent-Replayed: true</code>; no duplicate order or webhook.
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-medium">Same key + different payload</td>
                  <td className="py-2.5 pr-4 font-mono">422</td>
                  <td className="py-2.5">
                    Rejected with <code className="font-mono">IDEMPOTENCY_KEY_REUSED</code> to prevent accidental corruption.
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-4 font-medium">Concurrent in-flight duplicate</td>
                  <td className="py-2.5 pr-4 font-mono">409</td>
                  <td className="py-2.5">
                    Atomic DB lock returns <code className="font-mono">IDEMPOTENCY_IN_PROGRESS</code>.
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
}
