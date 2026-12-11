import express, { type Express } from "express";
import { validateHoldRequest } from "../core/holdRules";
import type { SqliteDatabase } from "../db/database";
import { listSeats } from "../db/seatRepository";
import { cancelHold, confirmHold, createHold } from "../services/holdService";
import { HttpError, errorHandler } from "./errors";
import { requireUserId } from "./requireUserId";

export interface AppOptions {
  db: SqliteDatabase;
  /** Injectable clock keeps expiry tests deterministic. */
  now?: () => number;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export function createApp({ db, now = Date.now }: AppOptions): Express {
  const app = express();

  // Identity is checked before body parsing so every request follows the same rule.
  app.use(requireUserId);
  app.use(express.json());

  app.get("/seats", (_req, res, next) => {
    try {
      const serverTime = now();
      const userId = res.locals.userId as string;
      const seats = listSeats(db, serverTime).map((seat) => ({
        id: seat.id,
        row: seat.row,
        number: seat.number,
        price: seat.price,
        status: seat.state,
        heldByMe: seat.state === "held" && seat.holdUserId === userId,
        expiresAt: seat.expiresAt === null ? null : iso(seat.expiresAt),
      }));

      res.json({ serverTime: iso(serverTime), seats });
    } catch (error) {
      next(error);
    }
  });

  app.post("/holds", (req, res, next) => {
    try {
      const validation = validateHoldRequest(req.body);
      if (!validation.ok) {
        throw new HttpError(400, validation.error);
      }

      const serverTime = now();
      const userId = res.locals.userId as string;
      const hold = createHold(db, userId, validation.seatIds, serverTime);

      res.status(201).json({
        holdId: hold.holdId,
        expiresAt: iso(hold.expiresAt),
        serverTime: iso(serverTime),
      });
    } catch (error) {
      next(error);
    }
  });

  app.post("/holds/:holdId/confirm", (req, res, next) => {
    try {
      const rawKey = req.header("Idempotency-Key");
      const idempotencyKey =
        typeof rawKey === "string" && rawKey.trim() !== "" ? rawKey.trim() : null;

      const serverTime = now();
      const userId = res.locals.userId as string;
      const booking = confirmHold(db, userId, req.params.holdId, serverTime, idempotencyKey);

      res.status(200).json({
        bookingId: booking.bookingId,
        holdId: booking.holdId,
        seatIds: booking.seatIds,
        confirmedAt: iso(booking.confirmedAt),
        serverTime: iso(serverTime),
      });
    } catch (error) {
      next(error);
    }
  });

  app.delete("/holds/:holdId", (req, res, next) => {
    try {
      const serverTime = now();
      const userId = res.locals.userId as string;
      cancelHold(db, userId, req.params.holdId, serverTime);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  app.use(errorHandler);
  return app;
}
