import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  DELETE as deleteEventType,
  PATCH as updateEventType,
} from "@/app/api/event-types/[id]/route";
import { POST as createEventType } from "@/app/api/event-types/route";
import { prisma } from "@/lib/db";
import { getSessionHost } from "@/lib/queries/host";

vi.mock("@/lib/queries/host", () => ({ getSessionHost: vi.fn() }));

const HOST_EMAIL = "itest-event-types-host@example.com";
const SLUG_PREFIX = "itest-et-";

let hostId: string;

function fields(slug: string) {
  return {
    slug,
    name: "Event type test",
    durationMin: 30,
    bufferBeforeMin: 0,
    bufferAfterMin: 0,
    minNoticeMin: 0,
    maxDaysAhead: 30,
    reminderLeadMin: 0,
  };
}

function jsonRequest(url: string, method: string, payload: unknown): Request {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

function patch(id: string, payload: unknown): Promise<Response> {
  return updateEventType(
    jsonRequest(`http://localhost/api/event-types/${id}`, "PATCH", payload),
    { params: Promise.resolve({ id }) },
  );
}

async function clean(): Promise<void> {
  await prisma.eventType.deleteMany({
    where: { slug: { startsWith: SLUG_PREFIX } },
  });
}

beforeAll(async () => {
  const host = await prisma.host.upsert({
    where: { email: HOST_EMAIL },
    update: {},
    create: {
      email: HOST_EMAIL,
      passwordHash: "not-a-real-hash",
      name: "Event Type Host",
      timezone: "UTC",
      feedToken: `itest-event-types-${Date.now()}`,
    },
  });
  hostId = host.id;
  vi.mocked(getSessionHost).mockResolvedValue(host);
});

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(getSessionHost).mockResolvedValue(
    await prisma.host.findUniqueOrThrow({ where: { id: hostId } }),
  );
  await clean();
});

afterAll(async () => {
  await clean();
  await prisma.host.deleteMany({ where: { email: HOST_EMAIL } });
  await prisma.$disconnect();
});

describe("PATCH /api/event-types/[id]", () => {
  it("leaves fields the request omits untouched", async () => {
    const created = await prisma.eventType.create({
      data: {
        ...fields(`${SLUG_PREFIX}paused`),
        hostId,
        description: "Thirty minutes to talk through your project.",
        active: false,
      },
    });

    const res = await patch(created.id, { slug: `${SLUG_PREFIX}renamed` });
    expect(res.status).toBe(200);

    const stored = await prisma.eventType.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(stored.slug).toBe(`${SLUG_PREFIX}renamed`);
    // A rename used to reset these to the create defaults.
    expect(stored.description).toBe(
      "Thirty minutes to talk through your project.",
    );
    expect(stored.active).toBe(false);
  });
});

describe("event type upper limits", () => {
  // Values past a Postgres integer used to reach the insert and fail as 500.
  it("answers an out-of-range create with a field error, not 500", async () => {
    const res = await createEventType(
      jsonRequest("http://localhost/api/event-types", "POST", {
        ...fields(`${SLUG_PREFIX}huge`),
        durationMin: 3_000_000_000,
        maxDaysAhead: 100_000,
      }),
    );
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      error: {
        code: "VALIDATION_ERROR",
        fields: {
          durationMin: expect.any(String),
          maxDaysAhead: expect.any(String),
        },
      },
    });
  });

  it("answers an out-of-range patch with a field error, not 500", async () => {
    const created = await prisma.eventType.create({
      data: { ...fields(`${SLUG_PREFIX}bounded`), hostId },
    });
    const res = await patch(created.id, { reminderLeadMin: 3_000_000_000 });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      error: { fields: { reminderLeadMin: expect.any(String) } },
    });
  });
});

describe("event type slug clashes", () => {
  // Simulate a concurrent request winning the race: the route's pre-check sees
  // no clash, and the unique index rejects the write.
  function missThePreCheck(): void {
    vi.spyOn(prisma.eventType, "findUnique").mockResolvedValueOnce(null);
  }

  it("answers a create that loses the race with 400, not 500", async () => {
    await prisma.eventType.create({
      data: { ...fields(`${SLUG_PREFIX}taken`), hostId },
    });
    missThePreCheck();

    const res = await createEventType(
      jsonRequest(
        "http://localhost/api/event-types",
        "POST",
        fields(`${SLUG_PREFIX}taken`),
      ),
    );
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      error: { code: "VALIDATION_ERROR", fields: { slug: expect.any(String) } },
    });
  });

  it("answers a rename that loses the race with 400, not 500", async () => {
    await prisma.eventType.create({
      data: { ...fields(`${SLUG_PREFIX}taken`), hostId },
    });
    const other = await prisma.eventType.create({
      data: { ...fields(`${SLUG_PREFIX}other`), hostId },
    });
    missThePreCheck();

    const res = await patch(other.id, { slug: `${SLUG_PREFIX}taken` });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      error: { code: "VALIDATION_ERROR", fields: { slug: expect.any(String) } },
    });
    const stored = await prisma.eventType.findUniqueOrThrow({
      where: { id: other.id },
    });
    expect(stored.slug).toBe(`${SLUG_PREFIX}other`);
  });
});

describe("DELETE /api/event-types/[id]", () => {
  function remove(id: string): Promise<Response> {
    return deleteEventType(
      new Request(`http://localhost/api/event-types/${id}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id }) },
    );
  }

  it("deletes an event type with no bookings, then answers 404", async () => {
    const created = await prisma.eventType.create({
      data: { ...fields(`${SLUG_PREFIX}gone`), hostId },
    });
    expect((await remove(created.id)).status).toBe(200);
    expect((await remove(created.id)).status).toBe(404);
  });

  it("refuses with 409 while a booking still points at it", async () => {
    const created = await prisma.eventType.create({
      data: { ...fields(`${SLUG_PREFIX}booked`), hostId },
    });
    const start = new Date("2031-01-06T10:00:00Z");
    const end = new Date("2031-01-06T10:30:00Z");
    const booking = await prisma.booking.create({
      data: {
        hostId,
        eventTypeId: created.id,
        inviteeName: "Ada",
        inviteeEmail: "ada@example.com",
        inviteeTimezone: "UTC",
        startUtc: start,
        endUtc: end,
        blockStartUtc: start,
        blockEndUtc: end,
        status: "cancelled",
        icsUid: `itest-et-${Date.now()}@bookline`,
      },
    });
    try {
      const res = await remove(created.id);
      expect(res.status).toBe(409);
      const body = (await res.json()) as { error: { message: string } };
      expect(body.error.message).toBe(
        "This event type has bookings. Deactivate it instead.",
      );
      expect(await prisma.eventType.count({ where: { id: created.id } })).toBe(
        1,
      );
    } finally {
      await prisma.booking.delete({ where: { id: booking.id } });
    }
  });

  it("answers concurrent deletes of one event type with a 200 and a 404", async () => {
    const created = await prisma.eventType.create({
      data: { ...fields(`${SLUG_PREFIX}twice`), hostId },
    });
    const statuses = (
      await Promise.all([remove(created.id), remove(created.id)])
    )
      .map((res) => res.status)
      .sort();
    expect(statuses).toEqual([200, 404]);
  });
});
