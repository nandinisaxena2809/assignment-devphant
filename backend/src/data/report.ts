import { fileURLToPath } from "node:url";
import { loadSeatsFromFile, summarizeSeatData } from "./seatData";

// Run with `npm run data:report` from the repo root.
const seatsFile = fileURLToPath(new URL("../../../seats.json", import.meta.url));
const result = loadSeatsFromFile(seatsFile);

for (const line of summarizeSeatData(result)) {
  console.log(line);
}
