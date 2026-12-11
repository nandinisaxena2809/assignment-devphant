import type { AddressInfo } from "node:net";
import { allAvailableSeats } from "../backend/src/testing/fixtures";
import { openDatabase } from "../backend/src/db/database";
import { seedSeats } from "../backend/src/db/seatRepository";
import { createApp } from "../backend/src/http/app";

const REQUEST_COUNT = 50;

async function main(): Promise<void> {
  const seatId = process.argv[2] ?? "A5";
  const db = openDatabase(":memory:");
  seedSeats(db, allAvailableSeats());

  const app = createApp({ db });
  const server = app.listen(0);

  try {
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/holds`;

    console.log(`Firing ${REQUEST_COUNT} simultaneous POST /holds for seat ${seatId}...`);

    const responses = await Promise.all(
      Array.from({ length: REQUEST_COUNT }, (_, index) =>
        fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-User-Id": `race-user-${index}`,
          },
          body: JSON.stringify({ seatIds: [seatId] }),
        }),
      ),
    );

    const bodies = await Promise.all(responses.map((response) => response.text()));
    const counts = new Map<number, number>();
    for (const response of responses) {
      counts.set(response.status, (counts.get(response.status) ?? 0) + 1);
    }

    console.log("");
    console.log(`Seat ${seatId}:`);
    for (const [status, count] of [...counts.entries()].sort((a, b) => a[0] - b[0])) {
      console.log(`  ${status}: ${count}`);
    }

    const firstConflict = responses.findIndex((response) => response.status === 409);
    if (firstConflict >= 0) {
      console.log(`  sample 409 body: ${bodies[firstConflict]}`);
    }

    const winners = counts.get(201) ?? 0;
    console.log("");
    console.log(
      winners === 1
        ? "PASS: exactly one request won the seat."
        : `FAIL: expected exactly one 201, got ${winners}.`,
    );
    if (winners !== 1) process.exitCode = 1;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
