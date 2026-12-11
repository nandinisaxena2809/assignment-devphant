import { SEATS_PER_ROW, seatId } from "./config";

export type SeatOccupancy = "available" | "taken";

/** One row's occupancy, keyed by canonical seat id (e.g. "A1"). */
export interface RowState {
  row: string;
  seats: Record<string, SeatOccupancy>;
}

/** Returns the available seats that are lonely in the supplied occupancy map. */
function lonelySeatIds(row: string, seats: Record<string, SeatOccupancy>): string[] {
  const lonely: string[] = [];

  for (let number = 1; number <= SEATS_PER_ROW; number++) {
    const id = seatId(row, number);
    if (seats[id] !== "available") continue;

    // A missing neighbour (or the row edge) counts as taken. This matches the
    // decision that a seat absent from seats.json must never be sold.
    const left =
      number === 1 ? "taken" : (seats[seatId(row, number - 1)] ?? "taken");
    const right =
      number === SEATS_PER_ROW ? "taken" : (seats[seatId(row, number + 1)] ?? "taken");

    if (left === "taken" && right === "taken") {
      lonely.push(id);
    }
  }

  return lonely;
}

/**
 * Pure Rule 2 check. `requestedSeats` are treated as taken, then any seat that is
 * lonely afterwards but was not lonely before is returned. Existing lonely seats
 * therefore never block a request on their own.
 *
 * Shared by the backend (rejection) and the frontend (pre-Hold warning).
 */
export function findNewLonelySeat(
  rowState: RowState,
  requestedSeats: readonly string[],
): string | null {
  const before = rowState.seats;
  const after: Record<string, SeatOccupancy> = { ...before };

  for (const id of requestedSeats) {
    if (id in after) after[id] = "taken";
  }

  const alreadyLonely = new Set(lonelySeatIds(rowState.row, before));

  for (const id of lonelySeatIds(rowState.row, after)) {
    if (!alreadyLonely.has(id)) return id;
  }

  return null;
}
