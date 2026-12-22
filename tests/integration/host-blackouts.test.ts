import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { DELETE as deleteBlackout } from "@/app/api/host/blackouts/[id]/route";
import { POST as createBlackout } from "@/app/api/host/blackouts/route";
import { DELETE as deleteOverride } from "@/app/api/host/overrides/[id]/route";
import { prisma } from "@/lib/db";
import { getSessionHost } from "@/lib/queries/host";

// Host routes read the signed-in host through getSessionHost; stand in for the
// session so the handlers run against the real database.
vi.mock("@/lib/queries/host", () => ({ getSessionHost: vi.fn() }));

const HOST_EMAIL = "itest-host-blackouts@example.com";
const OTHER_EMAIL = "itest-host-blackouts-other@example.com";
const DATE = "2031-05-14";

type SessionHost = Awaited<ReturnType<typeof getSessionHost>>;
let host: NonNullable<SessionHost>;
let other: NonNullable<SessionHost>;

async function upsertHost(email: string, name: string) {
  return prisma.host.upsert({
    where: { email },
    update: {},
    create: {
      email,
      passwordHash: "not-a-real-hash",
      name,
      timezone: "UTC",
      feedToken: `itest-${name}-${Date.now()}`,
    },
  });
}

function postBlackout(date: string): Promise<Response> {
  return createBlackout(
    new Request("http://localhost/api/host/blackouts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ date }),
    }),
  );
}

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

beforeAll(async () => {
  host = await upsertHost(HOST_EMAIL, "blackouts-host");
  other = await upsertHost(OTHER_EMAIL, "blackouts-other");
});

beforeEach(async () => {
  vi.mocked(getSessionHost).mockResolvedValue(host);
  await prisma.blackoutDate.deleteMany({
    where: { hostId: { in: [host.id, other.id] } },
  });
  await prisma.dateOverride.deleteMany({
    where: { hostId: { in: [host.id, other.id] } },
  });
});

afterAll(async () => {
  await prisma.blackoutDate.deleteMany({
    where: { hostId: { in: [host.id, other.id] } },
  });
  await prisma.dateOverride.deleteMany({
    where: { hostId: { in: [host.id, other.id] } },
  });
  await prisma.$disconnect();
});

describe("POST /api/host/blackouts", () => {
  it("answers a double submit of the same date with one field error", async () => {
    const responses = await Promise.all([
      postBlackout(DATE),
      postBlackout(DATE),
      postBlackout(DATE),
    ]);
    const statuses = responses.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 400, 400]);

    for (const response of responses.filter((r) => r.status === 400)) {
      const body = (await response.json()) as {
        error: { code: string; fields: Record<string, string> };
      };
      expect(body.error.code).toBe("VALIDATION_ERROR");
      expect(body.error.fields.date).toBe("That date is already blacked out.");
    }
    expect(
      await prisma.blackoutDate.count({ where: { hostId: host.id } }),
    ).toBe(1);
  });

  it("refuses a date that is already blacked out", async () => {
    expect((await postBlackout(DATE)).status).toBe(200);
    expect((await postBlackout(DATE)).status).toBe(400);
  });
});

describe("DELETE /api/host/blackouts/[id] and /api/host/overrides/[id]", () => {
  it("deletes the host's own blackout once, then answers 404", async () => {
    const row = await prisma.blackoutDate.create({
      data: { hostId: host.id, date: DATE },
    });
    const first = await deleteBlackout(
      new Request("http://localhost"),
      params(row.id),
    );
    expect(first.status).toBe(200);
    const again = await deleteBlackout(
      new Request("http://localhost"),
      params(row.id),
    );
    expect(again.status).toBe(404);
  });

  it("answers concurrent deletes of one override with a 200 and a 404", async () => {
    const row = await prisma.dateOverride.create({
      data: { hostId: host.id, date: DATE, startMinute: 540, endMinute: 600 },
    });
    const statuses = (
      await Promise.all([
        deleteOverride(new Request("http://localhost"), params(row.id)),
        deleteOverride(new Request("http://localhost"), params(row.id)),
      ])
    )
      .map((r) => r.status)
      .sort();
    expect(statuses).toEqual([200, 404]);
  });

  it("leaves another host's rows alone", async () => {
    const blackout = await prisma.blackoutDate.create({
      data: { hostId: other.id, date: DATE },
    });
    const override = await prisma.dateOverride.create({
      data: { hostId: other.id, date: DATE, startMinute: 540, endMinute: 600 },
    });
    expect(
      (
        await deleteBlackout(
          new Request("http://localhost"),
          params(blackout.id),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await deleteOverride(
          new Request("http://localhost"),
          params(override.id),
        )
      ).status,
    ).toBe(404);
    expect(
      await prisma.blackoutDate.count({ where: { id: blackout.id } }),
    ).toBe(1);
    expect(
      await prisma.dateOverride.count({ where: { id: override.id } }),
    ).toBe(1);
  });
});
