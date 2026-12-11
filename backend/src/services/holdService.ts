import { randomUUID } from "node:crypto";
import {
  HOLD_DURATION_MS,
  ROWS,
  SEATS_PER_ROW,
  SWEEP_INTERVAL_MS,
  seatId,
} from "../../../shared/config";
import { findNewLonelySeat, type RowState } from "../../../shared/lonely";
import {
  findBookingByHoldId,
  findBookingByUserAndKey,
  insertBooking,
  type BookingRecord,
} from "../db/bookingRepository";
import type { SqliteDatabase } from "../db/database";
import { listSeats } from "../db/seatRepository";
import { HttpError } from "../http/errors";

interface SeatRow {
  id: string;
  state: "available" | "held" | "booked";
  expires_at: number | null;
}

interface HoldRow {
  id: string;
  user_id: string;
  seat_ids: string;
  created_at: number;
  expires_at: number;
  status: "active" | "confirmed" | "cancelled" | "expired";
}

export interface CreatedHold {
  holdId: string;
  expiresAt: number;
}

export interface ConfirmedBooking {
  bookingId: string;
  holdId: string;
  seatIds: string[];
  confirmedAt: number;
}

function conflictMessage(seatId: string, seat: SeatRow | undefined): string {
  if (!seat) return `Seat ${seatId} does not exist`;
  if (seat.state === "booked") return `Seat ${seatId} is already booked`;
  if (seat.state === "held") return `Seat ${seatId} is already held`;
  return `Seat ${seatId} was just taken by someone else`;
}

function parseSeatIds(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function releaseSeatsHeldBy(db: SqliteDatabase, holdId: string): void {
  db.prepare(
    `UPDATE seats
        SET state = 'available', hold_id = NULL, expires_at = NULL
      WHERE hold_id = ? AND state = 'held'`,
  ).run(holdId);
}

function markHoldExpired(db: SqliteDatabase, holdId: string): void {
  db.prepare("UPDATE holds SET status = 'expired' WHERE id = ? AND status = 'active'").run(holdId);
}

function toConfirmedBooking(booking: BookingRecord): ConfirmedBooking {
  return {
    bookingId: booking.id,
    holdId: booking.holdId,
    seatIds: booking.seatIds,
    confirmedAt: booking.createdAt,
  };
}

/**
 * Rule 2 check against the current database state.
 *
 * Missing seats (for example B8/D6 from the dirty file) are left out of the
 * seats table, so we default every canonical id to "taken". That is the agreed
 * policy: a seat nobody can sell must protect its neighbours from being lonely.
 */
function findLonelyConflict(
  db: SqliteDatabase,
  requestedSeats: string[],
  now: number,
): string | null {
  const current = listSeats(db, now);
  const byId = new Map(current.map((seat) => [seat.id, seat]));

  for (const row of ROWS) {
    const requestedInRow = requestedSeats.filter((id) => id.charAt(0) === row);
    if (requestedInRow.length === 0) continue;

    const seats: RowState["seats"] = {};
    for (let number = 1; number <= SEATS_PER_ROW; number++) {
      const id = seatId(row, number);
      seats[id] = byId.get(id)?.state === "available" ? "available" : "taken";
    }

    const lonely = findNewLonelySeat({ row, seats }, requestedInRow);
    if (lonely) return lonely;
  }

  return null;
}

/**
 * Claims every requested seat or none of them.
 *
 * Everything runs in BEGIN IMMEDIATE:
 *   1. reject a second active hold for the same user,
 *   2. reject unknown/unavailable seats,
 *   3. reject a request that would create a new lonely seat,
 *   4. insert the hold and conditionally claim each seat.
 *
 * The conditional UPDATE is the real guard: it only succeeds while the seat is
 * free (or its old hold has expired). If any update changes zero rows we throw,
 * and better-sqlite3 rolls back every earlier update in the transaction.
 */
export function createHold(
  db: SqliteDatabase,
  userId: string,
  seatIds: string[],
  now: number,
): CreatedHold {
  const holdId = randomUUID();
  const expiresAt = now + HOLD_DURATION_MS;

  const findSeat = db.prepare("SELECT id, state, expires_at FROM seats WHERE id = ?");
  const findActiveHold = db.prepare(
    `SELECT id FROM holds
      WHERE user_id = ? AND status = 'active' AND expires_at > ?
      LIMIT 1`,
  );
  const insertHold = db.prepare(`
    INSERT INTO holds (id, user_id, seat_ids, created_at, expires_at, status)
    VALUES (?, ?, ?, ?, ?, 'active')
  `);
  const claimSeat = db.prepare(`
    UPDATE seats
       SET state = 'held',
           hold_id = ?,
           expires_at = ?,
           booking_id = NULL
     WHERE id = ?
       AND (
         state = 'available'
         OR (state = 'held' AND expires_at IS NOT NULL AND expires_at <= ?)
       )
  `);

  const transaction = db.transaction(() => {
    // Decision (a): one active hold per user. Confirm or cancel it first.
    const existingHold = findActiveHold.get(userId, now) as { id: string } | undefined;
    if (existingHold) {
      throw new HttpError(
        400,
        `You already have an active hold (${existingHold.id}). Confirm or cancel it first.`,
      );
    }

    // Fail early if a requested seat is not in the inventory at all.
    for (const seatId of seatIds) {
      if (!findSeat.get(seatId)) {
        throw new HttpError(400, `Seat ${seatId} does not exist`);
      }
    }

    // Check availability before Rule 2 so a taken seat gives 409, not 400.
    for (const seatId of seatIds) {
      const seat = findSeat.get(seatId) as SeatRow;
      const free =
        seat.state === "available" ||
        (seat.state === "held" && seat.expires_at !== null && seat.expires_at <= now);
      if (!free) {
        throw new HttpError(409, conflictMessage(seatId, seat));
      }
    }

    const lonelySeat = findLonelyConflict(db, seatIds, now);
    if (lonelySeat) {
      throw new HttpError(400, `This would leave seat ${lonelySeat} alone.`);
    }

    insertHold.run(holdId, userId, JSON.stringify(seatIds), now, expiresAt);

    let claimed = 0;
    for (const seatId of seatIds) {
      const result = claimSeat.run(holdId, expiresAt, seatId, now);
      if (result.changes !== 1) {
        const seat = findSeat.get(seatId) as SeatRow | undefined;
        throw new HttpError(409, conflictMessage(seatId, seat));
      }
      claimed++;
    }

    if (claimed !== seatIds.length) {
      throw new HttpError(409, "Could not hold all requested seats");
    }

    return { holdId, expiresAt };
  });

  return transaction.immediate();
}

/**
 * Confirms a hold exactly once.
 *
 * A confirmed hold is checked before expiry, which makes repeat confirms (with or
 * without Idempotency-Key) return the same booking instead of creating a second one.
 */
export function confirmHold(
  db: SqliteDatabase,
  userId: string,
  holdId: string,
  now: number,
  idempotencyKey: string | null,
): ConfirmedBooking {
  const findHold = db.prepare("SELECT * FROM holds WHERE id = ?");

  const transaction = db.transaction(() => {
    const hold = findHold.get(holdId) as HoldRow | undefined;

    if (!hold) {
      throw new HttpError(404, `Hold ${holdId} not found`);
    }
    if (hold.user_id !== userId) {
      throw new HttpError(403, `Hold ${holdId} belongs to another user`);
    }

    // Idempotent success, even after the original expiry time has passed.
    if (hold.status === "confirmed") {
      const booking = findBookingByHoldId(db, holdId);
      if (!booking) {
        throw new HttpError(500, `Hold ${holdId} is confirmed but has no booking`);
      }
      return toConfirmedBooking(booking);
    }

    if (hold.status === "cancelled") {
      throw new HttpError(410, `Hold ${holdId} was cancelled`);
    }

    if (hold.status === "expired" || now >= hold.expires_at) {
      releaseSeatsHeldBy(db, holdId);
      markHoldExpired(db, holdId);
      throw new HttpError(410, `Hold ${holdId} has expired. The seats are free again.`);
    }

    if (idempotencyKey) {
      const existing = findBookingByUserAndKey(db, userId, idempotencyKey);
      if (existing) {
        if (existing.holdId === holdId) {
          return toConfirmedBooking(existing);
        }
        throw new HttpError(409, "Idempotency-Key was already used for another booking");
      }
    }

    const seatIds = parseSeatIds(hold.seat_ids);
    if (seatIds.length === 0) {
      throw new HttpError(500, `Hold ${holdId} has no seats`);
    }

    const bookingId = randomUUID();
    const booked = db
      .prepare(
        `UPDATE seats
            SET state = 'booked',
                hold_id = NULL,
                expires_at = NULL,
                booking_id = ?
          WHERE hold_id = ? AND state = 'held'`,
      )
      .run(bookingId, holdId);

    if (booked.changes !== seatIds.length) {
      // A seat is no longer held by this hold. Treat the hold as gone rather
      // than creating a partial booking.
      releaseSeatsHeldBy(db, holdId);
      markHoldExpired(db, holdId);
      throw new HttpError(410, `Hold ${holdId} is no longer active`);
    }

    insertBooking(db, {
      id: bookingId,
      holdId,
      userId,
      seatIds,
      createdAt: now,
      idempotencyKey,
    });
    db.prepare("UPDATE holds SET status = 'confirmed' WHERE id = ?").run(holdId);

    return { bookingId, holdId, seatIds, confirmedAt: now };
  });

  return transaction.immediate();
}

/**
 * Cancels the caller's hold (or is a no-op if it already expired/was cancelled).
 * A confirmed booking can never be cancelled through this endpoint.
 */
export function cancelHold(
  db: SqliteDatabase,
  userId: string,
  holdId: string,
  now: number,
): void {
  const findHold = db.prepare("SELECT * FROM holds WHERE id = ?");

  const transaction = db.transaction(() => {
    const hold = findHold.get(holdId) as HoldRow | undefined;

    if (!hold) {
      throw new HttpError(404, `Hold ${holdId} not found`);
    }
    if (hold.user_id !== userId) {
      throw new HttpError(403, `Hold ${holdId} belongs to another user`);
    }
    if (hold.status === "confirmed") {
      throw new HttpError(403, `Hold ${holdId} is already confirmed and cannot be cancelled`);
    }

    releaseSeatsHeldBy(db, holdId);

    if (hold.status === "active") {
      const status = now >= hold.expires_at ? "expired" : "cancelled";
      db.prepare("UPDATE holds SET status = ? WHERE id = ?").run(status, holdId);
    }
  });

  transaction.immediate();
}

export interface SweepResult {
  releasedSeats: number;
  expiredHolds: number;
}

/**
 * Housekeeping: turn expired holds into expired rows and free their seats.
 * The app is still correct if this never runs, because reads and writes check
 * expires_at themselves. It only keeps the tables tidy.
 */
export function releaseExpiredHolds(db: SqliteDatabase, now: number): SweepResult {
  const transaction = db.transaction(() => {
    const seats = db
      .prepare(
        `UPDATE seats
            SET state = 'available',
                hold_id = NULL,
                expires_at = NULL
          WHERE state = 'held'
            AND expires_at IS NOT NULL
            AND expires_at <= ?`,
      )
      .run(now);

    const holds = db
      .prepare(
        `UPDATE holds
            SET status = 'expired'
          WHERE status = 'active'
            AND expires_at <= ?`,
      )
      .run(now);

    return { releasedSeats: seats.changes, expiredHolds: holds.changes };
  });

  return transaction.immediate();
}

/** Runs the sweeper on a timer. Returns a stop function for graceful shutdown. */
export function startHoldSweeper(
  db: SqliteDatabase,
  now: () => number = Date.now,
): () => void {
  const timer = setInterval(() => {
    try {
      const result = releaseExpiredHolds(db, now());
      if (result.releasedSeats > 0) {
        console.log(
          `[sweeper] released ${result.releasedSeats} seat(s) from ${result.expiredHolds} expired hold(s)`,
        );
      }
    } catch (error) {
      console.error("[sweeper] failed:", error);
    }
  }, SWEEP_INTERVAL_MS);

  timer.unref();
  return () => clearInterval(timer);
}
