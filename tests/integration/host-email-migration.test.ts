import { readFileSync } from "node:fs";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";

// The migration is re-run here against rows that predate it. It is written to
// be safe to run more than once, so applying it again on a migrated database
// is harmless.
const MIGRATION_SQL = readFileSync(
  new URL(
    "../../prisma/migrations/20261208120000_lowercase_host_emails/migration.sql",
    import.meta.url,
  ),
  "utf8",
);

const PREFIX = "itest-email-migration";
const created: string[] = [];

async function createHost(email: string): Promise<string> {
  const host = await prisma.host.create({
    data: {
      email,
      passwordHash: "not-a-real-hash",
      name: "Migration Host",
      timezone: "UTC",
      feedToken: `${PREFIX}-${crypto.randomUUID()}`,
    },
  });
  created.push(host.id);
  return host.id;
}

async function emailOf(id: string): Promise<string> {
  const row = await prisma.host.findUniqueOrThrow({ where: { id } });
  return row.email;
}

afterEach(async () => {
  await prisma.host.deleteMany({ where: { id: { in: created.splice(0) } } });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("lowercase host emails migration", () => {
  it("lowercases and trims a stored email that has no case-only twin", async () => {
    const id = await createHost(" Itest-Email-Migration-One@Example.COM");

    await prisma.$executeRawUnsafe(MIGRATION_SQL);

    expect(await emailOf(id)).toBe("itest-email-migration-one@example.com");
  });

  it("leaves hosts that differ only by case unchanged", async () => {
    const upper = await createHost("Itest-Email-Migration-Two@example.com");
    const lower = await createHost("itest-email-migration-two@EXAMPLE.com");
    const solo = await createHost("Itest-Email-Migration-Three@example.com");

    await prisma.$executeRawUnsafe(MIGRATION_SQL);

    expect(await emailOf(upper)).toBe("Itest-Email-Migration-Two@example.com");
    expect(await emailOf(lower)).toBe("itest-email-migration-two@EXAMPLE.com");
    // A clash elsewhere does not hold back the hosts that have none.
    expect(await emailOf(solo)).toBe("itest-email-migration-three@example.com");
  });
});
