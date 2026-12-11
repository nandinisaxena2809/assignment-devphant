import type { CleanSeat } from "../data/seatData";
import type { SqliteDatabase } from "./database";

export type SeatState = "available" | "held" | "booked";

export interface SeatRecord {
  id: string;
  row: string;
  number: number;
  price: number;
  state: SeatState;
  holdId: string | null;
  holdUserId: string | null;
  expiresAt: number | null;
  bookingId: string | null;
}

interface SeatRow {
  id: string;
  row: string;
  number: number;
  price: number;
  state: SeatState;
  hold_id: string | null;
  hold_user_id: string | null;
  expires_at: number | null;
  booking_id: string | null;
}

/**
 * Imports the cleaned seat list on every boot.
 *
 * ON CONFLICT only refreshes descriptive fields. It deliberately never touches
 * state/hold_id/booking_id, so restarting cannot free a live hold or a booking.
 */
export function seedSeats(db: SqliteDatabase, seats: CleanSeat[]): void {
  const upsert = db.prepare(`
    INSERT INTO seats (id, row, number, price, state)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET
      row = excluded.row,
      number = excluded.number,
      price = excluded.price
  `);

  db.transaction(() => {
    for (const seat of seats) {
      upsert.run(seat.id, seat.row, seat.number, seat.price, seat.status);
    }
  })();
}

/**
 * Reads the inventory using the same expiry rule as writes:
 * a held seat whose expires_at is in the past is effectively available.
 */
export function listSeats(db: SqliteDatabase, now: number): SeatRecord[] {
  const rows = db
    .prepare(
      `SELECT s.id, s.row, s.number, s.price, s.state,
              s.hold_id, h.user_id AS hold_user_id, s.expires_at, s.booking_id
       FROM seats s
       LEFT JOIN holds h ON h.id = s.hold_id
       ORDER BY s.row, s.number`,
    )
    .all() as SeatRow[];

  return rows.map((row) => {
    const expired = row.state === "held" && row.expires_at !== null && now >= row.expires_at;
    return {
      id: row.id,
      row: row.row,
      number: row.number,
      price: row.price,
      state: expired ? "available" : row.state,
      holdId: expired ? null : row.hold_id,
      holdUserId: expired ? null : row.hold_user_id,
      expiresAt: expired ? null : row.expires_at,
      bookingId: row.booking_id,
    };
  });
}
