export const ORDER_STATUSES = ["created", "stamped", "shipped", "delivered"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * Strict linear lifecycle for stamp paper orders.
 * Each status can only advance to its single immediate successor.
 */
export const ALLOWED_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  created: ["stamped"],
  stamped: ["shipped"],
  shipped: ["delivered"],
  delivered: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function getNextStatus(from: OrderStatus): OrderStatus | null {
  const allowed = ALLOWED_TRANSITIONS[from];
  return allowed.length > 0 ? allowed[0] : null;
}

/**
 * Canonical Indian States & Union Territories supported for stamp duty orders.
 * Maps lowercase names and common ISO/RTO codes to canonical names.
 */
const INDIAN_STATES_AND_UTS: ReadonlyArray<{ name: string; aliases: string[] }> = [
  { name: "Andhra Pradesh", aliases: ["ap", "andhra pradesh", "andhra"] },
  { name: "Arunachal Pradesh", aliases: ["ar", "arunachal pradesh"] },
  { name: "Assam", aliases: ["as", "assam"] },
  { name: "Bihar", aliases: ["br", "bihar"] },
  { name: "Chhattisgarh", aliases: ["cg", "ct", "chhattisgarh"] },
  { name: "Goa", aliases: ["ga", "goa"] },
  { name: "Gujarat", aliases: ["gj", "gujarat"] },
  { name: "Haryana", aliases: ["hr", "haryana"] },
  { name: "Himachal Pradesh", aliases: ["hp", "himachal pradesh"] },
  { name: "Jharkhand", aliases: ["jh", "jharkhand"] },
  { name: "Karnataka", aliases: ["ka", "karnataka"] },
  { name: "Kerala", aliases: ["kl", "kerala"] },
  { name: "Madhya Pradesh", aliases: ["mp", "madhya pradesh"] },
  { name: "Maharashtra", aliases: ["mh", "maharashtra"] },
  { name: "Manipur", aliases: ["mn", "manipur"] },
  { name: "Meghalaya", aliases: ["ml", "meghalaya"] },
  { name: "Mizoram", aliases: ["mz", "mizoram"] },
  { name: "Nagaland", aliases: ["nl", "nagaland"] },
  { name: "Odisha", aliases: ["od", "or", "odisha", "orissa"] },
  { name: "Punjab", aliases: ["pb", "punjab"] },
  { name: "Rajasthan", aliases: ["rj", "rajasthan"] },
  { name: "Sikkim", aliases: ["sk", "sikkim"] },
  { name: "Tamil Nadu", aliases: ["tn", "tamil nadu", "tamilnadu"] },
  { name: "Telangana", aliases: ["ts", "tg", "telangana"] },
  { name: "Tripura", aliases: ["tr", "tripura"] },
  { name: "Uttar Pradesh", aliases: ["up", "uttar pradesh"] },
  { name: "Uttarakhand", aliases: ["uk", "ut", "uttarakhand"] },
  { name: "West Bengal", aliases: ["wb", "west bengal"] },
  { name: "Andaman and Nicobar Islands", aliases: ["an", "andaman and nicobar islands", "andaman & nicobar"] },
  { name: "Chandigarh", aliases: ["ch", "chandigarh"] },
  {
    name: "Dadra and Nagar Haveli and Daman and Diu",
    aliases: ["dn", "dd", "dnhdd", "dadra and nagar haveli and daman and diu"],
  },
  { name: "Delhi", aliases: ["dl", "delhi", "nct of delhi", "new delhi"] },
  { name: "Jammu and Kashmir", aliases: ["jk", "jammu and kashmir", "jammu & kashmir"] },
  { name: "Ladakh", aliases: ["la", "ladakh"] },
  { name: "Lakshadweep", aliases: ["ld", "lakshadweep"] },
  { name: "Puducherry", aliases: ["py", "puducherry", "pondicherry"] },
];

const STATE_LOOKUP = new Map<string, string>();
for (const entry of INDIAN_STATES_AND_UTS) {
  STATE_LOOKUP.set(entry.name.toLowerCase(), entry.name);
  for (const alias of entry.aliases) {
    STATE_LOOKUP.set(alias.toLowerCase(), entry.name);
  }
}

export const SUPPORTED_STATES = INDIAN_STATES_AND_UTS.map((s) => s.name);

export function normalizeIndianState(input: string): string | null {
  const key = input.trim().replace(/\s+/g, " ").toLowerCase();
  return STATE_LOOKUP.get(key) ?? null;
}

export const DOCUMENT_TYPES = [
  { id: "rent_agreement", label: "Rent Agreement" },
  { id: "affidavit", label: "Affidavit" },
  { id: "power_of_attorney", label: "Power of Attorney" },
  { id: "indemnity_bond", label: "Indemnity Bond" },
  { id: "sale_deed", label: "Sale Deed" },
  { id: "partnership_deed", label: "Partnership Deed" },
  { id: "loan_agreement", label: "Loan Agreement" },
  { id: "employment_contract", label: "Employment Contract" },
  { id: "general_agreement", label: "General Agreement" },
] as const;

export type DocumentType = (typeof DOCUMENT_TYPES)[number]["id"];

const DOC_TYPE_LOOKUP = new Map<string, DocumentType>();
for (const doc of DOCUMENT_TYPES) {
  DOC_TYPE_LOOKUP.set(doc.id, doc.id);
  DOC_TYPE_LOOKUP.set(doc.label.toLowerCase(), doc.id);
  DOC_TYPE_LOOKUP.set(doc.id.replace(/_/g, " "), doc.id);
  DOC_TYPE_LOOKUP.set(doc.id.replace(/_/g, "-"), doc.id);
}

export function normalizeDocumentType(input: string): DocumentType | null {
  const cleaned = input.trim().replace(/\s+/g, " ").toLowerCase();
  return DOC_TYPE_LOOKUP.get(cleaned) ?? null;
}

export interface StampOrder {
  id: string;
  orderNumber: string;
  state: string;
  documentType: string;
  amount: number;
  amountPaise: number;
  currency: string;
  status: OrderStatus;
  version: number;
  webhookUrl: string | null;
  metadata: Record<string, unknown>;
  stampedAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OrderEvent {
  id: string;
  orderId: string;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  actor: string;
  note: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface WebhookDelivery {
  id: string;
  orderId: string;
  eventId: string;
  eventType: string;
  targetUrl: string;
  payload: Record<string, unknown>;
  signature: string;
  status: "pending" | "delivered" | "failed";
  attempts: number;
  lastHttpStatus: number | null;
  lastError: string | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}
