export interface ApiSeat {
  id: string;
  row: string;
  number: number;
  price: number;
  status: "available" | "held" | "booked";
  heldByMe: boolean;
  expiresAt: string | null;
}

export interface SeatsResponse {
  serverTime: string;
  seats: ApiSeat[];
}

export interface HoldResponse {
  holdId: string;
  expiresAt: string;
  serverTime: string;
}

export interface BookingResponse {
  bookingId: string;
  holdId: string;
  seatIds: string[];
  confirmedAt: string;
  serverTime: string;
}

export class NetworkError extends Error {
  constructor() {
    super("Can't connect to the server.");
    this.name = "NetworkError";
  }
}

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

interface RequestOptions {
  method?: "GET" | "POST" | "DELETE";
  body?: unknown;
  idempotencyKey?: string;
}

async function apiRequest<T>(
  path: string,
  userId: string,
  { method = "GET", body, idempotencyKey }: RequestOptions = {},
): Promise<T> {
  const headers: Record<string, string> = { "X-User-Id": userId };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new NetworkError();
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    // 204 responses have no body; that is fine.
  }

  if (!response.ok) {
    if (
      typeof payload === "object" &&
      payload !== null &&
      "error" in payload &&
      typeof (payload as { error?: unknown }).error === "string"
    ) {
      throw new ApiError(response.status, (payload as { error: string }).error);
    }

    // The Vite dev proxy (and nginx in Docker) answers with HTML or an empty
    // body when the backend is unreachable. From the user's point of view that
    // is a connection failure, so use the exact offline message.
    throw new NetworkError();
  }

  return payload as T;
}

export function getSeats(userId: string): Promise<SeatsResponse> {
  return apiRequest<SeatsResponse>("/seats", userId);
}

export function createHold(userId: string, seatIds: string[]): Promise<HoldResponse> {
  return apiRequest<HoldResponse>("/holds", userId, {
    method: "POST",
    body: { seatIds },
  });
}

export function confirmHold(
  userId: string,
  holdId: string,
  idempotencyKey: string,
): Promise<BookingResponse> {
  return apiRequest<BookingResponse>(`/holds/${holdId}/confirm`, userId, {
    method: "POST",
    idempotencyKey,
  });
}

export function cancelHold(userId: string, holdId: string): Promise<void> {
  return apiRequest<void>(`/holds/${holdId}`, userId, { method: "DELETE" });
}
