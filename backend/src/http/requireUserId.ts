import type { NextFunction, Request, Response } from "express";

/**
 * User identity is a header, not a login. Every API request must carry it;
 * a missing/blank header is a 400 before any route sees the request.
 */
export function requireUserId(req: Request, res: Response, next: NextFunction): void {
  const raw = req.header("X-User-Id");
  const userId = typeof raw === "string" ? raw.trim() : "";

  if (userId === "") {
    res.status(400).json({ error: "Missing X-User-Id header" });
    return;
  }

  res.locals.userId = userId;
  next();
}
