"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Copy,
  FileText,
  KeyRound,
  PackageCheck,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Stamp,
  Trash2,
  Truck,
  Webhook,
} from "lucide-react";
import {
  DOCUMENT_TYPES,
  ORDER_STATUSES,
  SUPPORTED_STATES,
  type OrderEvent,
  type OrderStatus,
  type StampOrder,
  type WebhookDelivery,
} from "@/domain/stamp-order";

interface SandboxWebhookLog {
  id: string;
  deliveryId: string | null;
  eventType: string | null;
  signatureHeader: string | null;
  signatureValid: boolean;
  payload: Record<string, unknown>;
  receivedAt: string;
}

interface HealthInfo {
  status: string;
  database?: { driver: string; connected: boolean };
}

interface LastActionBanner {
  type: "success" | "replay" | "error";
  title: string;
  detail: string;
  httpStatus: number;
}

const STATUS_META: Record<
  OrderStatus,
  { label: string; color: string; bg: string; icon: React.ReactNode }
> = {
  created: {
    label: "Created",
    color: "text-slate-700 border-slate-300",
    bg: "bg-slate-100",
    icon: <FileText className="h-4 w-4" />,
  },
  stamped: {
    label: "Stamped",
    color: "text-blue-700 border-blue-300",
    bg: "bg-blue-50",
    icon: <Stamp className="h-4 w-4" />,
  },
  shipped: {
    label: "Shipped",
    color: "text-amber-700 border-amber-300",
    bg: "bg-amber-50",
    icon: <Truck className="h-4 w-4" />,
  },
  delivered: {
    label: "Delivered",
    color: "text-emerald-700 border-emerald-300",
    bg: "bg-emerald-50",
    icon: <PackageCheck className="h-4 w-4" />,
  },
};

function nextStatusFor(status: OrderStatus): OrderStatus | null {
  const idx = ORDER_STATUSES.indexOf(status);
  return idx >= 0 && idx < ORDER_STATUSES.length - 1 ? ORDER_STATUSES[idx + 1] : null;
}

function makeKey(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function SandboxDashboard() {
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [orders, setOrders] = useState<StampOrder[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [selectedDetails, setSelectedDetails] = useState<{
    order: StampOrder;
    events: OrderEvent[];
    webhookDeliveries: WebhookDelivery[];
  } | null>(null);
  const [sinkLogs, setSinkLogs] = useState<SandboxWebhookLog[]>([]);

  // Create form state
  const [stateName, setStateName] = useState("Maharashtra");
  const [documentType, setDocumentType] = useState<string>("rent_agreement");
  const [amount, setAmount] = useState<string>("500");
  const [webhookUrl, setWebhookUrl] = useState<string>("");
  const [createIdempotencyKey, setCreateIdempotencyKey] = useState<string>(() =>
    makeKey("create")
  );
  const [lastCreateRequest, setLastCreateRequest] = useState<{
    key: string;
    body: Record<string, unknown>;
  } | null>(null);

  // Transition state
  const [transitionNote, setTransitionNote] = useState("");
  const [transitionKey, setTransitionKey] = useState<string>(() => makeKey("move"));
  const [lastTransitionRequest, setLastTransitionRequest] = useState<{
    orderId: string;
    key: string;
    body: Record<string, unknown>;
  } | null>(null);

  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<LastActionBanner | null>(null);

  useEffect(() => {
    if (typeof window !== "undefined") {
      setWebhookUrl(`${window.location.origin}/api/v1/sandbox/webhook-sink`);
    }
  }, []);

  const fetchHealth = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/health");
      if (res.ok) {
        setHealth((await res.json()) as HealthInfo);
      }
    } catch {
      // ignore transient poll failure
    }
  }, []);

  const fetchOrders = useCallback(async () => {
    const res = await fetch("/api/v1/orders?limit=50");
    if (res.ok) {
      const data = (await res.json()) as { orders: StampOrder[] };
      setOrders(data.orders);
      if (data.orders.length > 0 && !selectedOrderId) {
        setSelectedOrderId(data.orders[0].id);
      }
    }
  }, [selectedOrderId]);

  const fetchOrderDetails = useCallback(async (orderId: string) => {
    const res = await fetch(`/api/v1/orders/${orderId}`);
    if (res.ok) {
      const data = await res.json();
      setSelectedDetails(data);
    }
  }, []);

  const fetchSinkLogs = useCallback(async () => {
    const res = await fetch("/api/v1/sandbox/webhook-sink");
    if (res.ok) {
      const data = (await res.json()) as { logs: SandboxWebhookLog[] };
      setSinkLogs(data.logs);
    }
  }, []);

  useEffect(() => {
    void fetchHealth();
    void fetchOrders();
    void fetchSinkLogs();
  }, [fetchHealth, fetchOrders, fetchSinkLogs]);

  useEffect(() => {
    if (selectedOrderId) {
      void fetchOrderDetails(selectedOrderId);
    } else {
      setSelectedDetails(null);
    }
  }, [selectedOrderId, fetchOrderDetails]);

  async function submitCreateOrder(payloadOverride?: {
    key: string;
    body: Record<string, unknown>;
  }) {
    setBusy(true);
    try {
      const key = payloadOverride?.key ?? createIdempotencyKey;
      const body = payloadOverride?.body ?? {
        state: stateName,
        documentType,
        amount: Number(amount),
        webhookUrl: webhookUrl.trim() || undefined,
      };

      const res = await fetch("/api/v1/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        body: JSON.stringify(body),
      });

      const replayed = res.headers.get("Idempotent-Replayed") === "true";
      const data = await res.json();

      if (!res.ok) {
        setBanner({
          type: "error",
          httpStatus: res.status,
          title: data?.error?.code ?? "ERROR",
          detail: data?.error?.message ?? "Failed to create order",
        });
        return;
      }

      setLastCreateRequest({ key, body });
      setSelectedOrderId(data.order.id);
      setBanner({
        type: replayed ? "replay" : "success",
        httpStatus: res.status,
        title: replayed
          ? `Idempotent Replay (${res.status}) — No Duplicate Created`
          : `Order ${data.order.orderNumber} Created (${res.status})`,
        detail: replayed
          ? `Idempotency-Key "${key}" returned cached response for ${data.order.orderNumber}.`
          : `${data.order.state} • ${data.order.documentType} • ₹${data.order.amount}`,
      });

      await fetchOrders();
      await fetchOrderDetails(data.order.id);
    } finally {
      setBusy(false);
    }
  }

  async function submitTransition(
    orderId: string,
    targetStatus: OrderStatus,
    override?: { key: string; body: Record<string, unknown> }
  ) {
    setBusy(true);
    try {
      const key = override?.key ?? transitionKey;
      const body = override?.body ?? {
        status: targetStatus,
        actor: "sandbox_operator",
        ...(transitionNote.trim() ? { note: transitionNote.trim() } : {}),
      };

      const res = await fetch(`/api/v1/orders/${orderId}/transition`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        body: JSON.stringify(body),
      });

      const replayed = res.headers.get("Idempotent-Replayed") === "true";
      const data = await res.json();

      if (!res.ok) {
        setBanner({
          type: "error",
          httpStatus: res.status,
          title: `${data?.error?.code ?? "ERROR"} (${res.status})`,
          detail: data?.error?.message ?? "Transition rejected",
        });
        return;
      }

      setLastTransitionRequest({ orderId, key, body });
      setTransitionNote("");
      setTransitionKey(makeKey("move"));

      setBanner({
        type: replayed ? "replay" : "success",
        httpStatus: res.status,
        title: replayed
          ? `Idempotent Transition Replay (${res.status}) — No Duplicate Webhook`
          : `Order Moved to "${data.order.status}" (${res.status})`,
        detail: replayed
          ? `Idempotency-Key "${key}" returned cached response safely.`
          : data.webhookDelivery
            ? `Webhook delivery ${data.webhookDelivery.status} (HTTP ${data.webhookDelivery.lastHttpStatus ?? "n/a"})`
            : "Transition saved in Postgres (no webhook URL configured).",
      });

      await Promise.all([
        fetchOrders(),
        fetchOrderDetails(orderId),
        fetchSinkLogs(),
      ]);
    } finally {
      setBusy(false);
    }
  }

  async function retryWebhook(deliveryId: string) {
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/webhooks/deliveries/${deliveryId}/retry`, {
        method: "POST",
      });
      const data = await res.json();
      if (res.ok && selectedOrderId) {
        setBanner({
          type: data.delivery.status === "delivered" ? "success" : "error",
          httpStatus: res.status,
          title: `Webhook Retry: ${data.delivery.status}`,
          detail: `Attempts: ${data.delivery.attempts} • Last HTTP: ${data.delivery.lastHttpStatus ?? "N/A"}`,
        });
        await Promise.all([fetchOrderDetails(selectedOrderId), fetchSinkLogs()]);
      }
    } finally {
      setBusy(false);
    }
  }

  async function clearSinkLogs() {
    await fetch("/api/v1/sandbox/webhook-sink", { method: "DELETE" });
    await fetchSinkLogs();
  }

  const activeOrder = selectedDetails?.order ?? null;
  const nextStatus = activeOrder ? nextStatusFor(activeOrder.status) : null;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Top Navbar */}
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 font-bold text-white">
              eS
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-semibold tracking-tight text-slate-900">
                  eSahayak Stamp Order API
                </h1>
                <span className="rounded-full bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700 ring-1 ring-inset ring-blue-200">
                  v1 Sandbox
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Idempotent order lifecycle • Postgres outbox • HMAC-SHA256 webhooks
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {health?.database && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 ring-1 ring-inset ring-emerald-200">
                <Activity className="h-3.5 w-3.5" />
                Postgres ({health.database.driver})
              </span>
            )}
            <Link
              href="/docs"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <BookOpen className="h-3.5 w-3.5" />
              API Docs
            </Link>
            <a
              href="/api/openapi.json"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              OpenAPI JSON
            </a>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {/* Action Feedback Banner */}
        {banner && (
          <div
            className={`flex items-start justify-between gap-4 rounded-xl border p-4 ${
              banner.type === "error"
                ? "border-rose-200 bg-rose-50 text-rose-900"
                : banner.type === "replay"
                  ? "border-indigo-200 bg-indigo-50 text-indigo-900"
                  : "border-emerald-200 bg-emerald-50 text-emerald-900"
            }`}
          >
            <div className="flex items-start gap-3">
              {banner.type === "error" ? (
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
              ) : (
                <CheckCircle2
                  className={`mt-0.5 h-5 w-5 shrink-0 ${
                    banner.type === "replay" ? "text-indigo-600" : "text-emerald-600"
                  }`}
                />
              )}
              <div>
                <p className="text-sm font-semibold">{banner.title}</p>
                <p className="mt-0.5 text-xs opacity-90">{banner.detail}</p>
              </div>
            </div>
            <button
              onClick={() => setBanner(null)}
              className="text-xs font-medium opacity-70 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left Column: Create Order + Orders List */}
          <div className="space-y-6 lg:col-span-4">
            <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-sm font-semibold text-slate-900">
                1. Create Stamp Paper Order
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                POST <code className="font-mono text-slate-700">/api/v1/orders</code>
              </p>

              <form
                className="mt-4 space-y-3.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void submitCreateOrder();
                }}
              >
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Indian State / UT
                  </label>
                  <select
                    value={stateName}
                    onChange={(e) => setStateName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
                  >
                    {SUPPORTED_STATES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Document Type
                  </label>
                  <select
                    value={documentType}
                    onChange={(e) => setDocumentType(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
                  >
                    {DOCUMENT_TYPES.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.label} ({d.id})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Stamp Duty Amount (INR ₹)
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="0.01"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
                  />
                  <div className="mt-1.5 flex gap-1.5">
                    {["100", "500", "1000"].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setAmount(preset)}
                        className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs text-slate-600 hover:bg-slate-100"
                      >
                        ₹{preset}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Webhook URL
                  </label>
                  <input
                    type="url"
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder="https://example.com/webhooks"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between">
                    <label className="flex items-center gap-1 text-xs font-medium text-slate-700">
                      <KeyRound className="h-3.5 w-3.5 text-slate-400" />
                      Idempotency-Key
                    </label>
                    <button
                      type="button"
                      onClick={() => setCreateIdempotencyKey(makeKey("create"))}
                      className="text-xs font-medium text-blue-600 hover:text-blue-700"
                    >
                      New Key
                    </button>
                  </div>
                  <input
                    type="text"
                    value={createIdempotencyKey}
                    onChange={(e) => setCreateIdempotencyKey(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <div className="flex flex-col gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    <Send className="h-4 w-4" />
                    Create Order
                  </button>

                  {lastCreateRequest && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void submitCreateOrder(lastCreateRequest)}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Replay Last Request (Test Idempotency)
                    </button>
                  )}
                </div>
              </form>
            </section>

            {/* Orders List */}
            <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">
                  Orders ({orders.length})
                </h2>
                <button
                  onClick={() => void fetchOrders()}
                  className="rounded p-1 text-slate-500 hover:bg-slate-100"
                  title="Refresh orders"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="mt-3 max-h-80 space-y-2 overflow-y-auto pr-1">
                {orders.length === 0 ? (
                  <p className="py-6 text-center text-xs text-slate-400">
                    No orders yet. Create one above to test the lifecycle.
                  </p>
                ) : (
                  orders.map((ord) => {
                    const meta = STATUS_META[ord.status];
                    const selected = ord.id === selectedOrderId;
                    return (
                      <button
                        key={ord.id}
                        onClick={() => setSelectedOrderId(ord.id)}
                        className={`w-full rounded-lg border p-3 text-left transition ${
                          selected
                            ? "border-blue-500 bg-blue-50/40 ring-1 ring-blue-500"
                            : "border-slate-200 hover:border-slate-300 hover:bg-slate-50"
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-xs font-semibold text-slate-900">
                            {ord.orderNumber}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${meta.bg} ${meta.color}`}
                          >
                            {meta.label}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center justify-between text-xs text-slate-600">
                          <span>
                            {ord.state} • {ord.documentType.replace(/_/g, " ")}
                          </span>
                          <span className="font-medium text-slate-900">
                            ₹{ord.amount}
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </section>
          </div>

          {/* Right Column: Order Lifecycle & Webhook Inspector */}
          <div className="space-y-6 lg:col-span-8">
            <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    2. Order State Machine & Safe Transitions
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Strict sequence:{" "}
                    <code className="font-mono">
                      created → stamped → shipped → delivered
                    </code>
                  </p>
                </div>
                {activeOrder && (
                  <span className="rounded bg-slate-100 px-2 py-1 font-mono text-xs text-slate-600">
                    v{activeOrder.version} • {activeOrder.id.slice(0, 8)}…
                  </span>
                )}
              </div>

              {!activeOrder ? (
                <div className="py-12 text-center text-sm text-slate-400">
                  Create or select an order to inspect its state transitions and webhooks.
                </div>
              ) : (
                <div className="mt-5 space-y-5">
                  {/* 4-Step Pipeline */}
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {ORDER_STATUSES.map((st, idx) => {
                      const currentIdx = ORDER_STATUSES.indexOf(activeOrder.status);
                      const reached = idx <= currentIdx;
                      const isCurrent = idx === currentIdx;
                      const meta = STATUS_META[st];
                      return (
                        <div
                          key={st}
                          className={`flex items-center gap-2 rounded-lg border p-3 ${
                            isCurrent
                              ? "border-blue-500 bg-blue-50 text-blue-900"
                              : reached
                                ? "border-emerald-200 bg-emerald-50/70 text-emerald-900"
                                : "border-slate-200 bg-slate-50 text-slate-400"
                          }`}
                        >
                          {meta.icon}
                          <div>
                            <div className="text-xs font-semibold">{meta.label}</div>
                            <div className="text-[11px] opacity-75">
                              {isCurrent ? "Current" : reached ? "Completed" : "Pending"}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Transition Controls */}
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="block text-xs font-medium text-slate-700">
                          Transition Note (optional)
                        </label>
                        <input
                          type="text"
                          value={transitionNote}
                          onChange={(e) => setTransitionNote(e.target.value)}
                          placeholder="e.g. SHCIL e-stamp certificate #MH-8821"
                          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-blue-500 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700">
                          Transition Idempotency-Key
                        </label>
                        <input
                          type="text"
                          value={transitionKey}
                          onChange={(e) => setTransitionKey(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs focus:border-blue-500 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {nextStatus ? (
                        <button
                          disabled={busy}
                          onClick={() => void submitTransition(activeOrder.id, nextStatus)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                        >
                          Advance to {STATUS_META[nextStatus].label}
                          <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-100 px-3 py-1.5 text-xs font-medium text-emerald-800">
                          <PackageCheck className="h-4 w-4" />
                          Order Delivered (Terminal State)
                        </span>
                      )}

                      {lastTransitionRequest &&
                        lastTransitionRequest.orderId === activeOrder.id && (
                          <button
                            disabled={busy}
                            onClick={() =>
                              void submitTransition(
                                lastTransitionRequest.orderId,
                                lastTransitionRequest.body.status as OrderStatus,
                                {
                                  key: lastTransitionRequest.key,
                                  body: lastTransitionRequest.body,
                                }
                              )
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            Replay Last Transition
                          </button>
                        )}

                      {/* Test Invalid Transition buttons */}
                      {ORDER_STATUSES.filter(
                        (s) => s !== "created" && s !== nextStatus
                      ).map((badStatus) => (
                        <button
                          key={badStatus}
                          disabled={busy}
                          onClick={() => void submitTransition(activeOrder.id, badStatus)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-2 text-xs font-medium text-rose-700 hover:bg-rose-50"
                          title="Verify strict state machine rejects invalid jump with 409"
                        >
                          Test Invalid: → {badStatus}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Audit Events + Outbox Deliveries */}
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Audit Event Log ({selectedDetails?.events.length ?? 0})
                      </h3>
                      <div className="mt-2 space-y-2">
                        {selectedDetails?.events.map((ev) => (
                          <div
                            key={ev.id}
                            className="rounded-lg border border-slate-200 p-2.5 text-xs"
                          >
                            <div className="flex items-center justify-between font-medium text-slate-800">
                              <span>
                                {ev.fromStatus ? `${ev.fromStatus} → ` : ""}
                                {ev.toStatus}
                              </span>
                              <span className="font-mono text-[11px] text-slate-400">
                                {new Date(ev.createdAt).toLocaleTimeString()}
                              </span>
                            </div>
                            {ev.note && (
                              <p className="mt-0.5 text-slate-600">{ev.note}</p>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>

                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Webhook Outbox ({selectedDetails?.webhookDeliveries.length ?? 0})
                      </h3>
                      <div className="mt-2 space-y-2">
                        {selectedDetails?.webhookDeliveries.length === 0 ? (
                          <p className="rounded-lg border border-dashed border-slate-200 p-3 text-xs text-slate-400">
                            Webhooks fire on status changes (stamped, shipped, delivered).
                          </p>
                        ) : (
                          selectedDetails?.webhookDeliveries.map((del) => (
                            <div
                              key={del.id}
                              className="rounded-lg border border-slate-200 p-2.5 text-xs"
                            >
                              <div className="flex items-center justify-between">
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                    del.status === "delivered"
                                      ? "bg-emerald-50 text-emerald-700"
                                      : del.status === "failed"
                                        ? "bg-rose-50 text-rose-700"
                                        : "bg-amber-50 text-amber-700"
                                  }`}
                                >
                                  {del.status.toUpperCase()} • HTTP{" "}
                                  {del.lastHttpStatus ?? "N/A"}
                                </span>
                                <span className="text-slate-400">
                                  {del.attempts} attempt(s)
                                </span>
                              </div>
                              {del.lastError && (
                                <p className="mt-1 text-rose-600">{del.lastError}</p>
                              )}
                              {del.status !== "delivered" && (
                                <button
                                  onClick={() => void retryWebhook(del.id)}
                                  className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline"
                                >
                                  <RefreshCw className="h-3 w-3" />
                                  Retry Delivery
                                </button>
                              )}
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </section>

            {/* Built-in Signed Webhook Sink Inspector */}
            <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Webhook className="h-4 w-4 text-blue-600" />
                  <h2 className="text-sm font-semibold text-slate-900">
                    3. Live Signed Webhook Inspector
                  </h2>
                  <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-600">
                    /api/v1/sandbox/webhook-sink
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => void fetchSinkLogs()}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Refresh
                  </button>
                  <button
                    onClick={() => void clearSinkLogs()}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    Clear
                  </button>
                </div>
              </div>

              <div className="mt-4 space-y-3">
                {sinkLogs.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-slate-200 py-8 text-center text-xs text-slate-400">
                    No webhook payloads received yet. Advance an order to{" "}
                    <code className="font-mono">stamped</code> to inspect live signed
                    deliveries.
                  </p>
                ) : (
                  sinkLogs.map((log) => (
                    <div
                      key={log.id}
                      className="rounded-lg border border-slate-200 bg-slate-50 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-slate-800">
                            {log.eventType ?? "webhook"}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                              log.signatureValid
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-rose-100 text-rose-800"
                            }`}
                          >
                            <ShieldCheck className="h-3 w-3" />
                            {log.signatureValid
                              ? "HMAC-SHA256 Verified"
                              : "Signature Invalid"}
                          </span>
                        </div>
                        <span className="font-mono text-[11px] text-slate-500">
                          {new Date(log.receivedAt).toLocaleTimeString()}
                        </span>
                      </div>
                      <pre className="mt-2 overflow-x-auto rounded bg-slate-900 p-3 font-mono text-[11px] text-slate-100">
                        {JSON.stringify(log.payload, null, 2)}
                      </pre>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
