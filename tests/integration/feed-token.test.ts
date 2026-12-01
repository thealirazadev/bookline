import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET } from "@/app/api/ical/[feedToken]/route";
import { prisma } from "@/lib/db";
import { feedUrl, rotateFeedToken } from "@/lib/queries/feedToken";

const HOST_EMAIL = "itest-feed-token-host@example.com";
let hostId: string;
let originalToken: string;

beforeAll(async () => {
  const host = await prisma.host.upsert({
    where: { email: HOST_EMAIL },
    update: { feedToken: `itest-feed-${Date.now()}` },
    create: {
      email: HOST_EMAIL,
      passwordHash: "not-a-real-hash",
      name: "Feed Host",
      timezone: "UTC",
      feedToken: `itest-feed-${Date.now()}`,
    },
  });
  hostId = host.id;
  originalToken = host.feedToken;
});

afterAll(async () => {
  await prisma.$disconnect();
});

function fetchFeed(token: string): Promise<Response> {
  return GET(new Request(`http://localhost/api/ical/${token}`), {
    params: Promise.resolve({ feedToken: token }),
  });
}

describe("feed token rotation", () => {
  it("revokes the old feed URL and serves the new one", async () => {
    expect((await fetchFeed(originalToken)).status).toBe(200);

    const rotated = await rotateFeedToken(hostId);

    expect(rotated).not.toBe(originalToken);
    expect(rotated).toMatch(/^[0-9a-f]{64}$/);
    expect((await fetchFeed(originalToken)).status).toBe(404);

    const response = await fetchFeed(rotated);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("BEGIN:VCALENDAR");
  });

  it("issues a different token on every rotation", async () => {
    const first = await rotateFeedToken(hostId);
    const second = await rotateFeedToken(hostId);
    expect(second).not.toBe(first);
    const row = await prisma.host.findUniqueOrThrow({ where: { id: hostId } });
    expect(row.feedToken).toBe(second);
  });

  it("builds the absolute feed URL without a doubled slash", () => {
    expect(feedUrl("https://book.example.com/", "abc")).toBe(
      "https://book.example.com/api/ical/abc",
    );
  });
});
