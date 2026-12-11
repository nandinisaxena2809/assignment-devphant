import { readFileSync } from "node:fs";
import {
  FALLBACK_BASE_PRICE,
  ROWS,
  SEATS_PER_ROW,
  allSeatIds,
  seatId,
  type Row,
} from "../../../shared/config";

/** The only initial states the stored data can produce. Held seats are runtime state. */
export type InitialSeatStatus = "available" | "booked";

export interface CleanSeat {
  id: string;
  row: Row;
  number: number;
  price: number;
  status: InitialSeatStatus;
}

export type IssueKind = "fixed" | "dropped" | "kept";

export interface DataIssue {
  /** Where the problem is, e.g. `row A seats[1] (A2)`. */
  record: string;
  problem: string;
  action: string;
  reason: string;
  /** True when a reasonable person could have chosen differently. */
  judgmentCall: boolean;
  kind: IssueKind;
}

export interface SeatDataResult {
  venue: string;
  seats: CleanSeat[];
  issues: DataIssue[];
  /** Seats that should exist by layout but had no usable record. */
  missingSeatIds: string[];
}

const ALLOWED_SEAT_FIELDS = new Set(["id", "seat", "status", "price", "holdExpiresAt"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasField(value: Record<string, unknown>, field: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, field);
}

/** Accepts a real positive whole number only (no strings). */
function asPositiveInteger(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value;
  }
  return null;
}

/** Accepts a clean numeric string such as "400" (no currency symbols). */
function asPositiveIntegerFromString(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function isKnownRow(value: string): value is Row {
  return (ROWS as readonly string[]).includes(value);
}

function emptyResult(issues: DataIssue[]): SeatDataResult {
  return {
    venue: "Unknown venue",
    seats: [],
    issues,
    missingSeatIds: allSeatIds(),
  };
}

function resolveRowPrice(
  row: Record<string, unknown>,
  rowName: Row,
  issues: DataIssue[],
): number {
  let price: number | null = null;

  if (hasField(row, "basePrice")) {
    price = asPositiveInteger(row.basePrice);
    if (price !== null) {
      return price;
    }

    const fromString = asPositiveIntegerFromString(row.basePrice);
    if (fromString !== null) {
      issues.push({
        record: `row ${rowName} basePrice`,
        problem: `basePrice is the string "${String(row.basePrice)}" instead of a number.`,
        action: `Converted it to ₹${fromString}.`,
        reason: "A clean numeric string has only one possible meaning.",
        judgmentCall: true,
        kind: "fixed",
      });
      return fromString;
    }

    issues.push({
      record: `row ${rowName} basePrice`,
      problem: `basePrice is not a positive whole number (got ${JSON.stringify(row.basePrice)}).`,
      action: "Ignored it and looked for another price.",
      reason: "Prices must be positive whole rupees so the app never shows ₹0 or a negative price.",
      judgmentCall: false,
      kind: "fixed",
    });
  }

  if (hasField(row, "basePricePaise")) {
    const paise = asPositiveInteger(row.basePricePaise);
    if (paise !== null && paise % 100 === 0) {
      const rupees = paise / 100;
      issues.push({
        record: `row ${rowName} basePricePaise`,
        problem: `Price is stored in paise as basePricePaise (${paise}) instead of basePrice.`,
        action: `Converted it to ₹${rupees}.`,
        reason: "The rest of the file and the UI use rupees, so one unit everywhere avoids a 100x price bug.",
        judgmentCall: true,
        kind: "fixed",
      });
      return rupees;
    }

    issues.push({
      record: `row ${rowName} basePricePaise`,
      problem: `basePricePaise is not a positive whole number of rupees (got ${JSON.stringify(row.basePricePaise)}).`,
      action: "Ignored it.",
      reason: "A fractional or invalid price cannot be turned into a trustworthy rupee amount.",
      judgmentCall: false,
      kind: "fixed",
    });
  }

  issues.push({
    record: `row ${rowName}`,
    problem: "No usable base price.",
    action: `Used the default price ₹${FALLBACK_BASE_PRICE}.`,
    reason: "Every seat needs a positive price; a documented default is safer than ₹0 or a crash.",
    judgmentCall: true,
    kind: "fixed",
  });
  return FALLBACK_BASE_PRICE;
}

function resolveSeatNumber(
  value: unknown,
  record: string,
  issues: DataIssue[],
): number | null {
  if (typeof value === "number" && Number.isInteger(value)) {
    if (value >= 1 && value <= SEATS_PER_ROW) return value;
    issues.push({
      record,
      problem: `Seat number ${value} is outside 1-${SEATS_PER_ROW}.`,
      action: "Dropped the record.",
      reason: "A seat outside the configured layout must never be created or sold.",
      judgmentCall: false,
      kind: "dropped",
    });
    return null;
  }

  const fromString = asPositiveIntegerFromString(value);
  if (fromString !== null) {
    if (fromString >= 1 && fromString <= SEATS_PER_ROW) {
      issues.push({
        record,
        problem: `Seat number is the string "${String(value)}" instead of a number.`,
        action: `Converted it to ${fromString}.`,
        reason: "A clean numeric string has only one possible meaning.",
        judgmentCall: true,
        kind: "fixed",
      });
      return fromString;
    }
    issues.push({
      record,
      problem: `Seat number ${fromString} is outside 1-${SEATS_PER_ROW}.`,
      action: "Dropped the record.",
      reason: "A seat outside the configured layout must never be created or sold.",
      judgmentCall: false,
      kind: "dropped",
    });
    return null;
  }

  issues.push({
    record,
    problem: `Seat number is missing or not a number (got ${JSON.stringify(value)}).`,
    action: "Dropped the record.",
    reason: "Without a number we cannot tell which seat this record describes.",
    judgmentCall: false,
    kind: "dropped",
  });
  return null;
}

function resolveStatus(
  value: unknown,
  holdExpiresAt: unknown,
  now: number,
  record: string,
  issues: DataIssue[],
): InitialSeatStatus {
  const rawStatus = typeof value === "string" ? value.trim().toUpperCase() : "";

  if (rawStatus === "AVAILABLE") {
    return "available";
  }

  if (rawStatus === "SOLD") {
    issues.push({
      record,
      problem: `Status "SOLD" is not one of the app's states (available/held/booked).`,
      action: "Treated it as booked.",
      reason: "SOLD and booked mean the same thing to a user; reusing the known state avoids inventing a fourth state.",
      judgmentCall: true,
      kind: "fixed",
    });
    return "booked";
  }

  if (rawStatus === "HOLD") {
    const expiresAt = typeof holdExpiresAt === "string" ? Date.parse(holdExpiresAt) : Number.NaN;

    if (Number.isFinite(expiresAt) && now >= expiresAt) {
      issues.push({
        record,
        problem: `Stale HOLD status; holdExpiresAt ${String(holdExpiresAt)} is in the past.`,
        action: "Treated the seat as available.",
        reason: "An expired hold is free by the same rule the live app uses, so the import matches runtime behaviour.",
        judgmentCall: true,
        kind: "fixed",
      });
      return "available";
    }

    issues.push({
      record,
      problem: Number.isFinite(expiresAt)
        ? `HOLD status with holdExpiresAt ${String(holdExpiresAt)} is still in the future, but the old file has no owner.`
        : "HOLD status has no usable holdExpiresAt or owner.",
      action: "Treated the seat as booked (not sellable).",
      reason: "We cannot recreate a hold without a user id, so the safe choice is to keep the seat out of circulation.",
      judgmentCall: true,
      kind: "fixed",
    });
    return "booked";
  }

  if (rawStatus === "BROKEN") {
    issues.push({
      record,
      problem: `Status "BROKEN" is not one of the app's states.`,
      action: "Treated the seat as booked (not sellable).",
      reason: "A broken seat must never be sold; the API only exposes available/held/booked.",
      judgmentCall: true,
      kind: "fixed",
    });
    return "booked";
  }

  issues.push({
    record,
    problem: `Status is missing or unknown (got ${JSON.stringify(value)}).`,
    action: "Treated the seat as booked (not sellable).",
    reason: "An unknown state must not become available by accident.",
    judgmentCall: true,
    kind: "fixed",
  });
  return "booked";
}

function resolveSeatPrice(
  record: Record<string, unknown>,
  basePrice: number,
  recordLabel: string,
  issues: DataIssue[],
): number {
  if (!hasField(record, "price")) {
    return basePrice;
  }

  const price = asPositiveInteger(record.price);
  if (price !== null) {
    return price;
  }

  const fromString = asPositiveIntegerFromString(record.price);
  if (fromString !== null) {
    issues.push({
      record: recordLabel,
      problem: `price is the string "${String(record.price)}" instead of a number.`,
      action: `Converted it to ₹${fromString}.`,
      reason: "A clean numeric string has only one possible meaning.",
      judgmentCall: true,
      kind: "fixed",
    });
    return fromString;
  }

  issues.push({
    record: recordLabel,
    problem: `price is invalid (got ${JSON.stringify(record.price)}).`,
    action: `Ignored it and used the row base price ₹${basePrice}.`,
    reason: "Prices must be positive whole rupees; a negative or non-numeric price is not sellable.",
    judgmentCall: true,
    kind: "fixed",
  });
  return basePrice;
}

function parseSeatDataUnsafe(
  raw: unknown,
  now: number,
  issues: DataIssue[],
): SeatDataResult {
  if (!isRecord(raw)) {
    issues.push({
      record: "file",
      problem: "Top-level value is not an object.",
      action: "No seats loaded.",
      reason: "The app must start and stay safe even when the file is completely unreadable.",
      judgmentCall: false,
      kind: "dropped",
    });
    return emptyResult(issues);
  }

  const venue =
    typeof raw.venue === "string" && raw.venue.trim() !== "" ? raw.venue.trim() : "Unknown venue";
  if (venue === "Unknown venue") {
    issues.push({
      record: "file",
      problem: "Missing venue name.",
      action: 'Used "Unknown venue".',
      reason: "The venue name is cosmetic; it should not stop the app from starting.",
      judgmentCall: false,
      kind: "fixed",
    });
  }

  const seats: CleanSeat[] = [];
  const seenSeatIds = new Set<string>();
  const seenRows = new Set<string>();

  if (!Array.isArray(raw.rows)) {
    issues.push({
      record: "file.rows",
      problem: "rows is missing or not an array.",
      action: "No seats loaded.",
      reason: "Without rows there is nothing safe to sell.",
      judgmentCall: false,
      kind: "dropped",
    });
    return { venue, seats, issues, missingSeatIds: allSeatIds() };
  }

  for (let rowIndex = 0; rowIndex < raw.rows.length; rowIndex++) {
    const rawRow: unknown = raw.rows[rowIndex];
    const rowLabel = `rows[${rowIndex}]`;

    if (!isRecord(rawRow)) {
      issues.push({
        record: rowLabel,
        problem: "Row is not an object.",
        action: "Dropped the row.",
        reason: "There is no row name or seat list to validate.",
        judgmentCall: false,
        kind: "dropped",
      });
      continue;
    }

    if (typeof rawRow.row !== "string") {
      issues.push({
        record: rowLabel,
        problem: "Row letter is missing or not a string.",
        action: "Dropped the whole row.",
        reason: "Without a row letter its seats cannot be identified safely.",
        judgmentCall: false,
        kind: "dropped",
      });
      continue;
    }

    const trimmedRow = rawRow.row.trim();
    const rowName = trimmedRow.toUpperCase();

    if (!isKnownRow(rowName)) {
      issues.push({
        record: `${rowLabel} (row "${trimmedRow}")`,
        problem: `Row "${trimmedRow}" is outside the configured layout (${ROWS.join(", ")}).`,
        action: "Dropped the whole row.",
        reason: "The theatre only has rows A-D; seats outside that layout must never be created or sold.",
        judgmentCall: false,
        kind: "dropped",
      });
      continue;
    }

    if (trimmedRow !== rowName) {
      issues.push({
        record: rowLabel,
        problem: `Row letter "${trimmedRow}" is not in canonical form.`,
        action: `Treated it as row ${rowName}.`,
        reason: "Letter case and surrounding spaces do not change which row it is.",
        judgmentCall: true,
        kind: "fixed",
      });
    }

    if (seenRows.has(rowName)) {
      issues.push({
        record: `${rowLabel} (row ${rowName})`,
        problem: `Row ${rowName} appears more than once.`,
        action: "Dropped the repeated row container.",
        reason: "Duplicating a whole row would create duplicate seat ids; the first row is kept consistently.",
        judgmentCall: true,
        kind: "dropped",
      });
      continue;
    }
    seenRows.add(rowName);

    if (hasField(rawRow, "seatCount")) {
      const declared = rawRow.seatCount;
      if (declared !== SEATS_PER_ROW) {
        issues.push({
          record: `row ${rowName} seatCount`,
          problem: `seatCount is ${JSON.stringify(declared)} but the configured layout has ${SEATS_PER_ROW} seats.`,
          action: "Ignored seatCount and used the configured layout.",
          reason: "ROWS and SEATS_PER_ROW are the source of truth; a stale count must not resize the theatre.",
          judgmentCall: false,
          kind: "fixed",
        });
      }
    }

    const basePrice = resolveRowPrice(rawRow, rowName, issues);

    if (!Array.isArray(rawRow.seats)) {
      issues.push({
        record: `row ${rowName} seats`,
        problem: "seats is missing or not an array.",
        action: "Treated the row as having no usable records.",
        reason: "Nothing in the row can be validated as a seat.",
        judgmentCall: false,
        kind: "dropped",
      });
      continue;
    }

    for (let seatIndex = 0; seatIndex < rawRow.seats.length; seatIndex++) {
      const rawSeat: unknown = rawRow.seats[seatIndex];
      let recordLabel = `row ${rowName} seats[${seatIndex}]`;

      if (!isRecord(rawSeat)) {
        issues.push({
          record: recordLabel,
          problem: "Seat record is not an object.",
          action: "Dropped the record.",
          reason: "It has no fields we can validate.",
          judgmentCall: false,
          kind: "dropped",
        });
        continue;
      }

      const number = resolveSeatNumber(rawSeat.seat, recordLabel, issues);
      if (number === null) {
        continue;
      }

      const expectedId = seatId(rowName, number);

      if (typeof rawSeat.id !== "string") {
        issues.push({
          record: `${recordLabel} (${expectedId})`,
          problem: `id is missing/null or not a string (got ${JSON.stringify(rawSeat.id)}).`,
          action: "Dropped the record.",
          reason: "An unreadable id cannot be verified, and guessing could sell the wrong seat.",
          judgmentCall: true,
          kind: "dropped",
        });
        continue;
      }

      const trimmedId = rawSeat.id.trim();
      const comparableId = trimmedId.replace(/[\s-]+/g, "").toUpperCase();

      if (comparableId !== expectedId) {
        issues.push({
          record: `${recordLabel} (id "${trimmedId}")`,
          problem: `id "${trimmedId}" does not match row ${rowName} seat ${number} (expected ${expectedId}).`,
          action: "Dropped the record.",
          reason: "The row and number are the reliable identity; a conflicting id is ambiguous and unsafe.",
          judgmentCall: true,
          kind: "dropped",
        });
        continue;
      }

      if (rawSeat.id !== expectedId) {
        issues.push({
          record: `${recordLabel} (id ${JSON.stringify(rawSeat.id)})`,
          problem:
            trimmedId === expectedId
              ? `id has surrounding whitespace (${JSON.stringify(rawSeat.id)}).`
              : `id "${trimmedId}" has non-canonical spacing, dashes or letter case.`,
          action: `Normalised it to ${expectedId}.`,
          reason: "The cleaned id still means exactly the same row and seat.",
          judgmentCall: true,
          kind: "fixed",
        });
      }

      for (const field of Object.keys(rawSeat)) {
        if (!ALLOWED_SEAT_FIELDS.has(field)) {
          issues.push({
            record: `${recordLabel} (${expectedId})`,
            problem: `Unexpected field "${field}".`,
            action: "Ignored the field.",
            reason: "Unknown data is not needed by the app and is safer to leave out than to interpret.",
            judgmentCall: true,
            kind: "fixed",
          });
        }
      }

      if (seenSeatIds.has(expectedId)) {
        issues.push({
          record: `${recordLabel} (${expectedId})`,
          problem: `Duplicate seat id ${expectedId}.`,
          action: "Dropped the duplicate record and kept the first one.",
          reason: "One seat must have exactly one state; keeping the first record is deterministic and repeatable.",
          judgmentCall: true,
          kind: "dropped",
        });
        continue;
      }

      const price = resolveSeatPrice(rawSeat, basePrice, `${recordLabel} (${expectedId})`, issues);
      const status = resolveStatus(
        rawSeat.status,
        rawSeat.holdExpiresAt,
        now,
        `${recordLabel} (${expectedId})`,
        issues,
      );

      // holdExpiresAt is only meaningful on a HOLD record. On anything else it is
      // stale metadata and must not silently change the seat's state.
      const rawStatus = typeof rawSeat.status === "string" ? rawSeat.status.trim().toUpperCase() : "";
      if (hasField(rawSeat, "holdExpiresAt") && rawStatus !== "HOLD") {
        issues.push({
          record: `${recordLabel} (${expectedId})`,
          problem: "holdExpiresAt is present on a record that is not a HOLD.",
          action: "Ignored holdExpiresAt.",
          reason: "Expiry metadata is only meaningful for an active hold.",
          judgmentCall: true,
          kind: "fixed",
        });
      }

      seenSeatIds.add(expectedId);
      seats.push({ id: expectedId, row: rowName, number, price, status });
    }
  }

  // Keep a stable display order regardless of the order of records in the file.
  const rowOrder = new Map<string, number>(ROWS.map((row, index) => [row, index]));
  seats.sort((a, b) => {
    const byRow = (rowOrder.get(a.row) ?? 0) - (rowOrder.get(b.row) ?? 0);
    return byRow !== 0 ? byRow : a.number - b.number;
  });

  const missingSeatIds: string[] = [];
  for (const row of ROWS) {
    for (let number = 1; number <= SEATS_PER_ROW; number++) {
      const id = seatId(row, number);
      if (seenSeatIds.has(id)) continue;

      missingSeatIds.push(id);
      issues.push({
        record: `row ${row} seat ${number} (${id})`,
        problem: "Seat is required by the layout but has no usable record.",
        action: "Did not create the seat.",
        reason: "Inventing a missing seat could sell a seat that was not in the source data; it stays out of the sellable list.",
        judgmentCall: true,
        kind: "dropped",
      });
    }
  }

  return { venue, seats, issues, missingSeatIds };
}

/**
 * Pure parser: takes already-parsed JSON and returns clean seats plus every issue found.
 * It never throws, even when passed garbage.
 */
export function parseSeatData(raw: unknown, now: number = Date.now()): SeatDataResult {
  const issues: DataIssue[] = [];
  try {
    return parseSeatDataUnsafe(raw, now, issues);
  } catch (error) {
    issues.push({
      record: "file",
      problem: `Unexpected error while reading the data: ${String(error)}`,
      action: "No seats loaded.",
      reason: "The app must start even if the data is severely malformed.",
      judgmentCall: false,
      kind: "dropped",
    });
    return emptyResult(issues);
  }
}

/** Reads and parses seats.json without ever throwing. */
export function loadSeatsFromFile(
  filePath: string,
  now: number = Date.now(),
): SeatDataResult {
  try {
    const text = readFileSync(filePath, "utf8");
    return parseSeatData(JSON.parse(text), now);
  } catch (error) {
    const issues: DataIssue[] = [
      {
        record: "file",
        problem: `Could not read or parse ${filePath}: ${String(error)}`,
        action: "No seats loaded.",
        reason: "A missing or broken file must not crash the server.",
        judgmentCall: false,
        kind: "dropped",
      },
    ];
    return emptyResult(issues);
  }
}

/** Human-readable startup summary. All details also live in DATA_ISSUES.md. */
export function summarizeSeatData(result: SeatDataResult): string[] {
  const count = (kind: IssueKind) => result.issues.filter((issue) => issue.kind === kind).length;
  const lines = [
    `[seats] ${result.venue}: ${result.seats.length} sellable seats loaded, ` +
      `${result.missingSeatIds.length} missing from the source.`,
    `[seats] Data issues found: ${result.issues.length} ` +
      `(${count("fixed")} fixed, ${count("dropped")} dropped, ${count("kept")} kept).`,
  ];

  if (result.missingSeatIds.length > 0) {
    lines.push(`[seats] Missing seats: ${result.missingSeatIds.join(", ")}.`);
  }

  for (const issue of result.issues) {
    lines.push(`[seats] ${issue.kind.toUpperCase()} ${issue.record}: ${issue.action}`);
  }

  lines.push("[seats] Full explanations: DATA_ISSUES.md");
  return lines;
}
