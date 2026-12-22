# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
aims to follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html). No versioned release has
been tagged yet; everything below is the current, unreleased state of `main`.

## [Unreleased]

### Added

- Timezone-correct slot engine (`lib/slots/`): weekly availability rules stored as host-local
  minutes-of-day, projected to UTC instants and rendered in the visitor's timezone. Handles DST
  spring-forward (skipped hour yields no slot), fall-back (each wall time once), and
  midnight-crossing windows, with minimum notice, maximum-days-ahead horizon, buffers, per-date
  overrides, and blackout dates.
- Concurrency-safe booking flow: bookings are written inside a transaction where a PostgreSQL
  `btree_gist` exclusion constraint (`booking_no_overlap`) is the authority. Simultaneous bookings
  for the same slot resolve to exactly one winner; the loser gets a friendly `SLOT_TAKEN` response
  with refreshed slots.
- Calendar interop: a hand-rolled RFC 5545 writer (`lib/ics/`) producing confirmation invites
  (`METHOD:REQUEST`) with a stable UID, incrementing SEQUENCE across reschedules, and
  `METHOD:CANCEL` on cancellation; plus a per-host tokenized read-only iCal feed of confirmed
  bookings.
- Public booking page: month grid with per-day availability, a slot list, browser timezone
  auto-detection with a manual override, and a booking form. The month grid is an ARIA grid with
  roving tabindex and full keyboard navigation.
- Cancel and reschedule via stateless HMAC-signed manage links, with no visitor account; tampered
  tokens return a friendly invalid-link page.
- Host area: Auth.js credentials login for a single seeded host, a dashboard of upcoming and past
  bookings with host-initiated cancel, event type CRUD, and an availability editor (weekly rules,
  per-date overrides, blackout dates) with server-side overlap rejection.
- Reminder emails: an atomic claim-then-send job delivers exactly one reminder per booking at the
  configured lead time, idempotent under a double-fire, runnable in-process or via external cron.
- Structured JSON logging, a single API error-response format, and server-side Zod validation on
  every route.
- Repository tooling: CI (GitHub Actions) running typecheck, lint, unit, integration, and build
  against a `postgres:16` service container; Dependabot; MIT license; and a security policy.

### Changed

- Host sign-in ignores the case of the email and any spaces around it, and host emails are stored
  lowercased. Migration `20261208120000_lowercase_host_emails` lowercases existing host emails. If
  two hosts' emails differ only by case, the migration leaves both rows unchanged and prints a
  `WARNING` naming their host ids; each of them can still sign in with the email spelled exactly as
  stored. To find such rows later:
  `SELECT lower(btrim(email)), array_agg(id) FROM "Host" GROUP BY 1 HAVING count(*) > 1;`
- Event type timing fields have upper limits: duration and each buffer at most 1440 minutes,
  minimum notice at most 525600 minutes (365 days), max days ahead at most 730, and reminder lead
  at most 10080 minutes (7 days). Larger values are refused with a field error (they used to fail
  as a 500 once they overflowed). Existing event types above a limit keep working, but saving one
  from the edit form asks for a value within the limit.
- No reminder is sent for a booking made inside its reminder window (for example booked 30 minutes
  ahead with a 60-minute lead); the confirmation email just went out. Bookings made before the
  window opened are reminded as before.
- The dashboard's past bookings are paged, 25 per page, newest first, with Newer and Older links
  (`/dashboard?past=2`); upcoming bookings still show in full.
- `docker compose` publishes Postgres (5432) and Mailpit (1025, 8025) on 127.0.0.1 only, so the
  dev database with its public password and the open mailbox are not reachable from the network.
- A cancellation that races a reschedule of the same booking emails the time the booking was moved
  to, not the time it had when the cancel started.
- The Prisma CLI's `mysql2` (used only by Prisma Studio for MySQL) is overridden to a release
  without the published advisory, and the test tooling's vite, parse5 and semver are refreshed to
  patched releases.
- The booking and reschedule pickers show only the newest answer for the chosen day and month; a
  slow, older answer could list another day's times under the selected date. The reschedule picker
  also stops loading when a request fails instead of spinning forever.
- Sign-in and sign-out posts to Auth.js are capped at 16 KB before Auth.js reads them.
- Adding a blackout twice, deleting a blackout, override or event type twice, or deleting an event
  type that just got a booking answers 400, 404 or 409 instead of a 500.
- Availability requests load only the overrides and blackouts inside the days they can offer,
  not a host's whole history.

[Unreleased]: https://github.com/thealirazadev/bookline/commits/main
