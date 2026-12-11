import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openDatabase } from "./database";
import { insertBooking, findBookingByHoldId } from "./bookingRepository";
import { seedSeats } from "./seatRepository";
import { allAvailableSeats } from "../testing/fixtures";

describe("on-disk database", () => {
  it("keeps a booking after the database is closed and reopened", () => {
    const directory = mkdtempSync(join(tmpdir(), "seathold-"));
    const file = join(directory, "test.db");
    const now = Date.parse("2026-12-11T10:00:00Z");

    try {
      let db = openDatabase(file);
      seedSeats(db, allAvailableSeats());
      db.prepare(
        `INSERT INTO holds (id, user_id, seat_ids, created_at, expires_at, status)
         VALUES (?, ?, ?, ?, ?, 'confirmed')`,
      ).run("hold-1", "user-1", JSON.stringify(["A1"]), now, now + 1_000);
      insertBooking(db, {
        id: "booking-1",
        holdId: "hold-1",
        userId: "user-1",
        seatIds: ["A1"],
        createdAt: now,
        idempotencyKey: "retry-key",
      });
      db.close();

      // A brand-new connection simulates a server restart.
      db = openDatabase(file);
      const booking = findBookingByHoldId(db, "hold-1");
      expect(booking).not.toBeNull();
      expect(booking?.id).toBe("booking-1");
      expect(booking?.seatIds).toEqual(["A1"]);
      expect(booking?.idempotencyKey).toBe("retry-key");
      db.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
