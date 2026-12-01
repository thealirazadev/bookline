import bcrypt from "bcryptjs";
import { prisma } from "@/lib/db";
import { logger, redactEmail } from "@/lib/logger";
import { loginThrottle, throttleKey } from "@/lib/login-throttle";

export interface AuthedHost {
  id: string;
  email: string;
  name: string;
}

// A valid bcrypt hash (cost 10) of a random value nobody knows. Comparing
// against it when the email is unknown makes that path cost the same as a
// wrong password, so response time does not reveal whether an email exists.
const DUMMY_HASH =
  "$2b$10$l6mbTjZrMTyGpdLuIv6X/OwAG841Hft5cByBAgls2hurOrf75XzyW";

/**
 * Verify host login credentials against the stored bcrypt hash. Returns the
 * host identity on success, null on any failure (unknown email, wrong
 * password, or too many recent failures for this email) so callers surface
 * one generic message.
 */
export async function verifyHostCredentials(
  email: string,
  password: string,
  now: number = Date.now(),
): Promise<AuthedHost | null> {
  const key = throttleKey(email);
  if (loginThrottle.isBlocked(key, now)) {
    // Refuse without touching bcrypt, even for the right password; otherwise
    // the limit would not bound guessing at all.
    logger.warn({ event: "auth.login_throttled", to: redactEmail(email) });
    return null;
  }

  const host = await prisma.host.findUnique({ where: { email } });
  const valid = await bcrypt.compare(
    password,
    host?.passwordHash ?? DUMMY_HASH,
  );
  if (!host || !valid) {
    loginThrottle.recordFailure(key, now);
    logger.warn({ event: "auth.login_failed", to: redactEmail(email) });
    return null;
  }

  loginThrottle.reset(key);
  return { id: host.id, email: host.email, name: host.name };
}
