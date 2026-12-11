// Single source of truth for all business rules and shared constants.
// Both the backend and the frontend import from this file.

/** How long a hold lasts before it silently expires. */
export const HOLD_DURATION_MS = 120_000;

/** Maximum number of seats a single hold may request. */
export const MAX_SEATS_PER_HOLD = 4;

/** The theatre layout. Only these rows exist. */
export const ROWS = ["A", "B", "C", "D"] as const;

/** Number of seats in every row. Seat numbers are 1..SEATS_PER_ROW. */
export const SEATS_PER_ROW = 8;

/** How often the frontend refreshes the seat map. */
export const POLL_INTERVAL_MS = 2_500;

/**
 * How often the background sweeper releases expired holds.
 * This is housekeeping only; every read/write also checks expiry, so correctness
 * never depends on the sweeper running.
 */
export const SWEEP_INTERVAL_MS = 30_000;

/**
 * Used only when a row in seats.json has no usable price at all.
 * A row with a usable basePrice/basePricePaise never falls back to this.
 */
export const FALLBACK_BASE_PRICE = 500;

export type Row = (typeof ROWS)[number];

/** Canonical id for a seat, e.g. row "A" + number 2 -> "A2". */
export function seatId(row: string, number: number): string {
  return `${row}${number}`;
}

/** Every seat id that is allowed to exist, in display order. */
export function allSeatIds(): string[] {
  const ids: string[] = [];
  for (const row of ROWS) {
    for (let number = 1; number <= SEATS_PER_ROW; number++) {
      ids.push(seatId(row, number));
    }
  }
  return ids;
}
