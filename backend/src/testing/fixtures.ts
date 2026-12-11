import { ROWS, SEATS_PER_ROW, seatId } from "../../../shared/config";
import type { CleanSeat } from "../data/seatData";

/** A full, clean 32-seat theatre with every seat available. */
export function allAvailableSeats(): CleanSeat[] {
  const seats: CleanSeat[] = [];
  for (const row of ROWS) {
    for (let number = 1; number <= SEATS_PER_ROW; number++) {
      seats.push({ id: seatId(row, number), row, number, price: 500, status: "available" });
    }
  }
  return seats;
}
