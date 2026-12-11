import { fileURLToPath } from "node:url";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { HOLD_DURATION_MS } from "../../../shared/config";
import { loadSeatsFromFile } from "../data/seatData";
import { openDatabase, type SqliteDatabase } from "../db/database";
import { seedSeats } from "../db/seatRepository";
import { releaseExpiredHolds } from "../services/holdService";
import { allAvailableSeats } from "../testing/fixtures";
import { createApp } from "./app";

const databases: SqliteDatabase[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close();
  }
});

function harness(seats = allAvailableSeats()) {
  const db = openDatabase(":memory:");
  databases.push(db);
  seedSeats(db, seats);

  let currentTime = Date.parse("2026-12-11T10:00:00Z");
  const app = createApp({ db, now: () => currentTime });

  return {
    db,
    app,
    now: () => currentTime,
    advance: (ms: number) => {
      currentTime += ms;
    },
  };
}

function seatRow(db: SqliteDatabase, id: string) {
  return db
    .prepare("SELECT state, hold_id, expires_at FROM seats WHERE id = ?")
    .get(id) as { state: string; hold_id: string | null; expires_at: number | null };
}

describe("POST /holds", () => {
  it("creates a hold and returns holdId, expiresAt and serverTime", async () => {
    const { app, now } = harness();

    const response = await request(app)
      .post("/holds")
      .set("X-User-Id", "user-1")
      .send({ seatIds: ["A1", "A2"] });

    expect(response.status).toBe(201);
    expect(typeof response.body.holdId).toBe("string");
    expect(new Date(response.body.expiresAt).getTime()).toBe(now() + HOLD_DURATION_MS);
    expect(new Date(response.body.serverTime).getTime()).toBe(now());
  });

  it("returns 400 when X-User-Id is missing or blank", async () => {
    const { app } = harness();

    const missing = await request(app).post("/holds").send({ seatIds: ["A1"] });
    expect(missing.status).toBe(400);
    expect(missing.body).toEqual({ error: "Missing X-User-Id header" });

    const blank = await request(app)
      .post("/holds")
      .set("X-User-Id", "   ")
      .send({ seatIds: ["A1"] });
    expect(blank.status).toBe(400);
    expect(blank.body.error).toBe("Missing X-User-Id header");
  });

  it("lets exactly one of 50 simultaneous requests win the same seat", async () => {
    const { app, db } = harness();

    const responses = await Promise.all(
      Array.from({ length: 50 }, (_, index) =>
        request(app)
          .post("/holds")
          .set("X-User-Id", `racer-${index}`)
          .send({ seatIds: ["A5"] }),
      ),
    );

    const created = responses.filter((response) => response.status === 201);
    const conflicts = responses.filter((response) => response.status === 409);

    expect(created).toHaveLength(1);
    expect(conflicts).toHaveLength(49);
    for (const conflict of conflicts) {
      expect(conflict.body.error).toBe("Seat A5 is already held");
    }

    const count = db.prepare("SELECT COUNT(*) AS n FROM holds").get() as { n: number };
    expect(count.n).toBe(1);

    const seat = seatRow(db, "A5");
    expect(seat.state).toBe("held");
    expect(seat.hold_id).toBe(created[0]?.body.holdId);
  });

  it("holds all requested seats or none of them", async () => {
    const { app, db } = harness();

    const first = await request(app)
      .post("/holds")
      .set("X-User-Id", "owner")
      .send({ seatIds: ["A1"] });
    expect(first.status).toBe(201);

    const failed = await request(app)
      .post("/holds")
      .set("X-User-Id", "second-user")
      .send({ seatIds: ["A1", "A2"] });

    expect(failed.status).toBe(409);
    expect(failed.body.error).toBe("Seat A1 is already held");

    // The failed request must have rolled back both its hold row and any seat update.
    const failedHolds = db
      .prepare("SELECT COUNT(*) AS n FROM holds WHERE user_id = ?")
      .get("second-user") as { n: number };
    expect(failedHolds.n).toBe(0);
    expect(seatRow(db, "A2").state).toBe("available");

    // A2 is still free, so a clean single-seat request succeeds.
    const retry = await request(app)
      .post("/holds")
      .set("X-User-Id", "second-user")
      .send({ seatIds: ["A2"] });
    expect(retry.status).toBe(201);
  });

  it("treats a hold as dead at now >= expires_at without calling the sweeper", async () => {
    const { app, db, now, advance } = harness();

    const first = await request(app)
      .post("/holds")
      .set("X-User-Id", "user-1")
      .send({ seatIds: ["A5"] });
    expect(first.status).toBe(201);

    // One millisecond before expiry the seat is still held.
    advance(HOLD_DURATION_MS - 1);
    const tooEarly = await request(app)
      .post("/holds")
      .set("X-User-Id", "user-2")
      .send({ seatIds: ["A5"] });
    expect(tooEarly.status).toBe(409);

    // At exactly expires_at the seat is free again, with no GET /seats or sweeper.
    advance(1);
    const second = await request(app)
      .post("/holds")
      .set("X-User-Id", "user-3")
      .send({ seatIds: ["A5"] });
    expect(second.status).toBe(201);
    expect(seatRow(db, "A5").hold_id).toBe(second.body.holdId);

    // The old hold is expired, but the sweeper must not free the new hold's seat.
    const swept = releaseExpiredHolds(db, now());
    expect(swept.expiredHolds).toBe(1);
    expect(swept.releasedSeats).toBe(0);
    expect(seatRow(db, "A5").hold_id).toBe(second.body.holdId);
  });

  it("releases expired seats through the sweeper as housekeeping", async () => {
    const { app, db, now, advance } = harness();

    const held = await request(app)
      .post("/holds")
      .set("X-User-Id", "user-1")
      .send({ seatIds: ["A5"] });
    expect(held.status).toBe(201);

    advance(HOLD_DURATION_MS);
    const swept = releaseExpiredHolds(db, now());

    expect(swept.releasedSeats).toBe(1);
    expect(swept.expiredHolds).toBe(1);
    expect(seatRow(db, "A5")).toEqual({ state: "available", hold_id: null, expires_at: null });

    const retry = await request(app)
      .post("/holds")
      .set("X-User-Id", "user-2")
      .send({ seatIds: ["A5"] });
    expect(retry.status).toBe(201);
  });

  it("returns 409 for an already booked seat and names it", async () => {
    const { app, db } = harness();
    db.prepare("UPDATE seats SET state = 'booked' WHERE id = 'A7'").run();

    const response = await request(app)
      .post("/holds")
      .set("X-User-Id", "user-1")
      .send({ seatIds: ["A7"] });

    expect(response.status).toBe(409);
    expect(response.body).toEqual({ error: "Seat A7 is already booked" });
  });

  it("returns 400 for requests that break a rule", async () => {
    const { app } = harness();

    const cases = [
      { body: {}, error: "seatIds must be an array" },
      { body: { seatIds: [] }, error: "Choose at least one seat" },
      {
        body: { seatIds: ["A1", "A2", "A3", "A4", "A5"] },
        error: "You can hold at most 4 seats at once",
      },
      { body: { seatIds: ["A1", "A1"] }, error: "Seat A1 is listed more than once" },
      { body: { seatIds: ["E1"] }, error: "Seat E1 is not a valid seat" },
      { body: { seatIds: ["a1"] }, error: "Seat a1 is not a valid seat" },
      { body: { seatIds: [42] }, error: "Seat ids must be strings" },
    ];

    for (const testCase of cases) {
      const response = await request(app)
        .post("/holds")
        .set("X-User-Id", "user-1")
        .send(testCase.body);
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: testCase.error });
    }
  });

  it("rejects malformed JSON with an error body", async () => {
    const { app } = harness();

    const response = await request(app)
      .post("/holds")
      .set("X-User-Id", "user-1")
      .set("Content-Type", "application/json")
      .send('{"seatIds": [}');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "Request body must be valid JSON" });
  });

  it("requires X-User-Id on every request, including unknown routes", async () => {
    const { app } = harness();

    const response = await request(app).get("/does-not-exist");
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "Missing X-User-Id header" });
  });

  it("uses the cleaned real seat data: B8 does not exist and A7 is booked", async () => {
    const seatsFile = fileURLToPath(new URL("../../../seats.json", import.meta.url));
    const data = loadSeatsFromFile(seatsFile, Date.parse("2026-12-11T00:00:00Z"));
    const { app } = harness(data.seats);

    const missingSeat = await request(app)
      .post("/holds")
      .set("X-User-Id", "user-1")
      .send({ seatIds: ["B8"] });
    expect(missingSeat.status).toBe(400);
    expect(missingSeat.body).toEqual({ error: "Seat B8 does not exist" });

    const bookedSeat = await request(app)
      .post("/holds")
      .set("X-User-Id", "user-1")
      .send({ seatIds: ["A7"] });
    expect(bookedSeat.status).toBe(409);
    expect(bookedSeat.body).toEqual({ error: "Seat A7 is already booked" });
  });
});
