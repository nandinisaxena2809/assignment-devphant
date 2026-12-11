import type { NextFunction, Request, Response } from "express";

/** An error with an HTTP status that is safe to show to the caller. */
export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

export function errorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message });
    return;
  }

  const status = (error as { status?: unknown } | null)?.status;
  if (error instanceof SyntaxError && status === 400) {
    res.status(400).json({ error: "Request body must be valid JSON" });
    return;
  }

  console.error("[http] Unhandled error:", error);
  res.status(500).json({ error: "Something went wrong on the server" });
}
