# Data issues in `seats.json`

The loader in `backend/src/data/seatData.ts` validates every record at startup. It never
throws: malformed input produces an empty/short seat list plus a written explanation, and
the server still starts. Run `npm run data:report` to print the same summary the server
prints at boot.

**Result for the supplied file:** 30 valid seats loaded, 2 seats missing from the source
(`B8`, `D6`), and 19 issues found. "Judgment call" means a different reasonable policy
exists; those are the rows worth reviewing.

## Policy in one paragraph

The configured layout (`A-D`, seats `1-8`) is the source of truth. A seat is only created
when its row, number and id are consistent; its price is a positive whole number of rupees
or a documented fallback; and its state is known. Unambiguous formatting mistakes are
repaired. Ambiguous identity, duplicates and out-of-layout records are dropped. A missing
record is reported, not invented. Every seat that is not safely sellable is either absent
from the API or marked `booked`, never `available`.

Missing seats are also treated as **taken** by the lonely-seat rule, so a real neighbour is
never left alone beside a seat nobody can ever buy. The frontend renders the missing cells
as unavailable.

## Issues found

| # | Record | Problem | What we did | Why | Judgment call? |
|---|--------|---------|-------------|-----|----------------|
| 1 | `row A seats[1] (A2)` | `price` is the string `"₹550"` (text plus a currency symbol), not a number | Ignored the seat price; used the row base price ₹500 | A price must be a positive whole number of rupees. Guessing what `"₹550"` means could hide a unit/currency bug. | Yes — fall back to the row price vs. drop the seat |
| 2 | `row A seats[3] (a3)` | Lower-case id `a3`; it names the same seat as `A3` | Normalised it to `A3` | Ids are case-insensitive and canonical form is `row + number`. | Yes |
| 3 | `row A seats[3] (A3)` | Duplicate of the earlier `A3` record | Dropped the duplicate; kept the first record | One seat must have exactly one state. "First record wins" is deterministic. | Yes — first vs. last vs. reject the row |
| 4 | `row A seats[5] (A5)` | `price` is `-500` (negative) | Ignored the seat price; used the row base price ₹500 | A negative price is invalid; the fallback keeps the seat sellable at a known price. | Yes — fall back vs. drop the seat |
| 5 | `row A seats[7] (A7)` | Status `SOLD` is not one of the app's states (`available`/`held`/`booked`) | Treated it as `booked` | SOLD and booked mean the same thing to a user; mapping avoids inventing a fourth state. | Yes |
| 6 | `row B basePrice` | `basePrice` is the string `"400"` instead of a number | Converted it to ₹400 | A clean numeric string has only one possible meaning. | Yes — coerce vs. use the default price |
| 7 | `row B seats[3] (B4)` | Seat number is the string `"4"` instead of a number | Converted it to `4` | A clean numeric string has only one possible meaning. | Yes — coerce vs. drop the seat |
| 8 | `row B seats[5] (B6)` | Status `BROKEN` is not a valid app state | Kept the seat but marked it `booked` (not sellable) | A broken seat must never be sold. The API only has available/held/booked, so booked is the safe non-sellable state. | Yes — keep as booked vs. omit the seat entirely |
| 9 | `row B seats[7] (id "C2")` | Record sits in row B with seat number 2 but claims id `C2`; it also repeats C2's id with a different status (`sold`) | Dropped the record; the real `C2` in row C remains `available` | Row + number are the reliable identity, and the record is ambiguous: it could be a wrongly labelled B2 or a stale C2. Dropping avoids either mis-selling B2 or blocking C2 on weak evidence. | Yes — drop vs. treat as a C2 update vs. treat as B2 |
| 10 | `row C seats[4] (C4)` | Duplicate `C4`; the second record has `price: 350` while the row base price is ₹300 | Kept the first record and dropped the duplicate | One state/price per seat; the conflict cannot be resolved from the data. | Yes — first vs. second (₹300 vs. ₹350) |
| 11 | `row C seats[5] (C5)` | Status `HOLD` with `holdExpiresAt: 2025-11-30T20:05:00+05:30`, which is in the past | Treated the seat as `available` | The live app releases a hold when `now >= expiresAt`; the import follows the same rule. | Yes — although using the app's own expiry rule is arguably the only consistent choice |
| 12 | `row D basePricePaise` | Row has no `basePrice`; price is stored as `basePricePaise: 20000` (paise) | Converted it to ₹200 | The rest of the file and the UI use rupees; keeping paise would show a 100x price. | Yes — convert vs. use the default ₹500 |
| 13 | `row D seats[0] (id "D-1")` | Id uses a dash (`D-1`) instead of canonical `D1` | Normalised it to `D1` | The id still unambiguously means row D, seat 1. | Yes — repair vs. drop |
| 14 | `row D seats[2] (id " D3 ")` | Id has leading/trailing whitespace | Trimmed and normalised it to `D3` | The id still unambiguously means row D, seat 3. | Yes — repair vs. drop |
| 15 | `row D seats[5] (D6)` | `id` is `null` | Dropped the record; `D6` is reported as missing and is not created | Without an id we cannot verify identity. Guessing could sell a seat that should not exist. | Yes — drop vs. derive `D6` from row + number |
| 16 | `row D seats[8]` | Seat number `9` is outside `1-8` | Dropped the record | Seats outside the configured layout must never be created or sold. | No |
| 17 | `rows[4] (row "E")` | Row `E` is outside the configured layout `A-D` | Dropped the whole row, including `E1` and `E2` | The spec defines exactly 4 rows; extra rows must not become sellable seats. | No |
| 18 | `row B seat 8 (B8)` | Required by the layout, but no usable record exists (the row's last record was the malformed `C2`) | Did not create the seat; reported it as missing | Inventing a missing seat could sell a seat that was not in the source data. The UI renders the cell as unavailable. | Yes — leave missing vs. create as `booked` |
| 19 | `row D seat 6 (D6)` | Required by the layout, but its only record had a `null` id | Did not create the seat; reported it as missing | Same reason as B8: absence is safer than invention. | Yes — leave missing vs. create as `booked` |

## Also checked, no issue found

- The top-level object and `venue` string are valid.
- Rows `A-D` each declare `seatCount: 8`, matching `SEATS_PER_ROW`.
- No unknown fields appear on seat records (`id`, `seat`, `status`, `price`, and `holdExpiresAt` are the only fields seen).
- No seat number is zero, blank or negative other than the cases above.
- Every loaded price is a positive whole number.

## Loaded seat list after cleaning

- Row A: `A1-A8` (A3 de-duplicated, A7 booked)
- Row B: `B1-B7` (B6 booked; B8 missing)
- Row C: `C1-C8` (C4 de-duplicated, C5 released)
- Row D: `D1-D5`, `D7-D8` (D6 missing, D9 dropped)
- Row E: dropped entirely (outside layout)
