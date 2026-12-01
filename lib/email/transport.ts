import type SMTPTransport from "nodemailer/lib/smtp-transport";
import type { Env } from "@/lib/env";

export type SmtpConfig = Pick<
  Env,
  | "SMTP_HOST"
  | "SMTP_PORT"
  | "SMTP_USER"
  | "SMTP_PASS"
  | "SMTP_SECURE"
  | "SMTP_TIMEOUT_MS"
>;

/**
 * Nodemailer SMTP options for the configured relay.
 *
 * Every send runs inside a request (booking, cancel, reschedule) or the
 * reminder tick, so the transport must fail fast. Nodemailer's own defaults
 * allow 2 minutes to connect, 30 seconds for the greeting and 10 minutes of
 * socket inactivity; a relay that accepts the TCP connection and then stalls
 * would hold the booking response (and block every later reminder tick) for
 * that long. One bound applies to all three phases instead.
 *
 * `secure` is passed through only when SMTP_SECURE is set. Leaving it
 * undefined lets Nodemailer use implicit TLS on port 465 and STARTTLS
 * elsewhere; forcing `false` would make a 465 relay wait for a plaintext
 * greeting that never comes.
 */
export function smtpTransportOptions(
  config: SmtpConfig,
): SMTPTransport.Options {
  return {
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    ...(config.SMTP_SECURE === undefined ? {} : { secure: config.SMTP_SECURE }),
    auth: config.SMTP_USER
      ? { user: config.SMTP_USER, pass: config.SMTP_PASS }
      : undefined,
    connectionTimeout: config.SMTP_TIMEOUT_MS,
    greetingTimeout: config.SMTP_TIMEOUT_MS,
    socketTimeout: config.SMTP_TIMEOUT_MS,
  };
}
