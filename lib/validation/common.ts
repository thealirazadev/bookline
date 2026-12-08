import { DateTime, IANAZone } from "luxon";
import { z } from "zod";

/** Probe a timezone string against the platform IANA data via Luxon. */
export function isValidTimezone(timezone: string): boolean {
  return IANAZone.isValidZone(timezone);
}

export const timezoneSchema = z
  .string()
  .refine(isValidTimezone, { message: "Enter a valid timezone." });

/**
 * The stored form of a host email: trimmed and lowercased, so sign-in does not
 * depend on how the address was capitalised when it was typed.
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export const slugSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { message: "Enter a valid event type." });

// The patterns fix the shape; the parse rejects days and months that do not
// exist (2026-02-30, 2026-13), which the patterns alone let through.
const DATE_MESSAGE = "Enter a valid date (YYYY-MM-DD).";
export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { message: DATE_MESSAGE })
  .refine((value) => DateTime.fromFormat(value, "yyyy-MM-dd").isValid, {
    message: DATE_MESSAGE,
  });

const MONTH_MESSAGE = "Enter a valid month (YYYY-MM).";
export const monthSchema = z
  .string()
  .regex(/^\d{4}-\d{2}$/, { message: MONTH_MESSAGE })
  .refine((value) => DateTime.fromFormat(value, "yyyy-MM").isValid, {
    message: MONTH_MESSAGE,
  });

export const isoInstantSchema = z
  .string()
  .datetime({ message: "Enter a valid time." });

/** Reduce a Zod error to one message per field, for the API error `fields`. */
export function zodToFields(error: z.ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "_";
    if (!fields[key]) fields[key] = issue.message;
  }
  return fields;
}
