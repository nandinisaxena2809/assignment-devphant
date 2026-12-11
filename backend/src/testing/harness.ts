import type { Express } from "express";
import type { CleanSeat } from "../data/seatData";
import { openDatabase, type SqliteDatabase } from "../db/database";
import { seedSeats } from "../db/seatRepository";
import { createApp } from "../http/app";
import { allAvailableSeats } from "./fixtures";

export interface Harness {
  db: SqliteDatabase;
  app: Express;
  now: () => number;
  advance: (ms: number) => void;
}

/** In-memory app with an injectable clock. Pass a filename for restart tests. */
export function createHarness(
  seats: CleanSeat[] = allAvailableSeats(),
  filename = ":memory:",
): Harness {
  const db = openDatabase(filename);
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
