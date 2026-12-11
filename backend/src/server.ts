import { fileURLToPath } from "node:url";
import { loadSeatsFromFile, summarizeSeatData } from "./data/seatData";
import { defaultDatabasePath, openDatabase } from "./db/database";
import { seedSeats } from "./db/seatRepository";
import { createApp } from "./http/app";
import { releaseExpiredHolds, startHoldSweeper } from "./services/holdService";

// 1. Read and clean the seat file. The summary explains every repair/drop.
const seatsFile = fileURLToPath(new URL("../../seats.json", import.meta.url));
const seatData = loadSeatsFromFile(seatsFile);
for (const line of summarizeSeatData(seatData)) {
  console.log(line);
}

// 2. Open the on-disk database, create tables and import missing seat metadata.
const dbPath = defaultDatabasePath();
const db = openDatabase(dbPath);
seedSeats(db, seatData.seats);
releaseExpiredHolds(db, Date.now()); // tidy anything left over from a previous run
console.log(`[db] ${dbPath}`);

// 3. Start HTTP and the optional housekeeping sweeper.
const port = Number(process.env.PORT ?? 3000);
const app = createApp({ db });
const server = app.listen(port, () => {
  console.log(`[server] listening on http://localhost:${port}`);
});
const stopSweeper = startHoldSweeper(db);

function shutdown(): void {
  stopSweeper();
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
