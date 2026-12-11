# SeatHold

A small seat-booking app for one theatre show. Four rows (A–D) of eight seats, 2-minute
holds, and bookings that survive a restart.

- **Backend:** Node.js + Express + TypeScript, SQLite via `better-sqlite3`
- **Frontend:** React + Vite + TypeScript, plain CSS
- **Tests:** Vitest + supertest
- **Monorepo:** `backend/`, `frontend/`, `scripts/`, shared code in `shared/`

## Quick start (local)

Requirements: Node.js 20+ (tested on Node 22) and npm.

```bash
npm install
```

Run the backend in one terminal:

```bash
npm run dev:backend
# API: http://localhost:3000
```

Run the frontend in another:

```bash
npm run dev:frontend
# UI: http://localhost:5173
```

The Vite dev server proxies `/seats` and `/holds` to the backend, so the frontend uses the
same relative API paths in development and Docker. Open the UI in two different browsers
(or one normal + one private window) to act as two users. The random user id is created
once and stored in `localStorage`, then sent as `X-User-Id`.

The database file is created automatically at `backend/data/seathold.db`.
Set `DATABASE_PATH` to use a different path. Deleting the file gives you a fresh show.

## Tests

```bash
npm test          # automated backend tests
npm run typecheck # backend + frontend TypeScript checks
```

The tests cover:

- 50 simultaneous holds on the same seat (exactly one `201`, the rest `409`)
- all-or-nothing holds when one seat is already taken
- expiry at `now >= expires_at` with no sweeper/API call in between
- confirm after expiry → `410`, seats free again
- someone else's hold → `403`
- the Rule 2 examples: A3 rejected, A2 accepted, A2+A3 accepted
- double-click / concurrent confirms creating exactly one booking
- Idempotency-Key reuse
- bookings and idempotent confirm surviving a database close/reopen
- dirty data never producing an invalid or sellable missing seat

## Race script (Rule 1)

```bash
npm run race
```

The script starts an in-process test server with a fresh in-memory database, fires 50
simultaneous `POST /holds` requests for seat `A5` with 50 different user ids, then prints:

```text
Seat A5:
  201: 1
  409: 49
```

You can pass another seat: `npm run race -- A4`.

## Docker

```bash
docker compose up
```

The first run builds both images; later runs start in seconds. (`docker compose up --build`
forces a rebuild after code changes.)

- Frontend: http://localhost:8080
- Backend API: http://localhost:3000
- SQLite data: named volume `seathold-data` (survives container restarts)

Stop with `docker compose down`. To wipe the database too, use
`docker compose down -v`.

## API

Every request must send `X-User-Id: <random id>`. A missing or blank header returns
`400 {"error":"Missing X-User-Id header"}`. Every error body is `{"error":"..."}`.

| Method | Path | Success | Errors |
|---|---|---|---|
| `GET` | `/seats` | `200` `{ serverTime, seats[] }` | `400` missing header |
| `POST` | `/holds` body `{ "seatIds": ["A1","A2"] }` | `201` `{ holdId, expiresAt, serverTime }` | `400` rule broken, `409` seat unavailable |
| `POST` | `/holds/:holdId/confirm` | `200` `{ bookingId, holdId, seatIds, confirmedAt, serverTime }` | `410` expired/cancelled, `403` other user, `404` unknown hold |
| `DELETE` | `/holds/:holdId` | `204` | `403` other user/confirmed booking, `404` unknown hold |

`GET /seats` returns `{ serverTime, seats }`, where each seat is
`{ id, row, number, price, status, heldByMe, expiresAt }`. `status` is
`"available" | "held" | "booked"`; `expiresAt` is an ISO string for held seats and `null`
otherwise. Missing seats (`B8`, `D6`) are simply absent from `seats`.

Notes:

- `POST /holds` accepts 1–4 distinct seats. One active hold per user; confirm or cancel
  it before holding more.
- `expiresAt` and `serverTime` are ISO strings. The frontend computes a server-clock
  offset so a wrong browser clock does not affect the countdown.
- `POST /holds/:holdId/confirm` is idempotent. A repeat confirm by the same user returns
  the same booking and never creates a second one. An optional `Idempotency-Key` header
  is also supported; reusing a key for a different booking returns `409`.

## Frontend behaviour

- Renders the full 4 × 8 grid with row letters and seat numbers: 30 sellable seats plus
  the two missing cells (`B8`, `D6`) shown as **Unavailable**.
- Seats have distinct styles for available, selected, held by me, held by others and
  booked, and a legend underneath the grid.
- Selection is capped at 4; clicking again unselects. The grid uses real `<button>`
  elements, so Tab/Shift+Tab, Enter and Space work without a mouse.
- After Hold, the panel shows the held seat ids and a server-corrected countdown in the
  form `1:42 left`. The browser clock is never trusted: every `/seats` and hold/confirm
  response carries `serverTime`, and the UI keeps an offset from it.
- Confirm is disabled while a request is in flight, so a double-click cannot book twice;
  the backend also returns the same booking for repeat confirms.
- The page refreshes `/seats` every `POLL_INTERVAL_MS` (2.5 s), so another user's hold or
  booking appears within roughly 3 seconds.
- The four required messages are used exactly:
  `Sorry, seat A2 was just taken by someone else.`, `Your time ran out. The seats are free
  again.`, `Booking confirmed!` and `Can't connect to the server.`

## How we stop two people getting the same seat

Each seat is **one row** in the `seats` table. Creating a hold does not first ask "is this
seat free?" and then write later. Instead, inside a single SQLite transaction that starts
with `BEGIN IMMEDIATE`, it runs one conditional `UPDATE` per requested seat:

```sql
UPDATE seats
   SET state = 'held', hold_id = ?, expires_at = ?
 WHERE id = ?
   AND (state = 'available'
        OR (state = 'held' AND expires_at <= ?))
```

SQLite decides atomically whether that `WHERE` matches. If the seat was available (or its
old hold had expired), the row changes; if another transaction already took it, it does
not. We count the changed rows. If the total does not equal the number of requested seats,
we throw, and the transaction rolls back every earlier claim — all-or-nothing, never a
partial hold.

`BEGIN IMMEDIATE` also takes the write lock up front, so two processes cannot both pass
the read/check step. The expiry check is part of the same `WHERE`, so an expired hold is
reclaimable even if the background sweeper has not run yet. Bookings are normal rows in
the same on-disk SQLite file, and confirming a hold moves its seats from `held` to
`booked` in the same transaction that inserts the booking.

## The lonely-seat rule (Rule 2)

A seat is lonely when it is available and both neighbours are taken or at the row edge.
The pure function lives in `shared/lonely.ts`:

```ts
findNewLonelySeat(rowState, requestedSeats): string | null
```

It compares the row before and after the request, so only a **newly** lonely seat rejects
the hold. The backend runs it inside the same hold transaction; the frontend imports the
same function and warns before Hold. Missing seats (`B8`, `D6`) and row edges count as
taken. Example: with A1 taken, A3 is rejected with
`This would leave seat A2 alone.`, while A2 and A2+A3 are allowed.

## Dirty seat data

The supplied `seats.json` is deliberately messy. The loader discovers mistakes at startup,
prints a summary, and only creates seats that are safe to sell. See
[`DATA_ISSUES.md`](./DATA_ISSUES.md) for every record, what was done, and which choices
were judgment calls. Run the same report any time with:

```bash
npm run data:report
```

Missing seats are not invented. The API returns the 30 verified seats; the UI renders the
two missing cells (`B8`, `D6`) as **Unavailable**, and the lonely-seat rule treats them as
taken.

## Project layout

```text
shared/config.ts          all rule constants (hold length, max seats, rows, poll interval)
shared/lonely.ts          pure Rule 2 function, imported by backend + frontend
backend/src/data/         seats.json validation and startup report
backend/src/db/           SQLite schema, seat inventory, booking repository
backend/src/core/         pure request validation
backend/src/services/     atomic hold, confirm, cancel and sweeper logic
backend/src/http/         Express app, routes, headers, error handler
frontend/src/             React page, API client, CSS
scripts/race.ts           50-request concurrency demonstration
```

## Known limitations

- **One show only.** There is no show/venue id, no admin screen and no seat pricing logic
  beyond the imported price.
- **`X-User-Id` is identity, not authentication.** Anyone can send any id; this matches the
  take-home spec, not a real login system.
- **One active hold per user.** Asking for more seats while a hold is active is rejected.
  The user must confirm or cancel first.
- **Holds survive a restart** until their absolute expiry time. A hold that was active
  when the server stopped becomes usable again at `expires_at` even if the server was down.
- **Missing seats are permanently unavailable.** `B8` and `D6` are shown as unavailable
  and are never sold.
- **Polling, not push.** The UI refreshes every 2.5 seconds, so another user's action can
  take up to roughly 3 seconds to appear.
- **Single SQLite writer.** This is plenty for 32 seats; a multi-venue system would need a
  different database/queue design.
- **No rate limiting or abuse protection.**
- **No browser automation tests.** The backend is covered by the Vitest/supertest suite;
  the frontend is typechecked and production-built.
- **Clearing browser storage loses the local hold id.** The seats still expire on the
  server after 2 minutes, but the UI can no longer confirm that specific hold.
- Payments are assumed to always succeed, as required by the spec.

`DECISIONS.md` and `AI_USAGE.md` are intentionally written by the project owner, not this
README.
