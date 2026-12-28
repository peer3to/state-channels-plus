# EventHandler.ts

> **Source:** [src/eventHandlers/EventHandler.ts](../../../../../../src/eventHandlers/EventHandler.ts)

## Requirements

- [`REQ-SDK-ARCH-1-RB8R22` (Explicit ownership)](../../../../specification/runtime/sdk.md#req-sdk-arch-1-rb8r22)
- [`REQ-DISPUTE-PIPE-1-HRBFP7` (Bound intake)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-1-hrbfp7)
- [`REQ-DISPUTE-PIPE-14-5C2SXH` (Act only on a window the chain still holds)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-14-5c2sxh)
- [`REQ-DISPUTE-PIPE-6-6FZB9M` (Minimal intervention and convergence)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-6-6fzb9m)
- [`REQ-LIF-7-0XZBDM` (A committed dispute suspends the processing of received blocks on the disputed…)](../../../../specification/settlement/lifecycle.md#req-lif-7-0xzbdm)
- [`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../../../../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)
- [`REQ-DISPUTE-PIPE-3-PHE3SQ` (Deterministic reduction)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-3-phe3sq)
- [`REQ-LIF-10-QR8NQ9` (Terminal runtime departure)](../../../../specification/settlement/lifecycle.md#req-lif-10-qr8nq9)
- [`REQ-TJOIN-7-NNGTAY` (Terminal channel leave)](../../../../specification/peer-communication/targeted-channel-join.md#req-tjoin-7-nngtay)
- [`REQ-LIF-12-TSXRBG` (Observers install the agreed genesis)](../../../../specification/settlement/lifecycle.md#req-lif-12-tsxrbg)
- [`REQ-MIRROR-6-0WSB4V` (Replicated channel state is read from the chain, proven when the light client…)](../../../../specification/enforcement/local-mirror.md#req-mirror-6-0wsb4v)
- [`REQ-MIRROR-7-W4ADP7` (Only an answer decides a chain read)](../../../../specification/enforcement/local-mirror.md#req-mirror-7-w4adp7)
- [`REQ-LIF-17-9A230C` (Following chain snapshots)](../../../../specification/settlement/lifecycle.md#req-lif-17-9a230c)
- [`REQ-CHAINOBS-7-MECSW6` (Protocol state is read at the latest block)](../../../../specification/runtime/chain-observation.md#req-chainobs-7-mecsw6)
- [`REQ-CHAINOBS-8-RD871G` (Exhausted chain read is fatal)](../../../../specification/runtime/chain-observation.md#req-chainobs-8-rd871g)
- [`REQ-CHAINOBS-9-VMTKPA` (The opening is observed before signing)](../../../../specification/runtime/chain-observation.md#req-chainobs-9-vmtkpa)
- [`REQ-SP-15-MZCRY7` (A newer same-fork chain anchor becomes the start of the maintained proof, also…)](../../../../specification/disputes/state-proofs.md#req-sp-15-mzcry7)
- [`REQ-DISPUTE-PIPE-15-ZS77M3` (Audit disputes that precede the fork installation)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-15-zs77m3)
- [`REQ-DISPUTE-PIPE-16-QBR5E3` (Dispute a retained slash on the successor)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-16-qbr5e3)
- [`REQ-DISPUTE-AGREE-4-VCDWEK` (Upload the final dispute)](../../../../specification/disputes/dispute-processing.md#req-dispute-agree-4-vcdwek)

## UNIT-TEST-EVENT-HANDLER-1-RZ2C7W

Dispute-event branches

- Setup: Deliver committed/killed/slashed/reduced events across final/expired/auditable, relevant/irrelevant, duplicate, and race cases; a final dispute to a spectator that never received its latest block; snapshot and opening events that are older, newer or unknown against the local state, for each membership status
- Oracle: Branches per the pipeline algorithm; improvement rule uploads only outcome-changers; challenges fire on mismatched reductions; a non-participant that cannot back a final dispute aborts cleanly; a chain state that the node cannot account for is fatal for a participant and aborts a spectator; a read that no provider answers fails the event

- [ ] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P1` — final branch
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P2` — dedup
- [ ] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P3` — relevance gate
- [ ] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P4` — improvement uploads
- [ ] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P5` — kill→replacement first-wins
- [ ] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P6` — adopt matching reduction
- [ ] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P7` — expired branch
- [ ] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P8` — auditable branch
- [ ] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P9` — non-improvement skips upload
- [ ] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P10` — challenge mismatched reduction
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P11` — improvement upload skipped as already initiated: reduction still scheduled
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P12` — a disconnected spectator that observes a committed dispute aborts at once, without invoking an audit predicate or storing a dispute counter, while a participant audits the same dispute
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P18` — A pending joiner whose uncertain join can still land handles a snapshot event that does not list it: it stays PENDING_PARTICIPANT and its join stays pending.
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P19` — a snapshot applied after the signer's JOIN inbound event was handled still reads the chain's pending set once
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P20` — a snapshot applied before the signer's JOIN inbound event was handled reads the chain's pending set once
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P21` — a snapshot older than the published one updates no membership
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P26` — a cut-off spectator observes a final dispute whose latest block it never received: it aborts cleanly and the participants reach the dispute's output fork
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P27` — a timed-out peer whose chain events were held through the disputes, the reduction and a same-fork snapshot update ignores the disputes whose window that update cleared: no event-pipeline failure, no `onDisputeStarted` or `onDisputeUpdate` for them, and it leaves the channel
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P28` — a double signer whose chain events were held through a threshold-final dispute, its reduction and a same-fork snapshot update ignores the final dispute whose window that update cleared: `completeWithGenesis` is never called, no event-pipeline failure, and it leaves the channel
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P29` — a synced spectator whose chain events were held through a dispute cycle and a same-fork snapshot update ignores the disputes whose window that update cleared: no dispute persisted, no reduction scheduled for the old fork and no event-pipeline failure
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P30` — a participant whose read node is behind the block of a fork's first dispute waits for that block instead of taking the missing window as cleared: then it requests the acknowledgment, fires `onDisputeStarted` once, audits the invalid dispute and its kill lands
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P31` — a participant disposed while its window read waits for a lagging read node: the runtime release ends the wait well before its deadline, no further read or wait follows, the dispute is not handled (no `onDisputeStarted`, no upload, no kill), and no runtime error is reported
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P32` — a participant observing a kill's slash asks the chain whether the fork is disputed
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P33` — a snapshot event publishes the snapshot the chain holds to membership
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P34` — a snapshot event handled after a newer snapshot landed publishes the chain's latest snapshot, never the event's older one
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P36` — a closing snapshot (no participants) is published without a read of the chain's snapshot
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P37` — a snapshot event ahead of the read node publishes the event's snapshot, not the older one the node still holds
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P38` — a participant gets a snapshot of an unknown fork: fatal, its view unchanged
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P39` — a pending participant gets a snapshot of an unknown fork: fatal, its view unchanged
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P40` — a spectator gets a snapshot of an unknown fork: it aborts
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P41` — a spectator gets a closing snapshot it does not hold: it aborts
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P42` — a newer snapshot handled before the opening event makes the opening fatal for an initial participant; the opening is not installed
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P43` — a repeated opening event reaches an initial participant whose final point is above genesis: fatal, its view unchanged
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P44` — a repeated opening event reaches an initial participant still at genesis: fatal, its view unchanged
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P45` — the opening event reaches a synced spectator whose final point is above genesis: ignored
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P46` — a dispute event handled after the kill period whose audit finds the dispute invalid sends no kill and no upload, keeps the dispute and schedules its reduction
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P47` — a snapshot event whose read no provider answers fails the event: one read, nothing published
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P48` — a dispute event whose window read no provider answers fails the event: one read, no action on the window
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P49` — a dispute event whose surviving-commitments read no provider answers fails the event with the chain read failure
- [x] `UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P50` — a dispute event whose surviving-commitments read fails with any other error fails the event with that error

## UNIT-TEST-EVENT-HANDLER-2-Q270TR

Genesis install on open

- Setup: Open on chain with participants and a non-participant observer; select the channel on a fresh runtime only after the open and deliver `ChannelOpened` through the real event pipeline; swallow the genesis join log handling; fail a participant's local genesis hook execution outside the EVM, or make it revert; open with unanimous terms carrying a hash no genesis derives from; open on a consumer whose genesis folds in the opening data
- Oracle: Every runtime installs the matching rebuild with the chain's fork and state hash, from the genesis join block and the event's opening data; a genesis join block the runtime never received is recovered from logs and stored before the install; an initial participant whose rebuild reverts or has another hash fails fatally; a runtime outside the opened set reports such an open, installs nothing and keeps running; an unavailable join block or a failed execution fails the event; no failure sets a state or completes `onChannelOpened`

- [x] `UNIT-TEST-EVENT-HANDLER-2-Q270TR.P1` — a non-participant observer installs the rebuilt genesis: its fork and state hash equal the chain snapshot's, with no log query when it received the genesis join block
- [x] `UNIT-TEST-EVENT-HANDLER-2-Q270TR.P2` — a runtime that selected the channel after the open recovers the genesis join block from logs, stores it and installs the genesis
- [x] `UNIT-TEST-EVENT-HANDLER-2-Q270TR.P3` — an opened hash no genesis derives from is fatal for each initial participant: no `onSetState` and no completed `onChannelOpened`
- [x] `UNIT-TEST-EVENT-HANDLER-2-Q270TR.P4` — a participant whose local genesis hook reverts fails fatally with nothing installed, while the other participants install
- [x] `UNIT-TEST-EVENT-HANDLER-2-Q270TR.P5` — a runtime outside the opened participant set observes an opened hash no genesis derives from: no `onAbort`, no `onSetState`, `onChannelOpened` once, the runtime stays open and does not hold the fork
- [x] `UNIT-TEST-EVENT-HANDLER-2-Q270TR.P6` — a runtime whose genesis join log handling stores nothing fails the event because the join block is unavailable: no `onSetState`, no completed `onChannelOpened`, while the participants install
- [x] `UNIT-TEST-EVENT-HANDLER-2-Q270TR.P7` — on a consumer whose genesis folds in the opening data, an observer installs the genesis of the signed data `0x00` the opened event carries; the empty data's genesis has another hash
- [x] `UNIT-TEST-EVENT-HANDLER-2-Q270TR.P8` — a participant whose local genesis hook execution fails outside the EVM fails fatally with that error and installs nothing, while the other participants install
