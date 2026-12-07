# Citizen-approved civic identity move (v1)

A citizen's identity is the civic address the Republic knows them by. When the
words behind that address may be known to someone else, the citizen moves the
identity to a new address. The move is a chain record, approved by other
citizens, in the same spirit as endorsements. No server, Foundation or
registrar key decides it. The Republic's database follows the chain.

## Records

All records are OP_RETURN outputs of ordinary Marscoin transactions.

### `MV_<cid>`: request (sent from the NEW address)
- `cid` is an IPFS CID of this JSON (pinned through the Republic's pinning endpoint):
  ```json
  {"type":"civic-move","version":1,"old":"M…","new":"M…","t":1795200000,
   "sig_old":"<base64>","sig_new":"<base64>","note":"<optional, ≤200 chars>"}
  ```
- Both signatures are Bitcoin-style message signatures (Marscoin addresses) over exactly
  `Martian Republic civic move: <old> -> <new> at <t>`.
- The transaction's sender (as `record_author` determines it) must be `new`; the new wallet pays the fee.
  The old address needs no coins, so whoever else holds the old key cannot race the request by sweeping them.

### `MA_<txid>`: approval / `MX_<txid>`: objection
- `<txid>` is the 64-hex txid of the `MV_` transaction (67 bytes in total).
- Sent from the approver's current civic address.

## Tracker rules
1. **Opening a request (`MV_`).** All of the following must hold, otherwise the record is logged and ignored:
   - the CID resolves to valid JSON of this shape;
   - both signatures verify;
   - the sender equals `new`;
   - `old` is the current civic address of a user (or the idempotent case in rule 6);
   - `new` is a valid Marscoin address, is not retired, and does not belong to any other user (citizen, civic_wallet or hd_wallet);
   - neither address is retired, with the exception in rule 6.

   It then opens a request with status `pending`, at height H. A second open request for the same user makes both `contested`.
2. **Counting approvals and objections.** An `MA_`/`MX_` counts only if all of these hold:
   - the sender is the current civic address of a citizen;
   - that address is not retired;
   - the sender is not the subject;
   - the referenced request is pending or contested.

   Each citizen counts once; their latest record wins.
3. **K and W.**
   - K, the approvals needed, uses the endorsement threshold: `max(min(floor(10% of citizens), 5), 2)`.
   - W, the challenge window, is 720 blocks (about one sol).
4. **Applying a request.** When the height is at least H + W, the approvals reach K, the approvals outnumber the objections, and the request is not contested:
   - set `civic_wallet.public_addr = new`, with `encrypted_seed = 'UNSET'`;
   - set `citizen.public_address = new`;
   - add `old` to `retired_addresses` (reason `moved`);
   - write a confirmed `civic_wallet_migrations` row with the txid;
   - write a feed row `MV`;
   - reset the wallet-open flags;
   - end the user's app tokens and web sessions (`personal_access_tokens`, `users.session_epoch`).

   A contested request applies only to the side with K approvals and more approvals than every rival. Unapplied requests expire after 30 sols.
5. **Feed rows.** Write feed rows `MV`, `MA` and `MX` so the history is public.
6. **Idempotent case.** If the user's civic address already equals `new` and a confirmed `civic_wallet_migrations` row with a NULL txid exists for old→new, the request is valid. When it applies, it only attaches the txid and writes the feed row. This case covers the owner's move of 2026-11-30, which was made in the database first.

## Server API (for the app)
- **`GET /api/civic/move-requests`** (sign-in required): returns the pending and contested requests a citizen may act on, newest first:
  `[{txid, user:{id,name,avatar}, old, new, note, requested_at, approvals, objections, needed, window_ends_at, status, my_vote: "approve"|"object"|null}]`
- **`GET /api/civic/move-requests/{txid}`** (no sign-in): returns the same shape for one request, without `my_vote`.
- **`GET /api/civic/todo`** (sign-in required): returns the top actions for this citizen, most urgent first:
  `[{kind: "approve-move"|"vote"|"endorse", title, detail, due_at, ref}]`. Here `ref` is a txid, a proposal id, or an applicant's address.
- **`GET /api/civic/identity`** (sign-in required): returns `{civic_address}`.
- **`GET /api/feed`** (existing): the on-chain records, now including MV, MA and MX.

## App
- **Move (for the person moving):**
  - after the coins have moved, pin the JSON and send `MV_<cid>` from the new wallet;
  - show progress on Home ("Yanina approved · 1 more needed");
  - switch the civic wallet when `/api/civic/identity` reports `new` (see `civic-sync.js`).
- **Approve (for citizens):**
  - a Home card "Needs your approval" leads to a review page showing the photo, the name, old → new, the note and the time;
  - the page says: "Approve only if you have confirmed with this person directly";
  - Approve and Object each send `MA_`/`MX_` from the civic wallet.
- **Home "Your Republic to-do":** the top three items from `/api/civic/todo`, with "See all".
- **Feed:** an on-chain stream from `/api/feed`. Each record links to its transaction page; records the citizen can act on carry buttons.
