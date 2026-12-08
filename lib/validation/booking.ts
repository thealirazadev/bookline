import { z } from "zod";
import {
  dateSchema,
  isoInstantSchema,
  monthSchema,
  slugSchema,
  timezoneSchema,
} from "./common";
import { LONG_TEXT_MAX, MAX_QUESTIONS } from "./eventType";

export const availabilityQuerySchema = z.object({
  eventType: slugSchema,
  month: monthSchema,
  tz: timezoneSchema,
});

export const slotsQuerySchema = z.object({
  eventType: slugSchema,
  date: dateSchema,
  tz: timezoneSchema,
});

/** GET /api/manage/[token]/availability: the booking fixes the event type. */
export const manageAvailabilityQuerySchema = availabilityQuerySchema.omit({
  eventType: true,
});

/** GET /api/manage/[token]/slots: the booking fixes the event type. */
export const manageSlotsQuerySchema = slotsQuerySchema.omit({
  eventType: true,
});

export const createBookingSchema = z.object({
  eventType: slugSchema,
  startUtc: isoInstantSchema,
  name: z.string().trim().min(1, { message: "Enter your name." }).max(200),
  email: z
    .string()
    .trim()
    .email({ message: "Enter a valid email address." })
    .max(320),
  timezone: timezoneSchema,
  // Answers keyed by intake-question id. The wire ceiling is the longest
  // allowed answer; per-question rules (required, choice, exact cap) run in
  // createBooking against the event type's questions. An event type has at
  // most MAX_QUESTIONS questions, so more keys than that can only be junk.
  answers: z
    .record(z.string().max(64), z.string().max(LONG_TEXT_MAX))
    .refine((answers) => Object.keys(answers).length <= MAX_QUESTIONS, {
      message: `Send at most ${MAX_QUESTIONS} answers.`,
    })
    .optional(),
});

export const rescheduleSchema = z.object({
  startUtc: isoInstantSchema,
  timezone: timezoneSchema,
});

export const cancelSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export type CreateBookingInput = z.infer<typeof createBookingSchema>;
export type RescheduleInput = z.infer<typeof rescheduleSchema>;
export type CancelInput = z.infer<typeof cancelSchema>;
