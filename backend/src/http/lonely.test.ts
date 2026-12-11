import { fileURLToPath } from "node:url";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { loadSeatsFromFile } from "../data/seatData";
import { createHarness, type Harness } from "../testing/harness";

const harnesses: Harness[] = [];

afterEach(() => {
  for (const harness of harnesses.splice(0)) {
    harness.db.close();
  }
});

function harness(seats?: Parameters<typeof createHarness>[0]): Harness {
  const created = createHarness(seats);
  harnesses.push(created);
  return created;
}

function realSeats() {
  const seatsFile = fileURLToPath(new URL("../../../seats.json", import.meta.url));
  return loadSeatsFromFile(seatsFile, Date.parse("2026-12-11T00:00:00Z")).seats;
}

async function hold(app: Harness["app"], userId: string, seatIds: string[]) {
  return request(app).post("/holds").set("X-User-Id", userId).send({ seatIds });
}

describe("Rule 2: lonely seat", () => {
  it("rejects A3 after A1 is held because A2 would be alone", async () => {
    const { app } = harness();
    const blocker = await hold(app, "blocker", ["A1"]);
    expect(blocker.status).toBe(201);

    const rejected = await hold(app, "user-2", ["A3"]);

    expect(rejected.status).toBe(400);
    expect(rejected.body).toEqual({ error: "This would leave seat A2 alone." });
  });

  it("allows A2 after A1 is held", async () => {
    const { app } = harness();
    expect((await hold(app, "blocker", ["A1"])).status).toBe(201);

    const allowed = await hold(app, "user-2", ["A2"]);

    expect(allowed.status).toBe(201);
    expect(typeof allowed.body.holdId).toBe("string");
  });

  it("allows A2 and A3 together after A1 is held", async () => {
    const { app } = harness();
    expect((await hold(app, "blocker", ["A1"])).status).toBe(201);

    const allowed = await hold(app, "user-2", ["A2", "A3"]);

    expect(allowed.status).toBe(201);
  });

  it("rejects A7 because the row edge would leave A8 alone", async () => {
    const { app } = harness();

    const rejected = await hold(app, "user-1", ["A7"]);

    expect(rejected.status).toBe(400);
    expect(rejected.body).toEqual({ error: "This would leave seat A8 alone." });
  });

  it("does not reject because of a seat that was already lonely before the request", async () => {
    const { app, db } = harness();
    // A1 and A3 booked makes A2 lonely before any request in this test.
    db.prepare("UPDATE seats SET state = 'booked' WHERE id IN ('A1', 'A3')").run();

    const allowed = await hold(app, "user-1", ["A8"]);

    expect(allowed.status).toBe(201);
  });

  it("treats the missing D6 seat as taken for its neighbours", async () => {
    const { app } = harness(realSeats());

    const rejected = await hold(app, "user-1", ["D4"]);

    expect(rejected.status).toBe(400);
    expect(rejected.body).toEqual({ error: "This would leave seat D5 alone." });
  });

  it("allows B7, which was already lonely beside booked B6 and missing B8", async () => {
    const { app } = harness(realSeats());

    const allowed = await hold(app, "user-1", ["B7"]);

    expect(allowed.status).toBe(201);
  });
});
