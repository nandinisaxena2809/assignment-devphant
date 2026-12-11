# Decisions

These are the ambiguous choices in the brief, and why I picked each one.

## 1. A user who already has a hold asks for more seats

**Decision:** Reject the new request with `400` and name the existing hold:
"You already have an active hold (<holdId>). Confirm or cancel it first."

**Why:** One hold per user keeps "my hold" unambiguous — one timer, one set of seats, one
confirm/cancel action. Adding seats to a live hold raises awkward questions (do new seats
inherit the old expiry or reset it?), and replacing the hold silently frees seats the user
may still want. Rejecting is the simplest rule to explain and the hardest to misuse.

**Cost:** Changing your selection means cancelling and holding again. With a 2-minute hold
that is cheap, and the alternative is much more state to get wrong.

## 2. The only valid request is impossible without a lonely seat

**Decision:** Reject it with `400` and name the seat, e.g.
"This would leave seat A2 alone." No exceptions.

**Why:** The theatre's rule exists specifically to prevent one empty seat between taken
seats, so allowing a "close enough" exception would defeat it. It also keeps the backend and
the frontend warning consistent, since they run the same function. If four seats are free in
a row, asking for three is rejected, but taking all four is fine because nothing is left
available and alone.

**Cost:** Some seats stay unsellable until a neighbour is taken. That is the intended
trade-off, and the user can always choose a different set of seats.

## 3. Server restart while holds are active

**Decision:** Keep active holds until their stored `expires_at`. A restart neither cancels
nor extends them.

**Why:** `expires_at` is an absolute timestamp in SQLite, so a hold's lifetime does not
depend on process uptime. A user can restart-safe confirm until the original two minutes
end, and if the server was down past the expiry the hold is already dead when it comes back.
Every read and write compares `now` to `expires_at`; the boot sweep only tidies holds that
are already expired.

**Alternative rejected:** Expiring every hold on boot is simpler, but a harmless deploy
would silently free seats users are about to pay for, and it adds a restart-versus-confirm
race that does not need to exist.

## 4. A seat missing from `seats.json` and its neighbours

**Decision:** Treat missing seats (`B8`, `D6`) as taken for the lonely-seat rule. Do not
invent them, never sell them, and show their grid cells as unavailable.

**Why:** The loader cannot verify a missing record's identity, price or state, so inventing
one could sell a seat that should not exist. For Rule 2 a missing seat behaves like a taken
seat: it protects its neighbours from becoming lonely beside a hole nobody can ever buy.
For example, `D4` is rejected because it would leave `D5` alone between taken `D4` and
missing `D6`.

**Cost:** Seats next to a gap are harder to sell. That is safer than selling a ghost seat;
`DATA_ISSUES.md` records both gaps so the venue can fix the source data.
