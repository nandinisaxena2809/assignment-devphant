import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  MAX_SEATS_PER_HOLD,
  POLL_INTERVAL_MS,
  ROWS,
  SEATS_PER_ROW,
  seatId,
} from "../../shared/config";
import { findNewLonelySeat, type RowState } from "../../shared/lonely";
import {
  ApiError,
  NetworkError,
  cancelHold,
  confirmHold,
  createHold,
  getSeats,
  type ApiSeat,
} from "./api";

const USER_ID_KEY = "seathold.userId";
const HOLD_KEY = "seathold.hold";

const MESSAGES = {
  offline: "Can't connect to the server.",
  expired: "Your time ran out. The seats are free again.",
  confirmed: "Booking confirmed!",
  taken: (seat: string) => `Sorry, seat ${seat} was just taken by someone else.`,
};

interface StoredHold {
  holdId: string;
  expiresAt: string;
  seatIds: string[];
}

interface Message {
  text: string;
  kind: "info" | "success" | "error";
}

function getOrCreateUserId(): string {
  const existing = localStorage.getItem(USER_ID_KEY);
  if (existing) return existing;

  const id = crypto.randomUUID
    ? crypto.randomUUID()
    : `user-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  localStorage.setItem(USER_ID_KEY, id);
  return id;
}

function isStoredHold(value: unknown): value is StoredHold {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<StoredHold>;
  return (
    typeof candidate.holdId === "string" &&
    typeof candidate.expiresAt === "string" &&
    Array.isArray(candidate.seatIds) &&
    candidate.seatIds.every((id) => typeof id === "string")
  );
}

function readStoredHold(): StoredHold | null {
  try {
    const raw = localStorage.getItem(HOLD_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isStoredHold(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function formatCountdown(ms: number): string {
  const totalSeconds = Math.ceil(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")} left`;
}

function extractSeatId(message: string): string | null {
  return /Seat ([A-D][1-8])/.exec(message)?.[1] ?? null;
}

function buildRowStates(seats: ApiSeat[]): RowState[] {
  const byId = new Map(seats.map((seat) => [seat.id, seat]));

  return ROWS.map((row) => {
    const rowSeats: RowState["seats"] = {};
    for (let number = 1; number <= SEATS_PER_ROW; number++) {
      const id = seatId(row, number);
      const seat = byId.get(id);
      // A seat missing from seats.json counts as taken for Rule 2.
      rowSeats[id] = seat?.status === "available" ? "available" : "taken";
    }
    return { row, seats: rowSeats };
  });
}

function describeSeat(
  seat: ApiSeat,
  selected: boolean,
  heldByMe: boolean,
): string {
  if (selected) return "selected";
  if (heldByMe) return "held by you";
  if (seat.status === "booked") return "booked";
  if (seat.status === "held") return "held by someone else";
  return "available";
}

export default function App() {
  const [userId] = useState<string>(getOrCreateUserId);
  const [seats, setSeats] = useState<ApiSeat[]>([]);
  const [selection, setSelection] = useState<string[]>([]);
  const [myHold, setMyHold] = useState<StoredHold | null>(readStoredHold);
  const [message, setMessage] = useState<Message | null>(null);
  const [busy, setBusy] = useState(false);
  const [clockReady, setClockReady] = useState(false);
  const [remainingMs, setRemainingMs] = useState(0);
  const serverOffsetRef = useRef(0);

  const seatById = useMemo(() => new Map(seats.map((seat) => [seat.id, seat])), [seats]);

  // Ignore selected ids that became unavailable before the user pressed Hold.
  const effectiveSelection = useMemo(
    () => selection.filter((id) => seatById.get(id)?.status === "available"),
    [selection, seatById],
  );

  const rowStates = useMemo(() => buildRowStates(seats), [seats]);

  const lonelyWarning = useMemo(() => {
    if (myHold) return null;
    for (const rowState of rowStates) {
      const lonely = findNewLonelySeat(rowState, effectiveSelection);
      if (lonely) return lonely;
    }
    return null;
  }, [rowStates, effectiveSelection, myHold]);

  const refreshSeats = useCallback(async () => {
    try {
      const data = await getSeats(userId);
      serverOffsetRef.current = Date.parse(data.serverTime) - Date.now();
      setSeats(data.seats);
      setClockReady(true);
      setMessage((current) => (current?.text === MESSAGES.offline ? null : current));
    } catch (error) {
      if (error instanceof NetworkError) {
        setMessage({ text: MESSAGES.offline, kind: "error" });
      } else if (error instanceof ApiError) {
        setMessage({ text: error.message, kind: "error" });
      }
    }
  }, [userId]);

  // Poll so another browser's hold/booking appears within roughly 3 seconds.
  useEffect(() => {
    void refreshSeats();
    const timer = window.setInterval(() => {
      void refreshSeats();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [refreshSeats]);

  // Remember the hold so a page reload can still confirm it.
  useEffect(() => {
    if (myHold) localStorage.setItem(HOLD_KEY, JSON.stringify(myHold));
    else localStorage.removeItem(HOLD_KEY);
  }, [myHold]);

  // Countdown uses the server offset, not the raw browser clock.
  useEffect(() => {
    if (!myHold) {
      setRemainingMs(0);
      return;
    }

    const tick = () => {
      const serverNow = Date.now() + serverOffsetRef.current;
      setRemainingMs(Math.max(0, Date.parse(myHold.expiresAt) - serverNow));
    };

    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [myHold, clockReady]);

  // When the timer reaches zero, clear the local hold and tell the user.
  useEffect(() => {
    if (!myHold || !clockReady) return;

    const expired = Date.parse(myHold.expiresAt) <= Date.now() + serverOffsetRef.current;
    if (!expired) return;

    setMyHold(null);
    setSelection([]);
    setMessage({ text: MESSAGES.expired, kind: "info" });
    void refreshSeats();
  }, [myHold, clockReady, remainingMs, refreshSeats]);

  function toggleSeat(seat: ApiSeat): void {
    if (busy || myHold || seat.status !== "available") return;

    if (selection.includes(seat.id)) {
      setSelection(selection.filter((id) => id !== seat.id));
      return;
    }

    if (selection.length >= MAX_SEATS_PER_HOLD) {
      setMessage({ text: `You can select at most ${MAX_SEATS_PER_HOLD} seats.`, kind: "error" });
      return;
    }

    setSelection([...selection, seat.id]);
    setMessage(null);
  }

  async function handleHold(): Promise<void> {
    if (busy || myHold || effectiveSelection.length === 0) return;
    if (lonelyWarning) {
      setMessage({ text: `This would leave seat ${lonelyWarning} alone.`, kind: "error" });
      return;
    }

    setBusy(true);
    setMessage(null);

    try {
      const response = await createHold(userId, effectiveSelection);
      serverOffsetRef.current = Date.parse(response.serverTime) - Date.now();
      setClockReady(true);
      setMyHold({
        holdId: response.holdId,
        expiresAt: response.expiresAt,
        seatIds: effectiveSelection,
      });
      setSelection([]);
      void refreshSeats();
    } catch (error) {
      if (error instanceof NetworkError) {
        setMessage({ text: MESSAGES.offline, kind: "error" });
      } else if (error instanceof ApiError) {
        if (error.status === 409) {
          const takenSeat = extractSeatId(error.message);
          if (takenSeat) {
            setSelection((current) => current.filter((id) => id !== takenSeat));
            setMessage({ text: MESSAGES.taken(takenSeat), kind: "error" });
          } else {
            setMessage({ text: error.message, kind: "error" });
          }
          void refreshSeats();
        } else {
          setMessage({ text: error.message, kind: "error" });
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirm(): Promise<void> {
    if (!myHold || busy) return;

    setBusy(true);
    try {
      const booking = await confirmHold(userId, myHold.holdId, `confirm:${myHold.holdId}`);
      serverOffsetRef.current = Date.parse(booking.serverTime) - Date.now();
      setClockReady(true);
      setMessage({ text: MESSAGES.confirmed, kind: "success" });
      setMyHold(null);
      setSelection([]);
      void refreshSeats();
    } catch (error) {
      if (error instanceof NetworkError) {
        setMessage({ text: MESSAGES.offline, kind: "error" });
      } else if (error instanceof ApiError && error.status === 410) {
        setMessage({ text: MESSAGES.expired, kind: "info" });
        setMyHold(null);
        setSelection([]);
        void refreshSeats();
      } else if (error instanceof ApiError) {
        // The hold vanished (expired/cancelled elsewhere) or belongs to another
        // browser user. Drop the stale local hold so the page is usable again.
        if (error.status === 403 || error.status === 404) {
          setMyHold(null);
          setSelection([]);
          void refreshSeats();
        }
        setMessage({ text: error.message, kind: "error" });
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel(): Promise<void> {
    if (!myHold || busy) return;

    setBusy(true);
    try {
      await cancelHold(userId, myHold.holdId);
      setMyHold(null);
      setSelection([]);
      setMessage({ text: "Hold cancelled.", kind: "info" });
      void refreshSeats();
    } catch (error) {
      if (error instanceof NetworkError) {
        setMessage({ text: MESSAGES.offline, kind: "error" });
      } else if (error instanceof ApiError) {
        if (error.status === 404) {
          setMyHold(null);
          setSelection([]);
          void refreshSeats();
        }
        setMessage({ text: error.message, kind: "error" });
      }
    } finally {
      setBusy(false);
    }
  }

  const selectedLabel =
    effectiveSelection.length === 0
      ? "No seats selected"
      : effectiveSelection.length === 1
        ? `1 seat: ${effectiveSelection[0]}`
        : `${effectiveSelection.length} seats: ${effectiveSelection.join(", ")}`;

  return (
    <div className="app">
      <header className="page-header">
        <p className="eyebrow">Small theatre · 4 rows × 8 seats</p>
        <h1>SeatHold</h1>
        <p className="subtitle">Pick up to four seats, hold them for two minutes, then confirm.</p>
      </header>

      <main className="layout">
        <section className="stage-card" aria-label="Seat map">
          <div className="stage">STAGE</div>

          <div className="seat-grid" role="grid" aria-label="Theatre seat grid">
            <div className="grid-corner" aria-hidden="true" />
            {Array.from({ length: SEATS_PER_ROW }, (_, index) => (
              <div className="grid-number" key={`number-${index + 1}`} aria-hidden="true">
                {index + 1}
              </div>
            ))}

            {ROWS.map((row) => (
              <Fragment key={row}>
                <div className="row-label" aria-hidden="true">
                  {row}
                </div>
                {Array.from({ length: SEATS_PER_ROW }, (_, index) => {
                  const id = seatId(row, index + 1);
                  const seat = seatById.get(id);

                  if (!seat) {
                    return (
                      <button
                        key={id}
                        type="button"
                        className="seat unavailable"
                        disabled
                        aria-label={`Seat ${id}, unavailable`}
                      >
                        –
                      </button>
                    );
                  }

                  const heldByMe = seat.heldByMe || myHold?.seatIds.includes(id) === true;
                  const selected = effectiveSelection.includes(id);
                  const label = describeSeat(seat, selected, heldByMe);
                  const disabled = busy || Boolean(myHold) || seat.status !== "available";

                  const className = [
                    "seat",
                    selected && "selected",
                    !selected && heldByMe && "held-by-me",
                    !selected && !heldByMe && seat.status === "held" && "held-by-other",
                    !selected && !heldByMe && seat.status === "booked" && "booked",
                    !selected && !heldByMe && seat.status === "available" && "available",
                  ]
                    .filter(Boolean)
                    .join(" ");

                  return (
                    <button
                      key={id}
                      type="button"
                      className={className}
                      disabled={disabled}
                      aria-label={`Seat ${id}, ${label}`}
                      aria-pressed={selected}
                      onClick={() => toggleSeat(seat)}
                    >
                      {seat.number}
                    </button>
                  );
                })}
              </Fragment>
            ))}
          </div>

          <div className="legend" aria-label="Seat styles">
            <span><i className="swatch available" />Available</span>
            <span><i className="swatch selected" />Selected</span>
            <span><i className="swatch held-by-me" />Held by me</span>
            <span><i className="swatch held-by-other" />Held by others</span>
            <span><i className="swatch booked" />Booked</span>
            <span><i className="swatch unavailable" />Unavailable</span>
          </div>
        </section>

        <aside className="panel">
          <h2>Your seats</h2>
          <p className="selection-summary">{selectedLabel}</p>

          {lonelyWarning && (
            <p className="warning" role="alert">
              This would leave seat {lonelyWarning} alone.
            </p>
          )}

          {myHold && (
            <div className="hold-box" aria-live="polite">
              <p className="hold-seats">Holding {myHold.seatIds.join(", ")}</p>
              <p className="countdown">{clockReady ? formatCountdown(remainingMs) : "…"}</p>
            </div>
          )}

          <div className="actions">
            <button
              type="button"
              className="primary"
              onClick={() => void handleHold()}
              disabled={
                busy ||
                Boolean(myHold) ||
                effectiveSelection.length === 0 ||
                lonelyWarning !== null
              }
            >
              {busy ? "Working…" : "Hold seats"}
            </button>
            <button
              type="button"
              className="primary confirm"
              onClick={() => void handleConfirm()}
              disabled={busy || !myHold}
            >
              Confirm
            </button>
            {myHold && (
              <button
                type="button"
                className="secondary"
                onClick={() => void handleCancel()}
                disabled={busy}
              >
                Cancel hold
              </button>
            )}
          </div>

          {message && (
            <p
              className={`message ${message.kind}`}
              role={message.kind === "error" ? "alert" : "status"}
              aria-live="polite"
            >
              {message.text}
            </p>
          )}

          <p className="hint">
            Seats refresh every {POLL_INTERVAL_MS / 1000} seconds. Seats are buttons: use Tab
            to move and Enter or Space to select.
          </p>
        </aside>
      </main>
    </div>
  );
}
