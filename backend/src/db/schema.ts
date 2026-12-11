import type { SqliteDatabase } from "./database";

/**
 * Creates the three tables the assignment asks for.
 *
 * seats is also the live inventory: it holds the current state so a hold can be
 * claimed with one conditional UPDATE. holds and bookings are append-only history.
 */
export function applySchema(db: SqliteDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS seats (
      id          TEXT PRIMARY KEY,
      row         TEXT NOT NULL,
      number      INTEGER NOT NULL,
      price       INTEGER NOT NULL CHECK (price > 0),
      state       TEXT NOT NULL CHECK (state IN ('available', 'held', 'booked')),
      hold_id     TEXT,
      expires_at  INTEGER,
      booking_id  TEXT,
      UNIQUE (row, number)
    );

    CREATE INDEX IF NOT EXISTS idx_seats_state ON seats (state);
    CREATE INDEX IF NOT EXISTS idx_seats_hold ON seats (hold_id);

    CREATE TABLE IF NOT EXISTS holds (
      id          TEXT PRIMARY KEY,
      user_id     TEXT NOT NULL,
      seat_ids    TEXT NOT NULL,          -- JSON array, keeps the assignment's shape
      created_at  INTEGER NOT NULL,
      expires_at  INTEGER NOT NULL,      -- absolute epoch milliseconds
      status      TEXT NOT NULL CHECK (status IN ('active', 'confirmed', 'cancelled', 'expired'))
    );

    CREATE INDEX IF NOT EXISTS idx_holds_status_expiry ON holds (status, expires_at);

    CREATE TABLE IF NOT EXISTS bookings (
      id               TEXT PRIMARY KEY,
      hold_id          TEXT NOT NULL UNIQUE,
      user_id          TEXT NOT NULL,
      seat_ids         TEXT NOT NULL,    -- JSON array
      created_at       INTEGER NOT NULL,
      idempotency_key  TEXT,
      FOREIGN KEY (hold_id) REFERENCES holds (id)
    );

    -- NULL keys are allowed and ignored, so this only enforces real retry keys.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bookings_idempotency
      ON bookings (user_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;
  `);
}
