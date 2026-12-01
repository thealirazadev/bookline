import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { handleRouteError, unauthorized } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { feedUrl, rotateFeedToken } from "@/lib/queries/feedToken";
import { getSessionHost } from "@/lib/queries/host";

/** Replace the host's iCal feed token, revoking the old feed URL. */
export async function POST(): Promise<NextResponse> {
  try {
    const host = await getSessionHost();
    if (!host) throw unauthorized();

    const feedToken = await rotateFeedToken(host.id);
    // The token itself is a credential; log only that it changed.
    logger.info({ event: "host.feed_token_rotated" });

    return NextResponse.json({
      feedUrl: feedUrl(env.APP_BASE_URL, feedToken),
    });
  } catch (error) {
    return handleRouteError(error, "api.host.feed-token.rotate");
  }
}
