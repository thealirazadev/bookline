import { beforeEach, describe, expect, it, vi } from "vitest";

// The size guard is the thing under test; the booking service is never reached.
vi.mock("@/lib/bookings/create", () => ({
  createBooking: vi.fn(async () => ({ ok: true })),
}));

import { POST } from "@/app/api/bookings/route";
import { createBooking } from "@/lib/bookings/create";
import { BOOKING_BODY_LIMIT } from "@/lib/http/body";

beforeEach(() => {
  vi.mocked(createBooking).mockClear();
});

describe("POST /api/bookings body limit", () => {
  it("rejects an oversized body with 413 before validating or booking", async () => {
    const huge = JSON.stringify({ name: "x".repeat(BOOKING_BODY_LIMIT) });
    const response = await POST(
      new Request("http://localhost/api/bookings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: huge,
      }),
    );

    expect(response.status).toBe(413);
    const json = (await response.json()) as { error: { code: string } };
    expect(json.error.code).toBe("PAYLOAD_TOO_LARGE");
    expect(createBooking).not.toHaveBeenCalled();
  });

  it("still answers a malformed body with a 400 validation error", async () => {
    const response = await POST(
      new Request("http://localhost/api/bookings", {
        method: "POST",
        body: "{not json",
      }),
    );

    expect(response.status).toBe(400);
    expect(createBooking).not.toHaveBeenCalled();
  });

  it("rejects more answers than an event type can have questions", async () => {
    const answers = Object.fromEntries(
      Array.from({ length: 26 }, (_, i) => [`q${i}`, "yes"]),
    );
    const response = await POST(
      new Request("http://localhost/api/bookings", {
        method: "POST",
        body: JSON.stringify({
          eventType: "intro-call",
          startUtc: "2030-01-01T10:00:00Z",
          name: "Dana",
          email: "dana@example.com",
          timezone: "UTC",
          answers,
        }),
      }),
    );

    expect(response.status).toBe(400);
    expect(createBooking).not.toHaveBeenCalled();
  });
});
