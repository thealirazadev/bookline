# API Contracts: bookline

This contract is agreed before any frontend or backend code is written. All endpoints are Next.js
route handlers under `/api`. Request/response bodies are JSON unless noted (`text/calendar` for the
feed). All instants are UTC ISO 8601 strings with a `Z` suffix; the client formats them for
display. Timezone parameters are IANA names and are validated server-side.

Auth levels:

- **public** - no auth.
- **token** - a signed manage token or the iCal feed token in the path.
- **host** - Auth.js session cookie required; unauthenticated requests get `401 UNAUTHORIZED`.

## Error format (single format, used everywhere)

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Please check the highlighted fields.",
    "fields": { "email": "Enter a valid email address." }
  }
}
```

- `code` is a stable machine string; `message` is friendly, human, and safe to show verbatim.
- `fields` appears only on `VALIDATION_ERROR`.
- Extra data for recovery (e.g. refreshed slots on `SLOT_TAKEN`) rides alongside `error` at the
  top level, never inside it.

| Code | HTTP | Meaning |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | Body/query/params failed validation; see `fields` |
| `UNAUTHORIZED` | 401 | Missing or invalid host session |
| `NOT_FOUND` | 404 | Unknown resource, unknown/invalid token (deliberately identical) |
| `TOKEN_INVALID` | 404 | Manage token malformed or signature mismatch |
| `SLOT_TAKEN` | 409 | Exclusion constraint rejected the booking; response carries `refreshedSlots` |
| `SLOT_UNAVAILABLE` | 422 | Instant fails engine rules (notice, horizon, outside windows) |
| `BOOKING_NOT_ACTIONABLE` | 410 | Booking already cancelled or in the past |
| `PAYLOAD_TOO_LARGE` | 413 | Request body over the route's size limit (see below) |
| `INTERNAL` | 500 | Anything unexpected; detail only in server logs |

Request bodies are read through a byte-counting reader (`lib/http/body.ts`), because App Router
route handlers have no built-in size limit. A declared `Content-Length` over the limit is refused
before reading, and a chunked body is abandoned as soon as it passes it. Limits sit well above the
largest valid payload: 256 KB for `POST /api/bookings`, 16 KB for the manage-link cancel and
reschedule routes, and 1 MB for signed-in host writes. An empty or malformed body is still answered
with a 400 `VALIDATION_ERROR`. Posts to Auth.js under `/api/auth/*` (sign-in, sign-out) are capped
at 16 KB the same way before Auth.js reads them.

## Public booking endpoints

### GET /api/availability - days with open slots (public)

Query: `eventType` (slug), `month` (`YYYY-MM`, visitor-local), `tz` (IANA).

```json
// 200
{
  "eventType": { "slug": "intro-call", "name": "Intro call", "durationMin": 30 },
  "month": "2026-08",
  "timezone": "America/Los_Angeles",
  "days": [
    { "date": "2026-08-03", "hasSlots": true },
    { "date": "2026-08-04", "hasSlots": false }
  ]
}
```

Days are visitor-local dates covering the requested month; days entirely before
`now + minNotice` or beyond `maxDaysAhead` are `false`. Unknown/inactive slug -> 404.

### GET /api/slots - slots for one day (public)

Query: `eventType` (slug), `date` (`YYYY-MM-DD`, visitor-local), `tz` (IANA).

```json
// 200
{
  "date": "2026-08-03",
  "timezone": "America/Los_Angeles",
  "slots": [
    { "startUtc": "2026-08-03T16:00:00Z", "endUtc": "2026-08-03T16:30:00Z" },
    { "startUtc": "2026-08-03T16:30:00Z", "endUtc": "2026-08-03T17:00:00Z" }
  ]
}
```

`slots` contains every open instant whose start falls on `date` in `tz`, already filtered by
notice, horizon, buffers, and existing bookings. Empty day -> `"slots": []` (200, not an error).

### POST /api/bookings - create a booking (public)

```json
// request
{
  "eventType": "intro-call",
  "startUtc": "2026-08-03T16:00:00Z",
  "name": "Dana Ortiz",
  "email": "dana@example.com",
  "timezone": "America/Los_Angeles",
  "answers": { "<questionId>": "Dana Ortiz", "<questionId>": "Video" }
}
```

`answers` (optional, v2) maps each event-type intake-question id to its answer. Required questions
must be present and non-empty, single-choice values must match an option, short-text is capped at
200 and long-text at 2000 characters; a violation returns 400 `VALIDATION_ERROR` with the offending
key as `answers.<questionId>` in `fields`. Answers are stored with the booking and appear on the
dashboard booking detail, the confirmation email, and the `.ics` DESCRIPTION.

```json
// 201
{
  "booking": {
    "id": "bk_01j9x7",
    "eventType": { "slug": "intro-call", "name": "Intro call" },
    "startUtc": "2026-08-03T16:00:00Z",
    "endUtc": "2026-08-03T16:30:00Z",
    "inviteeName": "Dana Ortiz",
    "inviteeTimezone": "America/Los_Angeles",
    "status": "confirmed"
  },
  "manageUrl": "https://app.example.com/manage/YmtfMDFqOXg3.k2v...",
  "emailStatus": "sent"
}
```

- `emailStatus` is `"sent"` or `"pending"` (SMTP refused at least one copy; the booking stands and
  the refused copy is retried in the background with backoff).
- Validation failure -> 400 `VALIDATION_ERROR` with `fields`.
- Instant no longer passes engine rules (stale list, notice window crossed) -> 422
  `SLOT_UNAVAILABLE`.
- Lost the race (exclusion constraint) -> 409:

```json
// 409
{
  "error": { "code": "SLOT_TAKEN", "message": "That time was just booked. Pick another slot." },
  "refreshedSlots": [
    { "startUtc": "2026-08-03T16:30:00Z", "endUtc": "2026-08-03T17:00:00Z" }
  ]
}
```

`refreshedSlots` covers the same visitor-local `date` as the attempted slot.

## Manage endpoints (token auth)

The token in the path is `base64url(bookingId) + "." + hmacSha256(bookingId, LINK_TOKEN_SECRET)`.
Malformed or mismatched -> 404 `TOKEN_INVALID`. Cancelled or past booking -> 410
`BOOKING_NOT_ACTIONABLE` (GET still returns the booking with its status so the page can explain).

### GET /api/manage/[token] - booking details for the manage page

```json
// 200
{
  "booking": {
    "id": "bk_01j9x7",
    "eventType": { "slug": "intro-call", "name": "Intro call", "durationMin": 30 },
    "startUtc": "2026-08-03T16:00:00Z",
    "endUtc": "2026-08-03T16:30:00Z",
    "inviteeName": "Dana Ortiz",
    "inviteeTimezone": "America/Los_Angeles",
    "status": "confirmed"
  },
  "actions": { "cancellable": true, "reschedulable": true }
}
```

### POST /api/manage/[token]/cancel

```json
// request
{ "reason": "Conflict came up" }          // reason optional, <= 500 chars
```

```json
// 200
{ "booking": { "id": "bk_01j9x7", "status": "cancelled" }, "emailStatus": "sent" }
```

Sets status `cancelled`, frees the slot, increments SEQUENCE, emails both sides METHOD:CANCEL.

### GET /api/manage/[token]/availability and GET /api/manage/[token]/slots

The reschedule picker's data. Same query and response as `GET /api/availability` (`month`, `tz`)
and `GET /api/slots` (`date`, `tz`), without `eventType` (the booking fixes it; the availability
response also omits the `eventType` object). The booking's own block, buffers included, is not
counted as busy, so the lists match what the reschedule below accepts: with buffers, the slots
right before and after the current time are offered here even though `/api/slots` hides them.
Works while the event type is deactivated, like the reschedule itself. Cancelled or past booking
-> 410 `BOOKING_NOT_ACTIONABLE`.

### POST /api/manage/[token]/reschedule

```json
// request
{ "startUtc": "2026-08-04T17:00:00Z", "timezone": "America/Los_Angeles" }
```

```json
// 200
{
  "booking": {
    "id": "bk_01j9x7",
    "startUtc": "2026-08-04T17:00:00Z",
    "endUtc": "2026-08-04T17:30:00Z",
    "status": "confirmed"
  },
  "emailStatus": "sent"
}
```

Re-runs the full engine validation and the constraint-guarded transaction. Same UID, SEQUENCE + 1,
both sides emailed an updated METHOD:REQUEST invite. Failure modes identical to
`POST /api/bookings` (400 / 422 / 409 with `refreshedSlots`). The booking's own previous slot does
not conflict with itself.

## iCal feed (token auth)

### GET /api/ical/[feedToken]

- `200` with `Content-Type: text/calendar; charset=utf-8` when `feedToken` matches the host row;
  anything else -> 404 (plain, no error body needed).
- Body: one `VCALENDAR` (`PRODID`, `VERSION:2.0`, `CALSCALE:GREGORIAN`, `X-WR-CALNAME` with the
  host name) containing a `VEVENT` per confirmed booking from 30 days past to the horizon: `UID`
  (= `icsUid`), `SEQUENCE`, `DTSTAMP`, `DTSTART`/`DTEND` in UTC, `SUMMARY` ("Intro call - Dana
  Ortiz"), `DESCRIPTION` (invitee email, manage note), `STATUS:CONFIRMED`.
- Cancelled bookings are omitted; subscribers drop their UIDs on refresh. No METHOD property (this
  is a published calendar, not an invite).

## Host endpoints (session auth)

Auth.js owns `/api/auth/*` (sign-in, sign-out, session). Everything below returns
401 `UNAUTHORIZED` without a valid session.

### Event types

- `GET /api/event-types` -> `{ "eventTypes": [ ... ] }` (all, including inactive).
- `POST /api/event-types` - create.

```json
// request
{
  "name": "Intro call",
  "slug": "intro-call",
  "description": "30 minutes to meet.",
  "durationMin": 30,
  "bufferBeforeMin": 0,
  "bufferAfterMin": 10,
  "minNoticeMin": 240,
  "maxDaysAhead": 30,
  "reminderLeadMin": 60,
  "active": true,
  "questions": [
    { "label": "Full name", "type": "short_text", "required": true, "options": [] },
    { "label": "Preferred format", "type": "single_choice", "required": true,
      "options": ["Video", "Phone"] }
  ]
}
```

```json
// 201
{ "eventType": { "id": "et_01h2k4", "slug": "intro-call", "questions": [ ... ], "...": "all fields above" } }
```

Timing fields are whole minutes (days for `maxDaysAhead`) within these bounds, else 400
`VALIDATION_ERROR` with the field named: `durationMin` 1-1440, `bufferBeforeMin` and
`bufferAfterMin` 0-1440, `minNoticeMin` 0-525600, `maxDaysAhead` 1-730, `reminderLeadMin`
0-10080 (0 disables reminders).

`questions` (optional, v2) is an ordered array of intake questions; display order is the array
index. `type` is `short_text | long_text | single_choice`; single choice needs >= 2 unique
`options` and other types must send an empty `options`. Max 25 questions. Field errors surface as
`questions.<index>.label` / `questions.<index>.options`.

- `PATCH /api/event-types/[id]` - partial update, same fields, same validation. Supplying
  `questions` replaces the whole set atomically; omitting it leaves the questions untouched. Edits
  never touch existing bookings' stored times, blocks, or answers.
- `DELETE /api/event-types/[id]` - 409 `VALIDATION_ERROR` if the type has any booking (deactivate
  instead); 200 `{ "deleted": true }` otherwise.
- Duplicate slug -> 400 `VALIDATION_ERROR` with `fields.slug`.

### Availability

- `GET /api/host/availability` -> current weekly rules.
- `PUT /api/host/availability` - replaces the full weekly rule set atomically:

```json
// request
{
  "rules": [
    { "weekday": 0, "startMinute": 540, "endMinute": 1020 },
    { "weekday": 4, "startMinute": 1320, "endMinute": 120 }
  ]
}
```

`weekday` 0 = Monday .. 6 = Sunday. `endMinute <= startMinute` = crosses midnight. Overlapping
windows on the same weekday -> 400 `VALIDATION_ERROR`. Response echoes the stored rules with ids.

- `GET /api/host/overrides`, `POST /api/host/overrides`
  (`{ "date": "2026-08-15", "windows": [{ "startMinute": 600, "endMinute": 840 }] }` - replaces
  that date's rows), `DELETE /api/host/overrides/[id]`.
- `GET /api/host/blackouts`, `POST /api/host/blackouts` (`{ "date": "2026-08-20" }`),
  `DELETE /api/host/blackouts/[id]`. Duplicate date -> 400.

### Calendar feed

- `POST /api/host/feed-token` - no body. Replaces the host's feed token with a new random 256-bit
  value and returns `{ "feedUrl": "https://.../api/ical/<new token>" }`. The old feed URL returns
  404 from that moment; subscribed calendars must be re-subscribed with the new URL. The settings
  page exposes this as "Reset feed URL" behind a confirmation.

### Host bookings

- Dashboard reads go through server components (`lib/queries/bookings.ts`), not a JSON route.
- `POST /api/host/bookings/[id]/cancel` - body `{ "reason": "..." }` (optional). Same behavior and
  response shape as the invitee cancel; `cancelledBy` recorded as `host`. Unknown id -> 404;
  already cancelled/past -> 410.
