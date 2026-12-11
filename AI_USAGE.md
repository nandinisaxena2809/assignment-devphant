# AI usage

## 1. Which AI tools I used, and for what

I used **OpenCode**, a terminal coding agent, running the **DeepSeek V4.1 Flash Free**
model. I used it as a pair programmer for most of the take-home:

- scaffolding the npm monorepo (`backend/`, `frontend/`, `scripts/`, `shared/`);
- implementing the Express + TypeScript + SQLite backend, including the atomic hold,
  confirm and cancel flows;
- writing the dirty-data loader and the first draft of `DATA_ISSUES.md`;
- implementing the lonely-seat rule as a pure function shared by backend and frontend;
- writing the Vitest/supertest tests and the 50-request race script;
- building the React/Vite page, its CSS and the Docker files;
- reviewing the README and pointing out inconsistencies.

I treated its output as a draft. I read every file, ran `npm test`, `npm run typecheck`,
`npm run build:frontend` and `npm run race`, and I made the product decisions myself (see
`DECISIONS.md`).

## 2. One time the AI gave a wrong or incomplete answer, and how I found and fixed it

Earlier in the project `seats.json` was not present in the repo yet. The AI wrote the first
version of the loader and the boot path assuming the file would always be there, so that
version was not usable without it: it could not produce a data report and had no safe
behaviour when the file was missing. That was an incomplete answer to "load the supplied
seats" earlier.

I found it by running the loader before the file existed. I fixed it by:

1. making `loadSeatsFromFile()` fail-safe: it catches a missing file, a read error or
   invalid JSON, records a clear `Could not read or parse ...` issue, and returns an empty
   seat list instead of crashing the server;
2. testing the cleaner with in-memory fixtures (12 data tests), so the parsing and repair
   logic could be verified before the real file arrived;
3. once I added the real `seats.json`, re-running `npm run data:report` and documenting the
   real result: **30 sellable seats, 19 issues, `B8`/`D6` missing**, plus the A2/A5 price
   repairs, the duplicate A3/C4 records, the stale C5 hold, and the dropped row E / `D9`.

The lesson was to ask the AI for behaviour, not just the happy path: a missing input is a
case that has to be designed for.

## 3. One part I wrote or changed myself, and why

The part I wrote myself was the implementation prompt and the four product decisions. The
prompt fixed the stack, the exact API paths/status codes/error shape, the exact user-facing
messages, the "one config file, no hard-coded constants" rule, and the four ambiguous
choices. The AI implemented against that brief.

My most important change was **one active hold per user**. The first backend version let
the same user create several independent holds. That is simpler, but it lets one user park
unlimited seats and makes the "my hold" state and the countdown ambiguous. I decided to
reject a second hold with `400` naming the existing hold, and had the code and tests
changed accordingly. That decision is mine, not the AI's.

The full prompt I gave the AI:

```text
You are helping me build a take-home assignment called "SeatHold". The full spec is in
"./SDE Intern Take-Home SeatHold.pdf" and the seat data is in ./seats.json. Read the spec
fully before doing anything. I must be able to explain every line in an interview, so
prefer simple, readable code over clever code, and add short comments where logic is
non-obvious.

STACK (do not change without asking me):
- Backend: Node.js + Express + TypeScript, SQLite via better-sqlite3
- Frontend: React + Vite + TypeScript, plain CSS (no UI library)
- Tests: Vitest + supertest
- Monorepo: /backend, /frontend, /scripts, root-level docs

HOW TO WORK:
- Work in the phases below. Do NOT run any git commands; I will handle git myself.
  After each phase: run the tests, then STOP and give me a short summary of what you
  built, which files changed, and anything I should check manually, plus a suggested
  one-line commit message. Wait for me before starting the next phase.
- Put all rule constants in one config file: HOLD_DURATION_MS (120000), MAX_SEATS_PER_HOLD
  (4), ROWS, SEATS_PER_ROW, POLL_INTERVAL_MS. Nothing hard-coded elsewhere.
- Keep business rules (validation, lonely-seat check, hold logic) in pure functions in a
  separate module from the Express routes, so they are easy to unit test and change.
- Keep API paths, status codes and error shapes EXACTLY as the spec says. Every error
  body is {"error": "<clear human message naming the seat/hold>"}.

PHASE 1 - Data loading (Rule 3)
- Write a loader that reads seats.json, validates every record and builds the clean seat
  list. Find ALL problems in the file programmatically (wrong types, string prices,
  negative/missing/zero prices, duplicate ids, case differences, id not matching row+number,
  rows outside A-D, numbers outside 1-8, missing seats, extra fields, nulls, etc.).
- The app must never crash on bad data and must never sell a seat that shouldn't exist.
- Print a summary of what was fixed/dropped at startup.
- Create DATA_ISSUES.md as a table: record, problem, what we did, why. Mark which choices
  are judgment calls so I can review them.

PHASE 2 - Database and core hold logic (Rule 1)
- Schema: seats, holds (id, user_id, seat_ids, expires_at, status), bookings.
- POST /holds must be safe under concurrency. Do NOT do "read state, then write" in
  separate steps. Do the check and the write inside a single SQLite transaction
  (BEGIN IMMEDIATE) and/or a conditional UPDATE ... WHERE seat is free, then verify the
  number of affected rows equals the number of requested seats; otherwise roll back and
  return 409. All-or-nothing: never hold only some seats.
- Expiry must work without any API being called: store expires_at as an absolute
  timestamp and treat a hold as dead whenever now >= expires_at in every read and write.
  Also add a periodic sweeper that releases expired holds, but correctness must not
  depend on it.
- Bookings must survive a server restart (SQLite file on disk).
- Every request needs header X-User-Id; return 400 if missing.

PHASE 3 - All 4 APIs
- GET /seats, POST /holds, POST /holds/:holdId/confirm, DELETE /holds/:holdId with the
  exact status codes from the spec (201/409/400, 200/410/403, 204/403, plus 404 for an
  unknown hold).
- GET /seats should also return serverTime so the frontend can correct for a wrong
  client clock. POST /holds returns holdId, expiresAt and serverTime.
- Confirm must be idempotent: confirming an already-confirmed hold by the same user
  returns 200 with the same booking and never creates a second booking. Also accept an
  optional Idempotency-Key header.

PHASE 4 - Lonely seat rule (Rule 2)
- A seat is lonely if it is available and on both left and right there is a taken seat
  (held or booked) or the end of the row.
- Reject a hold with 400 only if it creates a NEW lonely seat (one that was not already
  lonely before). Error must name the seat, e.g. "This would leave seat A2 alone."
- Write it as a pure function: (rowState, requestedSeats) -> null | lonelySeatId.
- Export it so the frontend can reuse the same logic for its warning.
- Stop and ask me before deciding these (I will write DECISIONS.md myself):
  (a) a user who already has a hold asks for more seats,
  (b) the only valid request is impossible without a lonely seat,
  (c) what happens to active holds on server restart,
  (d) how a seat missing from the data affects its neighbours for the lonely rule.

PHASE 5 - Tests and concurrency script
- At least 8 tests: concurrent holds on the same seat (exactly one 201, rest 409);
  all-or-nothing; expiry without API calls (use fake timers or an injectable clock);
  confirm after expiry -> 410; someone else's hold -> 403; lonely seat cases from the
  spec example (A3 rejected, A2 ok, A2+A3 ok); double confirm creates one booking;
  dirty data never produces an invalid seat; bookings survive restart.
- scripts/race.ts: sends 50 simultaneous POST /holds for the same seat with 50 different
  user ids and prints how many got 201 vs 409. Add an npm script to run it.

PHASE 6 - Frontend
- One page: 4x8 grid with row letters and seat numbers; distinct styles for available,
  selected, held by me, held by others, booked (plus a small legend).
- Random user id generated once and stored in localStorage, sent as X-User-Id.
- Click to select/unselect, max 4. Hold and Confirm buttons. Countdown "1:42 left"
  computed from server time offset, not the raw client clock.
- Poll GET /seats every 2.5 s. Show warning before Hold if the selection would leave a
  lonely seat.
- Exact messages: "Sorry, seat A2 was just taken by someone else.", "Your time ran out.
  The seats are free again.", "Booking confirmed!", "Can't connect to the server."
- Disable Confirm while a request is in flight so double clicks can't double book.
- Keyboard: seats are buttons, Tab/Enter/Space work, visible focus styles, aria-labels.

PHASE 7 - Docs and Docker
- README.md: how to run backend, frontend, tests, race script; a plain-English section
  "How we stop two people getting the same seat"; a "Known limitations" section.
- docker-compose.yml so `docker compose up` starts everything.
- Add a .gitignore (node_modules, dist, the SQLite db file, .env).
- Do NOT write DECISIONS.md or AI_USAGE.md; I will write those.
```
