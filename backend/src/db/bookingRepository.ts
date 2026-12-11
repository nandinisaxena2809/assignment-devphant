import type { SqliteDatabase } from "./database";

export interface BookingRecord {
  id: string;
  holdId: string;
  userId: string;
  seatIds: string[];
  createdAt: number;
  idempotencyKey: string | null;
}

interface BookingRow {
  id: string;
  hold_id: string;
  user_id: string;
  seat_ids: string;
  created_at: number;
  idempotency_key: string | null;
}

function toBooking(row: BookingRow): BookingRecord {
  return {
    id: row.id,
    holdId: row.hold_id,
    userId: row.user_id,
    seatIds: JSON.parse(row.seat_ids) as string[],
    createdAt: row.created_at,
    idempotencyKey: row.idempotency_key,
  };
}

export interface NewBooking {
  id: string;
  holdId: string;
  userId: string;
  seatIds: string[];
  createdAt: number;
  idempotencyKey?: string | null;
}

export function insertBooking(db: SqliteDatabase, booking: NewBooking): void {
  db.prepare(
    `INSERT INTO bookings (id, hold_id, user_id, seat_ids, created_at, idempotency_key)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    booking.id,
    booking.holdId,
    booking.userId,
    JSON.stringify(booking.seatIds),
    booking.createdAt,
    booking.idempotencyKey ?? null,
  );
}

export function findBookingByHoldId(
  db: SqliteDatabase,
  holdId: string,
): BookingRecord | null {
  const row = db.prepare("SELECT * FROM bookings WHERE hold_id = ?").get(holdId) as
    | BookingRow
    | undefined;
  return row ? toBooking(row) : null;
}

export function findBookingByUserAndKey(
  db: SqliteDatabase,
  userId: string,
  idempotencyKey: string,
): BookingRecord | null {
  const row = db
    .prepare("SELECT * FROM bookings WHERE user_id = ? AND idempotency_key = ?")
    .get(userId, idempotencyKey) as BookingRow | undefined;
  return row ? toBooking(row) : null;
}
