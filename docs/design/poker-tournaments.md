# Multi-table poker tournaments

**Proposal for review.** Run each table as an ordinary Peer3 channel. The poker app coordinates play off-chain. A tournament contract holds the prize pool and checks each transfer between channels. Keep the SDK unchanged.

## 1. Problem

Alice has 14,000 chips when her table approaches a reshuffle. She loses 4,000 in the last hand. Her new table must seat her exactly once with 10,000. Neither an earlier chip count nor a delayed report from the old table can change that assignment.

A second constraint matters just as much. A player who busts should be able to leave without signing another hand. That rules out keeping eliminated players in the channel just to save a transaction.

## 2. Registration and seating

Start with a 24-player freezeout, six seats per table and 10,000 chips per entry. Publish the buy-in, fee, payout schedule, blind levels and deadlines before registration. Allow one entry per address. Exclude late entries, rebuys and top-ups. Charge the fee once and disable cash-game rake.

Lock the entry list on L1 before requesting one VRF draw. Everyone derives the seats from the seed and entry IDs. Each table signs its full opening terms off-chain. A relayer can batch the four signed opens. The poker contract checks the assigned stacks at open. The buy-ins stay in escrow until prizes or refunds are due.

## 3. Play and elimination

Tables play independently. Settle side pots and refunds before checking for zero stacks. A player who goes all-in still has a live hand. Record each bust with the hand number and stack at the start of that hand.

Use ordinary SDK membership finality. The departing player signs the removal along with the remaining participants. Record the bust in the SDK’s existing exit snapshot. After finality the player owes no further game signatures, though the player or a delegate must still monitor disputes.

An away player gets a grace period, then folds automatically and keeps paying blinds while their client is running. A lost signing client needs [separate recovery](poker-tournaments-implementation.md#absence-and-recovery).

## 4. Reshuffle

An epoch runs from seating to the next full redraw. Try a ten-minute cutoff. Close a table when half or more of its starting players have busted. At the common cutoff, every remaining table finishes its current hand and closes. No new hand may start after the cutoff. Early finishers wait for the other tables. The final table plays through to a winner.

Suppose four tables finish with **3, 5, 4 and 6** players. Close all four, verify the 18 survivors and their combined 240,000 chips, then redraw three tables of six. Each new table opens with a single signed roster. No player individually joins a destination table or pays a second buy-in.

If one result is missing, keep the completed results and wait. Never seat a partial field. The [handoff rules](poker-tournaments-implementation.md#handoff) apply whether one batch succeeds or results arrive in several transactions.

## 5. Places and prizes

Near the last paid place, tables finish the same numbered hand before any starts another. Earlier rounds can still cross the payout threshold unexpectedly. Order busts by epoch, then hand number. On the same hand, the larger hand-start stack places higher. Equal stacks split the money for the tied places, including unpaid places.

With seven players and six prizes, two equal stacks bust on the same hand. If sixth pays 100, each receives 50. Neither the order of reports nor the transaction order changes the split. Once all places reconcile, each winner can claim once from escrow.

## 6. Cost and rollout

Target **no separate tournament transaction per hand or bust**. SDK exits, proof growth, late signatures and disputes can still write to L1. Measure all of them.

In a [local SDK benchmark](../../scripts/bench/tournament-gas.md#first-redraw-with-earlier-exit-posts), four opens, five early bust posts and the first redraw took **11 submissions** with separate closes. Combining closes and new opens brought that to **7** and saved **4.4% of gas**. Plan for separate closes because tables finish at different times. The benchmark used synthetic proofs and the Math consumer. It excludes registration, VRF, tournament checks and payouts.

Assume at least one honest participant at every table. A fully colluding table could report fabricated stacks that still add up.

Start with two tables merging into one. Require a full run with a disconnected player, a competing exit post and a disputed hand before increasing the field. The [implementation notes](poker-tournaments-implementation.md) separate tested behavior from remaining work.
