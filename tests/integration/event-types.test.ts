import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH as updateEventType } from "@/app/api/event-types/[id]/route";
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

beforeEach(clean);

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
