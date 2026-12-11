import { MAX_SEATS_PER_HOLD, ROWS, SEATS_PER_ROW } from "../../../shared/config";

export type HoldValidation =
  | { ok: true; seatIds: string[] }
  | { ok: false; error: string };

/** True only for canonical ids inside the configured layout, e.g. "A1", "D8". */
export function isValidSeatId(value: string): boolean {
  const match = /^([A-Z])([1-9][0-9]*)$/.exec(value);
  if (!match) return false;

  const row = match[1] as string;
  const number = Number(match[2]);
  return (ROWS as readonly string[]).includes(row) && number <= SEATS_PER_ROW;
}

/**
 * Pure request validation. Database state (is the seat actually free?) is checked
 * later inside the hold transaction.
 */
export function validateHoldRequest(body: unknown): HoldValidation {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be an object with seatIds" };
  }

  const seatIds = (body as { seatIds?: unknown }).seatIds;

  if (!Array.isArray(seatIds)) {
    return { ok: false, error: "seatIds must be an array" };
  }
  if (seatIds.length === 0) {
    return { ok: false, error: "Choose at least one seat" };
  }
  if (seatIds.length > MAX_SEATS_PER_HOLD) {
    return { ok: false, error: `You can hold at most ${MAX_SEATS_PER_HOLD} seats at once` };
  }

  const seen = new Set<string>();
  for (const rawId of seatIds) {
    if (typeof rawId !== "string") {
      return { ok: false, error: "Seat ids must be strings" };
    }
    if (!isValidSeatId(rawId)) {
      return { ok: false, error: `Seat ${rawId} is not a valid seat` };
    }
    if (seen.has(rawId)) {
      return { ok: false, error: `Seat ${rawId} is listed more than once` };
    }
    seen.add(rawId);
  }

  return { ok: true, seatIds: seatIds as string[] };
}
