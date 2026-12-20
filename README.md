# bookline

[![CI](https://github.com/thealirazadev/bookline/actions/workflows/ci.yml/badge.svg)](https://github.com/thealirazadev/bookline/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

An appointment booking app for a single host (freelancer, consultant, barber). The host defines
event types (duration, buffers, notice rules) and weekly availability with date overrides, then
shares a public booking page. Visitors see open slots in their own timezone, book with name and
email, and both sides get confirmation emails with a calendar invite; cancel and reschedule work
through signed links, and an iCal feed lets external calendars subscribe. Hosts can also attach
custom intake questions to an event type, collected on the booking form and carried into the
booking record, the confirmation email, and the calendar invite.

Status: in development

## Screenshots

The public booking page renders the host's availability in the visitor's own timezone. Here the
host works 09:00-17:00 in Europe/Berlin; a visitor in that zone sees a 9-to-5 grid, and a visitor
in America/New_York sees the identical availability shifted to 03:00-10:30.

| Public booking page (visitor in host's zone) | Same availability for a New York visitor |
| --- | --- |
| ![Public booking page: the 30 minute intro call, a July month grid, and 30-minute slots from 9:00 AM listed in Europe/Berlin](docs/images/booking-page-light.png) | ![The same booking page detected as America/New York, showing the host's Berlin availability as slots from 3:00 AM to 10:30 AM](docs/images/booking-timezone-new-york.png) |

| Booking confirmation | Host dashboard |
| --- | --- |
| ![Confirmation panel reading "You're booked" for a 60 minute consultation on Thursday, July 30 at 2:00 PM, with a cancel-or-reschedule link](docs/images/booking-confirmation.png) | ![Host dashboard listing upcoming confirmed bookings by date, event type and invitee, with times shown in Europe/Berlin](docs/images/dashboard-light.png) |

The booking page and dashboard also render in dark mode
([booking page](docs/images/booking-page-dark.png), [dashboard](docs/images/dashboard-dark.png)).

Screenshots are genuine captures of the running app against a seeded demo database. Reproduce them
with `scripts/demo-seed.ts` (seed a host, two event types, availability and bookings) and
`scripts/capture-screenshots.ts` (drive the real flows with Playwright).

## Stack

- Next.js 16 (App Router) + TypeScript
- PostgreSQL + Prisma (migrations, exclusion constraint for double-booking prevention)
- Luxon for timezone and DST-correct slot math
- Auth.js (next-auth) credentials login for the single host account
- Nodemailer over SMTP (Mailpit as the dev mailbox), hand-rolled RFC 5545 .ics writer
- Tailwind CSS, Vitest + Playwright, ESLint + Prettier

See `docs/` for the architecture, design, API contracts, testing strategy, and design decisions
(`docs/decisions.md`).

## Design decisions

The trade-offs the correctness of this app hangs on, and the alternatives that were rejected. Full
rationale lives in `docs/architecture.md` and `docs/decisions.md`.

- **All instants stored in UTC; availability rules stored in the host's IANA timezone.** Bookings
  are `timestamptz` in UTC; weekly rules, overrides, and blackouts are minutes-of-day integers
  interpreted in the host's zone and projected to UTC per date. Storing wall-clock times would make
  every query DST-ambiguous; storing only UTC would lose the host's intent ("I work 9-5 local") the
  moment their offset changes. Keeping both, with UTC as the single source of truth, is what makes
  the slot math correct across transitions.
- **Fall-back DST policy: the repeated hour is offered once, at the earlier offset.** When the clocks
  go back, a wall-clock hour occurs twice. Luxon resolves an ambiguous local time to the earlier
  offset, so each wall time yields exactly one slot and the engine emits no duplicate instants. The
  extra real hour has no distinct wall-clock label and is deliberately not bookable. (Spring forward:
  a wall time that does not exist is detected by a failed round-trip and dropped.)
- **Double-booking is prevented by a database exclusion constraint, not application code.** A
  Postgres `EXCLUDE USING gist (hostId WITH =, tstzrange(blockStartUtc, blockEndUtc) WITH &&) WHERE
  (status = 'confirmed')` (via `btree_gist`) is the authority. The application re-runs the slot
  engine before inserting only to produce friendly errors; correctness under concurrency must never
  depend on that check winning a race. Rejected: application-level "is this slot free?" checking,
  which is a time-of-check/time-of-use bug under load. This is also why Postgres is required and
  SQLite/MySQL are not an option - neither can express the constraint.
- **A read-only iCal feed is the v1 calendar-interop story, not two-way OAuth sync.** Hosts subscribe
  an external calendar to a per-host, token-authed `text/calendar` feed. Rejected for v1: two-way
  Google/Outlook OAuth calendar sync - far more integration surface, token lifecycle, and provider
  coupling than a single-host tool needs. The feed delivers the "my bookings show up in my calendar"
  outcome with none of that.
- **Luxon for all timezone math, over date-fns-tz and the Temporal polyfill.** Luxon uses the
  platform's Intl IANA data (no bundled tz database), is immutable, and has documented DST
  disambiguation semantics the engine's skip/earlier-offset policy is built on. date-fns-tz has a
  clunkier wall-time→instant API; the Temporal polyfill is attractive but heavy and not yet boring.
- **A hand-rolled RFC 5545 .ics writer, no dependency.** METHOD (REQUEST/CANCEL), a stable UID
  across reschedules, and a correctly incremented SEQUENCE have to be exactly right for invites to
  update in place instead of duplicating. The popular `ics` package handles METHOD/SEQUENCE
  awkwardly; the needed subset (VCALENDAR/VEVENT, UTC times, 75-octet folding, TEXT escaping, CRLF)
  is ~130 fully unit-tested lines.
- **Custom intake answers are snapshotted onto the booking, not just linked to the question.** Each
  answer stores the question's label and display order at booking time, with a nullable
  `questionId` that is `SET NULL` if the question is later edited or removed. A booking's detail
  page, email, and invite therefore render exactly what the invitee saw, even after the host
  reworks the event type's questions. Rejected: rendering answers by joining to the current
  questions, which would silently rewrite or drop history on any later edit.
- **The reminder scheduler runs in-process and assumes one long-running server.** `instrumentation.ts`
  starts a 60-second loop that leases due reminders with a single atomic
  `UPDATE ... FOR UPDATE SKIP LOCKED`, so a double fire is harmless. A reminder is marked sent only
  after the mailer accepts it; a crash mid-send is recovered when the 10-minute lease lapses, and a
  failed send is retried with exponential backoff (1 to 30 minutes) until the booking starts.
  Trade-off: this assumes a single always-on process. A serverless or multi-instance deploy would instead hit
  `npm run reminders:once` from an external cron - supported, and the documented path for that shape.

## Requirements

- Node.js 20.19+, 22.12+ or 24 (Prisma 7's minimum; developed on 24)
- Docker (for Postgres 16 and Mailpit)

## Install

```bash
cp .env.example .env        # then set AUTH_SECRET and LINK_TOKEN_SECRET
npm install
```

Generate the two secrets with `openssl rand -base64 32` and keep `LINK_TOKEN_SECRET`
distinct from `AUTH_SECRET`.

## Run

Bring up Postgres 16 and Mailpit, apply migrations, seed, then start the app:

```bash
docker compose up -d        # Postgres on 5432, Mailpit SMTP 1025 / UI 8025
npx prisma generate         # build the Prisma client (Prisma 7 no longer does it on install)
npx prisma migrate deploy   # or: npx prisma migrate dev
npm run db:seed             # host + example event type from SEED_HOST_*
npm run dev                 # http://localhost:3000
```

If host port 5432 is already in use, publish Postgres on another port and point
`DATABASE_URL` at it, for example:

```bash
docker run -d --name bookline-postgres \
  -e POSTGRES_USER=bookline -e POSTGRES_PASSWORD=bookline -e POSTGRES_DB=bookline \
  -p 127.0.0.1:5433:5432 postgres:16
# then set DATABASE_URL=postgresql://bookline:bookline@localhost:5433/bookline
```

The double-booking guarantee relies on a PostgreSQL `btree_gist` exclusion
constraint, so a real Postgres (not SQLite) is required.

## Benchmarks

Measured with `npm run bench` (`scripts/benchmark.ts`), which times the pure slot engine and
booking-insert transactions against the compose Postgres. Reproduce it yourself; the numbers below
are only claims about this machine.

**Conditions.** 12th Gen Intel Core i5-1235U (10 cores / 12 threads), 31 GiB RAM, Linux 6.8,
Node 24.18.0, PostgreSQL 16.14 in Docker on the same host (local socket, default `fsync=on`
settings). Figures are the **median of 4 runs**; `p50` is the within-run median latency and
`ops/sec` is `1000/mean` as printed by the script. The machine was running other workloads during
measurement (load average 5-6 across 12 threads), so treat these as a conservative floor rather
than a best case - the slot figures in particular moved up to ~2x on the noisiest run.

| Operation | p50 (ms) | ops/sec |
| --- | --- | --- |
| `daysForMonth` - UTC host, UTC visitor | 12.4 | 76 |
| `daysForMonth` - New_York host, Berlin visitor | 50.0 | 19 |
| `daysForMonth` - Tokyo host, Los_Angeles visitor | 54.3 | 18 |
| `daysForMonth` - Chatham host, Kolkata visitor | 44.7 | 21 |
| `slotsForDay` - New_York host, Berlin visitor | 3.8 | 228 |
| `generateSlots` - 365 host dates in one call, New_York | 466.6 | 2.1 |
| Booking insert transaction (500 sequential, constraint active) | 2.7 | 331 |

Reading these: slot generation is dominated by Luxon timezone conversion, not by the rule logic -
an all-UTC month is ~4x cheaper than any real IANA host/visitor pair, and the pair's specific
offsets barely matter (a 45-minute-offset zone like Pacific/Chatham costs about the same as
Berlin). The endpoints the app actually serves are month- and day-scoped, so they sit at ~50 ms and
~4 ms; the 365-day figure is a deliberate stress case showing the cost scales linearly (~1.3 ms per
host date) if a range query is ever exposed. On the database side, each booking is one transaction
whose commit is checked by the `booking_no_overlap` exclusion constraint, at ~2.7 ms p50 -
sequential on a single connection, so it is a latency floor, not a saturation number.

Event-type config for the slot runs: 30-minute duration, 10-minute buffers each side, 120-minute
minimum notice, Mon-Fri 09:00-17:00 in the host's zone.

## Test

```bash
npm run lint                # ESLint
npm run test                # Vitest unit + component (no DB required)
npm run test:integration    # Vitest DB-backed suite (requires the compose stack)
npm run test:e2e            # Playwright smoke test (requires the compose stack)
npm run build               # production build
npm run bench               # slot-engine and booking-transaction benchmarks
```

## License

MIT
