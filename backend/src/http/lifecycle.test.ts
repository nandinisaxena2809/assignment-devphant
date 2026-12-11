import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { HOLD_DURATION_MS } from "../../../shared/config";
import { loadSeatsFromFile } from "../data/seatData";
import { allAvailableSeats } from "../testing/fixtures";
import { createHarness, type Harness } from "../testing/harness";

const harnesses: Harness[] = [];

afterEach(() => {
  for (const harness of harnesses.splice(0)) {
    harness.db.close();
  }
});

function harness(): Harness {
  const created = createHarness();
  harnesses.push(created);
  return created;
}

interface ApiSeat {
  id: string;
  row: string;
  number: number;
  status: "available" | "held" | "booked";
  heldByMe: boolean;
  expiresAt: string | null;
}

function seatFrom(body: { seats: ApiSeat[] }, id: string): ApiSeat {
  const seat = body.seats.find((candidate) => candidate.id === id);
  if (!seat) throw new Error(`Seat ${id} missing from response`);
  return seat;
}

async function hold(
  app: Harness["app"],
  userId: string,
  seatIds: string[],
  idempotencyKey?: string,
) {
  return request(app).post("/holds").set("X-User-Id", userId).send({ seatIds });
}

describe("GET /seats", () => {
  it("returns every seat with serverTime and the effective state", async () => {
    const { app, now } = harness();

    const response = await request(app).get("/seats").set("X-User-Id", "user-1");

    expect(response.status).toBe(200);
    expect(new Date(response.body.serverTime).getTime()).toBe(now());
    expect(response.body.seats).toHaveLength(32);

    const a1 = seatFrom(response.body, "A1");
    expect(a1).toMatchObject({
      id: "A1",
      row: "A",
      number: 1,
      status: "available",
      heldByMe: false,
      expiresAt: null,
    });
  });

  it("shows heldByMe only to the owner and expires without a sweeper call", async () => {
    const { app, now, advance } = harness();

    const created = await hold(app, "owner", ["A5"]);
    expect(created.status).toBe(201);

    const asOwner = await request(app).get("/seats").set("X-User-Id", "owner");
    expect(seatFrom(asOwner.body, "A5")).toMatchObject({
      status: "held",
      heldByMe: true,
      expiresAt: new Date(now() + HOLD_DURATION_MS).toISOString(),
    });

    const asOther = await request(app).get("/seats").set("X-User-Id", "other");
    expect(seatFrom(asOther.body, "A5")).toMatchObject({
      status: "held",
      heldByMe: false,
    });

    advance(HOLD_DURATION_MS);
    const afterExpiry = await request(app).get("/seats").set("X-User-Id", "owner");
    expect(seatFrom(afterExpiry.body, "A5")).toMatchObject({
      status: "available",
      heldByMe: false,
      expiresAt: null,
    });
  });

  it("only exposes the cleaned layout from the real data file", async () => {
    const seatsFile = fileURLToPath(new URL("../../../seats.json", import.meta.url));
    const data = loadSeatsFromFile(seatsFile, Date.parse("2026-12-11T00:00:00Z"));

    const { app } = harnessWith(data.seats);
    const response = await request(app).get("/seats").set("X-User-Id", "user-1");
    const ids = (response.body.seats as ApiSeat[]).map((seat) => seat.id);

    expect(response.status).toBe(200);
    expect(ids).toHaveLength(30);
    expect(ids).not.toContain("B8");
    expect(ids).not.toContain("D6");
    expect(ids).not.toContain("E1");
    expect(ids).not.toContain("D9");
    expect(ids.every((id) => /^[A-D][1-8]$/.test(id))).toBe(true);
    expect(seatFrom(response.body, "A7").status).toBe("booked");
    expect(seatFrom(response.body, "B6").status).toBe("booked");
  });
});

function harnessWith(seats: ReturnType<typeof allAvailableSeats>): Harness {
  const created = createHarness(seats);
  harnesses.push(created);
  return created;
}

describe("confirm and cancel", () => {
  it("confirms once and returns the same booking for repeat confirms", async () => {
    const { app, db } = harness();
    const created = await hold(app, "user-1", ["A1", "A2"]);
    expect(created.status).toBe(201);

    const first = await request(app)
      .post(`/holds/${created.body.holdId}/confirm`)
      .set("X-User-Id", "user-1")
      .set("Idempotency-Key", "confirm-key");

    expect(first.status).toBe(200);
    expect(first.body.holdId).toBe(created.body.holdId);
    expect(first.body.seatIds).toEqual(["A1", "A2"]);
    expect(typeof first.body.bookingId).toBe("string");
    expect(typeof first.body.confirmedAt).toBe("string");

    const second = await request(app)
      .post(`/holds/${created.body.holdId}/confirm`)
      .set("X-User-Id", "user-1")
      .set("Idempotency-Key", "confirm-key");

    expect(second.status).toBe(200);
    expect(second.body.bookingId).toBe(first.body.bookingId);

    const count = db.prepare("SELECT COUNT(*) AS n FROM bookings").get() as { n: number };
    expect(count.n).toBe(1);

    const seats = await request(app).get("/seats").set("X-User-Id", "user-1");
    expect(seatFrom(seats.body, "A1").status).toBe("booked");
    expect(seatFrom(seats.body, "A2").status).toBe("booked");
  });

  it("handles many simultaneous double-clicks without a second booking", async () => {
    const { app, db } = harness();
    const created = await hold(app, "user-1", ["A1"]);
    expect(created.status).toBe(201);

    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        request(app)
          .post(`/holds/${created.body.holdId}/confirm`)
          .set("X-User-Id", "user-1")
          .set("Idempotency-Key", "double-click"),
      ),
    );

    expect(responses.every((response) => response.status === 200)).toBe(true);
    const bookingIds = new Set(responses.map((response) => response.body.bookingId));
    expect(bookingIds.size).toBe(1);

    const count = db.prepare("SELECT COUNT(*) AS n FROM bookings").get() as { n: number };
    expect(count.n).toBe(1);
  });

  it("returns 410 after expiry and frees the seats", async () => {
    const { app, advance } = harness();
    const created = await hold(app, "user-1", ["A5"]);
    expect(created.status).toBe(201);

    advance(HOLD_DURATION_MS);
    const expired = await request(app)
      .post(`/holds/${created.body.holdId}/confirm`)
      .set("X-User-Id", "user-1");

    expect(expired.status).toBe(410);
    expect(expired.body.error).toContain(created.body.holdId);

    const seats = await request(app).get("/seats").set("X-User-Id", "user-1");
    expect(seatFrom(seats.body, "A5").status).toBe("available");

    const retry = await hold(app, "user-2", ["A5"]);
    expect(retry.status).toBe(201);
  });

  it("returns 403 for someone else's hold and 404 for an unknown one", async () => {
    const { app } = harness();
    const created = await hold(app, "owner", ["A1"]);
    expect(created.status).toBe(201);

    const otherConfirm = await request(app)
      .post(`/holds/${created.body.holdId}/confirm`)
      .set("X-User-Id", "intruder");
    expect(otherConfirm.status).toBe(403);
    expect(otherConfirm.body.error).toContain(created.body.holdId);

    const otherDelete = await request(app)
      .delete(`/holds/${created.body.holdId}`)
      .set("X-User-Id", "intruder");
    expect(otherDelete.status).toBe(403);

    const unknownConfirm = await request(app)
      .post("/holds/does-not-exist/confirm")
      .set("X-User-Id", "owner");
    expect(unknownConfirm.status).toBe(404);

    const unknownDelete = await request(app)
      .delete("/holds/does-not-exist")
      .set("X-User-Id", "owner");
    expect(unknownDelete.status).toBe(404);

    const ownerConfirm = await request(app)
      .post(`/holds/${created.body.holdId}/confirm`)
      .set("X-User-Id", "owner");
    expect(ownerConfirm.status).toBe(200);
  });

  it("cancels an active hold, frees the seats and is idempotent", async () => {
    const { app } = harness();
    const created = await hold(app, "user-1", ["A1"]);
    expect(created.status).toBe(201);

    const cancelled = await request(app)
      .delete(`/holds/${created.body.holdId}`)
      .set("X-User-Id", "user-1");
    expect(cancelled.status).toBe(204);

    const seats = await request(app).get("/seats").set("X-User-Id", "user-1");
    expect(seatFrom(seats.body, "A1").status).toBe("available");

    const again = await request(app)
      .delete(`/holds/${created.body.holdId}`)
      .set("X-User-Id", "user-1");
    expect(again.status).toBe(204);

    const newOwner = await hold(app, "user-2", ["A1"]);
    expect(newOwner.status).toBe(201);
  });

  it("refuses to cancel a confirmed booking", async () => {
    const { app } = harness();
    const created = await hold(app, "user-1", ["A1"]);
    const confirmed = await request(app)
      .post(`/holds/${created.body.holdId}/confirm`)
      .set("X-User-Id", "user-1");
    expect(confirmed.status).toBe(200);

    const cancelled = await request(app)
      .delete(`/holds/${created.body.holdId}`)
      .set("X-User-Id", "user-1");
    expect(cancelled.status).toBe(403);
  });

  it("rejects reuse of an Idempotency-Key for a different booking", async () => {
    const { app } = harness();
    const first = await hold(app, "user-1", ["A1"]);
    const firstConfirm = await request(app)
      .post(`/holds/${first.body.holdId}/confirm`)
      .set("X-User-Id", "user-1")
      .set("Idempotency-Key", "shared-key");
    expect(firstConfirm.status).toBe(200);

    const second = await hold(app, "user-1", ["A2"]);
    expect(second.status).toBe(201);
    const secondConfirm = await request(app)
      .post(`/holds/${second.body.holdId}/confirm`)
      .set("X-User-Id", "user-1")
      .set("Idempotency-Key", "shared-key");

    expect(secondConfirm.status).toBe(409);
  });
});

describe("hold policy", () => {
  it("rejects a second active hold for the same user, then allows it after cancel", async () => {
    const { app } = harness();
    const first = await hold(app, "user-1", ["A1"]);
    expect(first.status).toBe(201);

    const second = await hold(app, "user-1", ["A2"]);
    expect(second.status).toBe(400);
    expect(second.body.error).toContain("You already have an active hold");
    expect(second.body.error).toContain(first.body.holdId);

    await request(app)
      .delete(`/holds/${first.body.holdId}`)
      .set("X-User-Id", "user-1");

    const retry = await hold(app, "user-1", ["A4"]);
    expect(retry.status).toBe(201);
  });

  it("does not let an expired hold block the same user", async () => {
    const { app, advance } = harness();
    const first = await hold(app, "user-1", ["A4"]);
    expect(first.status).toBe(201);

    advance(HOLD_DURATION_MS);
    const second = await hold(app, "user-1", ["A5"]);
    expect(second.status).toBe(201);
  });
});

describe("restart", () => {
  it("keeps bookings and idempotent confirm after reopening the database", async () => {
    const directory = mkdtempSync(join(tmpdir(), "seathold-http-"));
    const file = join(directory, "restart.db");
    let first: Harness | null = null;
    let second: Harness | null = null;

    try {
      first = createHarness(allAvailableSeats(), file);
      const created = await hold(first.app, "user-1", ["A4"]);
      expect(created.status).toBe(201);

      const confirmed = await request(first.app)
        .post(`/holds/${created.body.holdId}/confirm`)
        .set("X-User-Id", "user-1");
      expect(confirmed.status).toBe(200);
      const bookingId = confirmed.body.bookingId as string;
      first.db.close();
      first = null;

      // A fresh process/connection seeds the same metadata but keeps live state.
      second = createHarness(allAvailableSeats(), file);

      const seats = await request(second.app).get("/seats").set("X-User-Id", "user-1");
      expect(seatFrom(seats.body, "A4").status).toBe("booked");

      const replay = await request(second.app)
        .post(`/holds/${created.body.holdId}/confirm`)
        .set("X-User-Id", "user-1");
      expect(replay.status).toBe(200);
      expect(replay.body.bookingId).toBe(bookingId);
    } finally {
      first?.db.close();
      second?.db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps an active hold usable after reopening the database", async () => {
    const directory = mkdtempSync(join(tmpdir(), "seathold-http-"));
    const file = join(directory, "active-hold.db");
    let first: Harness | null = null;
    let second: Harness | null = null;

    try {
      first = createHarness(allAvailableSeats(), file);
      const created = await hold(first.app, "user-1", ["C6"]);
      expect(created.status).toBe(201);
      first.db.close();
      first = null;

      // Decision (c): the hold keeps its absolute expiry across a restart.
      second = createHarness(allAvailableSeats(), file);

      const seats = await request(second.app).get("/seats").set("X-User-Id", "user-1");
      expect(seatFrom(seats.body, "C6")).toMatchObject({
        status: "held",
        heldByMe: true,
      });

      const confirmed = await request(second.app)
        .post(`/holds/${created.body.holdId}/confirm`)
        .set("X-User-Id", "user-1");
      expect(confirmed.status).toBe(200);

      const after = await request(second.app).get("/seats").set("X-User-Id", "user-1");
      expect(seatFrom(after.body, "C6").status).toBe("booked");
    } finally {
      first?.db.close();
      second?.db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("headers", () => {
  it("requires X-User-Id on every endpoint", async () => {
    const { app } = harness();
    const responses = await Promise.all([
      request(app).get("/seats"),
      request(app).post("/holds").send({ seatIds: ["A1"] }),
      request(app).post("/holds/x/confirm"),
      request(app).delete("/holds/x"),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: "Missing X-User-Id header" });
    }
  });
});
