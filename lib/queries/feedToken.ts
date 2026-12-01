import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";

/** A fresh 256-bit feed token, the same shape the seed creates. */
export function newFeedToken(): string {
  return randomBytes(32).toString("hex");
}

/** Absolute iCal feed URL for a host's token. */
export function feedUrl(baseUrl: string, feedToken: string): string {
  return `${baseUrl.replace(/\/$/, "")}/api/ical/${feedToken}`;
}

/**
 * Replace the host's iCal feed token. The old URL stops resolving at once, so
 * a leaked feed can be revoked; subscribed calendars must be re-pointed at the
 * returned token.
 */
export async function rotateFeedToken(hostId: string): Promise<string> {
  const feedToken = newFeedToken();
  await prisma.host.update({ where: { id: hostId }, data: { feedToken } });
  return feedToken;
}
