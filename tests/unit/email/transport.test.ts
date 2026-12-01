import { createServer, type Server, type Socket } from "node:net";
import nodemailer from "nodemailer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { smtpTransportOptions, type SmtpConfig } from "@/lib/email/transport";

const BASE: SmtpConfig = {
  SMTP_HOST: "127.0.0.1",
  SMTP_PORT: 1025,
  SMTP_USER: "",
  SMTP_PASS: "",
  SMTP_SECURE: undefined,
  SMTP_TIMEOUT_MS: 10_000,
};

describe("smtpTransportOptions", () => {
  it("bounds connect, greeting and socket inactivity by one timeout", () => {
    const options = smtpTransportOptions({ ...BASE, SMTP_TIMEOUT_MS: 4_000 });
    expect(options.connectionTimeout).toBe(4_000);
    expect(options.greetingTimeout).toBe(4_000);
    expect(options.socketTimeout).toBe(4_000);
  });

  it("leaves secure unset so Nodemailer uses implicit TLS on 465", () => {
    const options = smtpTransportOptions({ ...BASE, SMTP_PORT: 465 });
    expect("secure" in options).toBe(false);
  });

  it("passes an explicit secure flag through", () => {
    expect(smtpTransportOptions({ ...BASE, SMTP_SECURE: true }).secure).toBe(
      true,
    );
    expect(smtpTransportOptions({ ...BASE, SMTP_SECURE: false }).secure).toBe(
      false,
    );
  });

  it("sends credentials only when a user is configured", () => {
    expect(smtpTransportOptions(BASE).auth).toBeUndefined();
    expect(
      smtpTransportOptions({ ...BASE, SMTP_USER: "u", SMTP_PASS: "p" }).auth,
    ).toEqual({ user: "u", pass: "p" });
  });
});

describe("stalled relay", () => {
  let server: Server | undefined;
  const sockets: Socket[] = [];

  afterEach(async () => {
    for (const socket of sockets) socket.destroy();
    sockets.length = 0;
    await new Promise<void>((resolve) =>
      server ? server.close(() => resolve()) : resolve(),
    );
    server = undefined;
  });

  it("gives up within the configured timeout instead of hanging", async () => {
    // Accept the TCP connection and never send the 220 greeting: the shape of
    // a black-holed or overloaded relay.
    server = createServer((socket) => {
      sockets.push(socket);
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");

    const transport = nodemailer.createTransport(
      smtpTransportOptions({
        ...BASE,
        SMTP_PORT: address.port,
        SMTP_TIMEOUT_MS: 300,
      }),
    );

    const started = Date.now();
    await expect(
      transport.sendMail({
        from: "bookings@example.com",
        to: "invitee@example.com",
        subject: "x",
        text: "x",
      }),
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("SMTP env parsing", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function loadEnv(extra: Record<string, string>) {
    vi.resetModules();
    vi.stubEnv("DATABASE_URL", "postgresql://u:p@localhost:5432/db");
    vi.stubEnv("AUTH_SECRET", "a");
    vi.stubEnv("LINK_TOKEN_SECRET", "b");
    vi.stubEnv("APP_BASE_URL", "http://localhost:3000");
    vi.stubEnv("SMTP_HOST", "localhost");
    vi.stubEnv("SMTP_PORT", "1025");
    vi.stubEnv("MAIL_FROM", "Bookline <bookings@example.com>");
    for (const [key, value] of Object.entries(extra)) vi.stubEnv(key, value);
    return (await import("@/lib/env")).env;
  }

  it("defaults to a 10 second timeout and an unset secure flag", async () => {
    const env = await loadEnv({ SMTP_SECURE: "", SMTP_TIMEOUT_MS: "" });
    expect(env.SMTP_TIMEOUT_MS).toBe(10_000);
    expect(env.SMTP_SECURE).toBeUndefined();
  });

  it("parses explicit values", async () => {
    const env = await loadEnv({ SMTP_SECURE: "true", SMTP_TIMEOUT_MS: "2500" });
    expect(env.SMTP_SECURE).toBe(true);
    expect(env.SMTP_TIMEOUT_MS).toBe(2500);
  });

  it("rejects a non-boolean secure flag", async () => {
    await expect(loadEnv({ SMTP_SECURE: "yes" })).rejects.toThrow(
      /SMTP_SECURE/,
    );
  });
});
