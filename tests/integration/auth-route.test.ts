import bcrypt from "bcryptjs";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET, POST } from "@/app/api/auth/[...nextauth]/route";
import { prisma } from "@/lib/db";
import { AUTH_BODY_LIMIT } from "@/lib/http/body";
import { loginThrottle } from "@/lib/login-throttle";

// The Auth.js POST route is reachable without a session, so it reads at most
// AUTH_BODY_LIMIT bytes before handing the request to Auth.js.

const EMAIL = "itest-auth-route-host@example.com";
const PASSWORD = "correct-horse-battery";
const BASE = "http://localhost:3000/api/auth";

beforeAll(async () => {
  const passwordHash = await bcrypt.hash(PASSWORD, 10);
  await prisma.host.upsert({
    where: { email: EMAIL },
    update: { passwordHash },
    create: {
      email: EMAIL,
      passwordHash,
      name: "Auth Route Host",
      timezone: "UTC",
      feedToken: `itest-auth-route-${Date.now()}`,
    },
  });
});

beforeEach(() => {
  loginThrottle.clear();
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function csrf(): Promise<{ token: string; cookie: string }> {
  const response = await GET(new NextRequest(`${BASE}/csrf`));
  const { csrfToken } = (await response.json()) as { csrfToken: string };
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  return { token: csrfToken, cookie };
}

function signIn(form: Record<string, string>, cookie: string): NextRequest {
  return new NextRequest(`${BASE}/callback/credentials`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie,
    },
    body: new URLSearchParams(form).toString(),
  });
}

function sessionCookieSet(response: Response): boolean {
  return response.headers
    .getSetCookie()
    .some((value) => value.startsWith("authjs.session-token="));
}

describe("POST /api/auth/[...nextauth]", () => {
  it("still signs a host in through the capped body", async () => {
    const { token, cookie } = await csrf();
    const response = await POST(
      signIn({ csrfToken: token, email: EMAIL, password: PASSWORD }, cookie),
    );
    expect(sessionCookieSet(response)).toBe(true);
  });

  it("does not sign in with a wrong password", async () => {
    const { token, cookie } = await csrf();
    const response = await POST(
      signIn({ csrfToken: token, email: EMAIL, password: "wrong" }, cookie),
    );
    expect(sessionCookieSet(response)).toBe(false);
  });

  it("refuses a body over the cap with 413 before Auth.js reads it", async () => {
    const { token, cookie } = await csrf();
    const response = await POST(
      signIn(
        {
          csrfToken: token,
          email: EMAIL,
          password: "p".repeat(AUTH_BODY_LIMIT + 1),
        },
        cookie,
      ),
    );
    expect(response.status).toBe(413);
    expect(sessionCookieSet(response)).toBe(false);
  });

  it("stops reading a chunked body once it passes the cap", async () => {
    let pulls = 0;
    const chunk = new TextEncoder().encode("a".repeat(1024));
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls > 10_000) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const init = {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      duplex: "half" as const,
    };
    const response = await POST(
      new NextRequest(`${BASE}/callback/credentials`, init),
    );
    expect(response.status).toBe(413);
    expect(pulls).toBeLessThan(40);
  });
});
