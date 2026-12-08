import { z } from "zod";
import { slugSchema } from "./common";

export const QUESTION_TYPES = [
  "short_text",
  "long_text",
  "single_choice",
] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

// Length caps for stored answers, enforced again server-side per question type.
export const SHORT_TEXT_MAX = 200;
export const LONG_TEXT_MAX = 2000;

export const MAX_QUESTIONS = 25;
export const MAX_CHOICE_OPTIONS = 20;

export const intakeQuestionInputSchema = z
  .object({
    label: z
      .string()
      .trim()
      .min(1, { message: "Enter a question." })
      .max(SHORT_TEXT_MAX),
    type: z.enum(QUESTION_TYPES, { message: "Pick a question type." }),
    required: z.boolean().default(false),
    options: z
      .array(z.string().trim().min(1).max(SHORT_TEXT_MAX))
      .max(MAX_CHOICE_OPTIONS)
      .default([]),
  })
  .superRefine((question, ctx) => {
    if (question.type === "single_choice") {
      if (question.options.length < 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["options"],
          message: "Add at least two options.",
        });
      }
      const unique = new Set(question.options);
      if (unique.size !== question.options.length) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["options"],
          message: "Options must be unique.",
        });
      }
    } else if (question.options.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["options"],
        message: "Options apply to single choice only.",
      });
    }
  });

export const questionsSchema = z
  .array(intakeQuestionInputSchema)
  .max(MAX_QUESTIONS);

export type IntakeQuestionInput = z.infer<typeof intakeQuestionInputSchema>;

// Upper bounds on an event type's timing fields. Past these the values stop
// making sense for a booking page, and large enough ones overflow the integer
// columns or the slot engine's date maths; rejecting them here turns that into
// a field error instead of a 500.
export const EVENT_TYPE_LIMITS = {
  durationMin: 24 * 60,
  bufferBeforeMin: 24 * 60,
  bufferAfterMin: 24 * 60,
  minNoticeMin: 365 * 24 * 60,
  maxDaysAhead: 730,
  reminderLeadMin: 7 * 24 * 60,
} as const;

// Shared field rules. Defaults are applied only on create: a PATCH that omits a
// field must leave it untouched, so the patch schema is built from these
// default-free rules rather than from the create schema.
const eventTypeFields = {
  name: z.string().trim().min(1, { message: "Enter a name." }).max(200),
  slug: slugSchema,
  description: z.string().trim().max(2000),
  durationMin: z
    .number()
    .int()
    .positive({ message: "Duration must be greater than 0." })
    .max(EVENT_TYPE_LIMITS.durationMin, {
      message: "Duration can be at most 24 hours (1440 minutes).",
    }),
  bufferBeforeMin: z
    .number()
    .int()
    .min(0, { message: "Buffer cannot be negative." })
    .max(EVENT_TYPE_LIMITS.bufferBeforeMin, {
      message: "Buffer can be at most 24 hours (1440 minutes).",
    }),
  bufferAfterMin: z
    .number()
    .int()
    .min(0, { message: "Buffer cannot be negative." })
    .max(EVENT_TYPE_LIMITS.bufferAfterMin, {
      message: "Buffer can be at most 24 hours (1440 minutes).",
    }),
  minNoticeMin: z
    .number()
    .int()
    .min(0, { message: "Minimum notice cannot be negative." })
    .max(EVENT_TYPE_LIMITS.minNoticeMin, {
      message: "Minimum notice can be at most 365 days (525600 minutes).",
    }),
  maxDaysAhead: z
    .number()
    .int()
    .min(1, { message: "Max days ahead must be at least 1." })
    .max(EVENT_TYPE_LIMITS.maxDaysAhead, {
      message: "Max days ahead can be at most 730.",
    }),
  reminderLeadMin: z
    .number()
    .int()
    .min(0, { message: "Reminder lead cannot be negative." })
    .max(EVENT_TYPE_LIMITS.reminderLeadMin, {
      message: "Reminder lead can be at most 7 days (10080 minutes).",
    }),
  active: z.boolean(),
  questions: questionsSchema.optional(),
};

export const eventTypeCreateSchema = z.object({
  ...eventTypeFields,
  description: eventTypeFields.description.default(""),
  active: eventTypeFields.active.default(true),
});

export const eventTypePatchSchema = z.object(eventTypeFields).partial();

export type EventTypeCreateInput = z.infer<typeof eventTypeCreateSchema>;
export type EventTypePatchInput = z.infer<typeof eventTypePatchSchema>;
