import { z } from "zod";
import {
  normalizeDocumentType,
  normalizeIndianState,
  ORDER_STATUSES,
  SUPPORTED_STATES,
  type OrderStatus,
} from "@/domain/stamp-order";
import { validationError } from "./errors";

const BLOCKED_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.goog",
]);

function isPrivateIpv4(hostname: string): boolean {
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") {
    return true;
  }
  const parts = hostname.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

export function validateWebhookUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw validationError("webhookUrl must be a valid HTTP or HTTPS URL.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw validationError("webhookUrl protocol must be http or https.");
  }

  const host = parsed.hostname.toLowerCase();
  if (BLOCKED_METADATA_HOSTS.has(host)) {
    throw validationError("webhookUrl host is not permitted.");
  }

  const allowPrivate = process.env.ALLOW_PRIVATE_WEBHOOK_URLS !== "false";
  if (!allowPrivate && isPrivateIpv4(host)) {
    throw validationError("Private or loopback webhookUrl hosts are disabled in this environment.");
  }

  return parsed.toString();
}

function normalizeCustomDocSlug(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed.length < 2 || trimmed.length > 80) return null;
  if (!/^[a-zA-Z0-9 _-]+$/.test(trimmed)) return null;
  return trimmed
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

const rawCreateOrderSchema = z.object({
  state: z.string().trim().min(2, "state is required"),
  documentType: z.string().trim().min(2).optional(),
  document_type: z.string().trim().min(2).optional(),
  amount: z.coerce
    .number({ invalid_type_error: "amount must be a positive number" })
    .finite("amount must be finite")
    .positive("amount must be greater than 0")
    .max(10_000_000, "amount cannot exceed ₹1,00,00,000"),
  webhookUrl: z.string().trim().optional().nullable(),
  webhook_url: z.string().trim().optional().nullable(),
  metadata: z.record(z.unknown()).optional(),
});

export interface ParsedCreateOrderInput {
  state: string;
  documentType: string;
  amountPaise: number;
  webhookUrl: string | null;
  metadata: Record<string, unknown>;
}

export function parseCreateOrderInput(body: unknown): ParsedCreateOrderInput {
  const parsed = rawCreateOrderSchema.safeParse(body);
  if (!parsed.success) {
    throw validationError("Invalid order payload.", parsed.error.flatten());
  }

  const data = parsed.data;
  const rawState = data.state.replace(/^IN-/i, "");
  const normalizedState = normalizeIndianState(rawState);
  if (!normalizedState) {
    throw validationError(
      `Unsupported Indian state or UT: "${data.state}".`,
      { supportedStates: SUPPORTED_STATES }
    );
  }

  const rawDocType = data.documentType ?? data.document_type;
  if (!rawDocType) {
    throw validationError("documentType is required.");
  }

  const normalizedDoc =
    normalizeDocumentType(rawDocType) ?? normalizeCustomDocSlug(rawDocType);
  if (!normalizedDoc) {
    throw validationError(
      "documentType must be 2-80 characters using letters, numbers, spaces, hyphens, or underscores."
    );
  }

  const amountPaise = Math.round(data.amount * 100);
  if (amountPaise <= 0) {
    throw validationError("amount must be at least ₹0.01 (1 paisa).");
  }

  const rawWebhook = data.webhookUrl ?? data.webhook_url;
  const webhookUrl = rawWebhook && rawWebhook.length > 0 ? validateWebhookUrl(rawWebhook) : null;

  return {
    state: normalizedState,
    documentType: normalizedDoc,
    amountPaise,
    webhookUrl,
    metadata: data.metadata ?? {},
  };
}

const rawTransitionSchema = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
  toStatus: z.enum(ORDER_STATUSES).optional(),
  to: z.enum(ORDER_STATUSES).optional(),
  actor: z.string().trim().min(1).max(100).optional(),
  note: z.string().trim().max(500).optional(),
  expectedVersion: z.coerce.number().int().positive().optional(),
  metadata: z.record(z.unknown()).optional(),
});

export interface ParsedTransitionInput {
  toStatus: OrderStatus;
  actor: string;
  note: string | null;
  expectedVersion: number | null;
  metadata: Record<string, unknown>;
}

export function parseTransitionInput(
  body: unknown,
  forcedStatus?: OrderStatus
): ParsedTransitionInput {
  const parsed = rawTransitionSchema.safeParse(body ?? {});
  if (!parsed.success) {
    throw validationError("Invalid transition payload.", parsed.error.flatten());
  }

  const data = parsed.data;
  const toStatus = forcedStatus ?? data.status ?? data.toStatus ?? data.to;
  if (!toStatus) {
    throw validationError("Target status is required (e.g. stamped, shipped, delivered).");
  }

  return {
    toStatus,
    actor: data.actor ?? "api",
    note: data.note ?? null,
    expectedVersion: data.expectedVersion ?? null,
    metadata: data.metadata ?? {},
  };
}

export const uuidSchema = z.string().uuid("Order ID must be a valid UUID.");
