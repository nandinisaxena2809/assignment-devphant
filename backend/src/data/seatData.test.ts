import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ROWS, SEATS_PER_ROW, seatId } from "../../../shared/config";
import { loadSeatsFromFile, parseSeatData, type SeatDataResult } from "./seatData";

const seatsFile = fileURLToPath(new URL("../../../seats.json", import.meta.url));
const fixedNow = Date.parse("2026-12-11T00:00:00Z");

function loadRealFile(): SeatDataResult {
  return loadSeatsFromFile(seatsFile, fixedNow);
}

function findSeat(result: SeatDataResult, id: string) {
  return result.seats.find((seat) => seat.id === id);
}

describe("seat data loader", () => {
  it("builds a unique, in-bounds, valid seat list from the real file", () => {
    const result = loadRealFile();

    expect(result.seats.length).toBeGreaterThan(0);

    const ids = result.seats.map((seat) => seat.id);
    expect(new Set(ids).size).toBe(ids.length);

    for (const seat of result.seats) {
      expect(ROWS).toContain(seat.row);
      expect(seat.number).toBeGreaterThanOrEqual(1);
      expect(seat.number).toBeLessThanOrEqual(SEATS_PER_ROW);
      expect(seat.id).toBe(seatId(seat.row, seat.number));
      expect(Number.isInteger(seat.price)).toBe(true);
      expect(seat.price).toBeGreaterThan(0);
      expect(["available", "booked"]).toContain(seat.status);
    }
  });

  it("never creates seats outside rows A-D or numbers 1-8", () => {
    const result = loadRealFile();

    expect(findSeat(result, "E1")).toBeUndefined();
    expect(findSeat(result, "E2")).toBeUndefined();
    expect(findSeat(result, "D9")).toBeUndefined();

    const outOfLayout = result.seats.filter(
      (seat) => !ROWS.includes(seat.row) || seat.number < 1 || seat.number > SEATS_PER_ROW,
    );
    expect(outOfLayout).toEqual([]);
    expect(result.issues.some((issue) => issue.problem.includes("outside the configured layout"))).toBe(
      true,
    );
  });

  it("repairs unambiguous ids and string seat numbers", () => {
    const result = loadRealFile();

    expect(findSeat(result, "D1")?.number).toBe(1);
    expect(findSeat(result, "D3")?.number).toBe(3);
    expect(findSeat(result, "B4")?.number).toBe(4);
    expect(findSeat(result, " D3 ")).toBeUndefined();
    expect(findSeat(result, "D-1")).toBeUndefined();
  });

  it("replaces bad prices with the row base price and converts paise", () => {
    const result = loadRealFile();

    expect(findSeat(result, "A2")?.price).toBe(500); // "₹550" fallback
    expect(findSeat(result, "A5")?.price).toBe(500); // negative fallback
    expect(findSeat(result, "B1")?.price).toBe(400); // basePrice "400"
    expect(findSeat(result, "D1")?.price).toBe(200); // basePricePaise 20000
    expect(result.seats.every((seat) => seat.price > 0)).toBe(true);
  });

  it("treats SOLD and BROKEN as booked, and releases an expired HOLD", () => {
    const result = loadRealFile();

    expect(findSeat(result, "A7")?.status).toBe("booked");
    expect(findSeat(result, "B6")?.status).toBe("booked");
    expect(findSeat(result, "C5")?.status).toBe("available");
  });

  it("drops duplicate ids and keeps exactly one record per seat", () => {
    const result = loadRealFile();
    const a3Count = result.seats.filter((seat) => seat.id === "A3").length;
    const c4Count = result.seats.filter((seat) => seat.id === "C4").length;

    expect(a3Count).toBe(1);
    expect(c4Count).toBe(1);
    expect(result.issues.some((issue) => issue.problem.startsWith("Duplicate seat id"))).toBe(true);
  });

  it("drops records with a null id or an id from the wrong row", () => {
    const result = loadRealFile();

    // D6 has a null id and is dropped rather than guessed.
    expect(findSeat(result, "D6")).toBeUndefined();
    // The C2 record inside row B conflicts with row B seat 2, so it is dropped.
    // The real C2 record in row C survives.
    expect(findSeat(result, "C2")?.row).toBe("C");
  });

  it("reports missing seats without inventing them", () => {
    const result = loadRealFile();

    expect(result.missingSeatIds).toEqual(["B8", "D6"]);
    expect(findSeat(result, "B8")).toBeUndefined();
    expect(findSeat(result, "D6")).toBeUndefined();
  });

  it("never throws on completely malformed input", () => {
    const inputs: unknown[] = [null, [], "nope", { rows: "not an array" }, { rows: [null, 42] }];

    for (const input of inputs) {
      expect(() => parseSeatData(input, fixedNow)).not.toThrow();
      const result = parseSeatData(input, fixedNow);
      expect(result.seats).toEqual([]);
      expect(result.missingSeatIds).toHaveLength(ROWS.length * SEATS_PER_ROW);
    }
  });

  it("treats an unknown status and extra fields safely", () => {
    const result = parseSeatData(
      {
        venue: "Test",
        rows: [
          {
            row: "A",
            basePrice: 500,
            seats: [
              { id: "A1", seat: 1, status: "WEIRD", surprise: true },
              { id: "A2", seat: 2, status: "AVAILABLE" },
            ],
          },
        ],
      },
      fixedNow,
    );

    expect(findSeat(result, "A1")?.status).toBe("booked");
    expect(result.issues.some((issue) => issue.problem.includes("unknown"))).toBe(true);
    expect(result.issues.some((issue) => issue.problem.includes('"surprise"'))).toBe(true);
  });

  it("does not throw when the file is missing", () => {
    const result = loadSeatsFromFile("definitely-not-a-real-file.json", fixedNow);
    expect(result.seats).toEqual([]);
    expect(result.issues[0]?.problem).toContain("Could not read");
  });

  it("keeps the raw JSON readable for assertion sanity", () => {
    // Guards against accidentally editing the fixture into valid data.
    const raw = JSON.parse(readFileSync(seatsFile, "utf8")) as { rows: { row: string }[] };
    expect(raw.rows.map((row) => row.row)).toEqual(["A", "B", "C", "D", "E"]);
  });
});
