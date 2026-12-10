import { describe, expect, it, afterEach } from "vitest";
import {
  canTransition,
  getNextStatus,
  normalizeDocumentType,
  normalizeIndianState,
} from "@/domain/stamp-order";
import { parseCreateOrderInput, validateWebhookUrl } from "@/lib/validation";
import { ApiError } from "@/lib/errors";

describe("Domain rules & validation", () => {
  const originalAllowPrivate = process.env.ALLOW_PRIVATE_WEBHOOK_URLS;

  afterEach(() => {
    process.env.ALLOW_PRIVATE_WEBHOOK_URLS = originalAllowPrivate;
  });

  it("normalizes Indian states and UT codes", () => {
    expect(normalizeIndianState("maharashtra")).toBe("Maharashtra");
    expect(normalizeIndianState("MH")).toBe("Maharashtra");
    expect(normalizeIndianState("dl")).toBe("Delhi");
    expect(normalizeIndianState("NCT of Delhi")).toBe("Delhi");
    expect(normalizeIndianState("ka")).toBe("Karnataka");
    expect(normalizeIndianState("Atlantis")).toBeNull();
  });

  it("normalizes document types and converts valid amounts to paise", () => {
    const parsed = parseCreateOrderInput({
      state: "IN-MH",
      documentType: "Rent Agreement",
      amount: 500.5,
    });

    expect(parsed.state).toBe("Maharashtra");
    expect(parsed.documentType).toBe("rent_agreement");
    expect(parsed.amountPaise).toBe(50050);
  });

  it("supports snake_case input aliases for client convenience", () => {
    const parsed = parseCreateOrderInput({
      state: "Karnataka",
      document_type: "affidavit",
      amount: 100,
      webhook_url: "https://example.com/hook",
    });

    expect(parsed.documentType).toBe("affidavit");
    expect(parsed.webhookUrl).toBe("https://example.com/hook");
  });

  it("rejects invalid amounts and unknown states", () => {
    expect(() =>
      parseCreateOrderInput({ state: "Maharashtra", documentType: "affidavit", amount: 0 })
    ).toThrow(ApiError);
    expect(() =>
      parseCreateOrderInput({ state: "Maharashtra", documentType: "affidavit", amount: -10 })
    ).toThrow(ApiError);
    expect(() =>
      parseCreateOrderInput({ state: "InvalidState", documentType: "affidavit", amount: 100 })
    ).toThrow(ApiError);
  });

  it("blocks cloud metadata SSRF targets and optionally private IPs", () => {
    expect(() => validateWebhookUrl("http://169.254.169.254/latest/meta-data")).toThrow(
      ApiError
    );
    expect(() => validateWebhookUrl("ftp://example.com/hook")).toThrow(ApiError);

    process.env.ALLOW_PRIVATE_WEBHOOK_URLS = "false";
    expect(() => validateWebhookUrl("http://127.0.0.1:3000/hook")).toThrow(ApiError);
    expect(validateWebhookUrl("https://api.partner.in/webhooks/esahayak")).toBe(
      "https://api.partner.in/webhooks/esahayak"
    );
  });

  it("enforces strict linear order status transitions", () => {
    expect(canTransition("created", "stamped")).toBe(true);
    expect(canTransition("stamped", "shipped")).toBe(true);
    expect(canTransition("shipped", "delivered")).toBe(true);

    expect(canTransition("created", "shipped")).toBe(false);
    expect(canTransition("created", "delivered")).toBe(false);
    expect(canTransition("shipped", "stamped")).toBe(false);
    expect(canTransition("delivered", "stamped")).toBe(false);

    expect(getNextStatus("created")).toBe("stamped");
    expect(getNextStatus("delivered")).toBeNull();
    expect(normalizeDocumentType("Power of Attorney")).toBe("power_of_attorney");
  });
});
