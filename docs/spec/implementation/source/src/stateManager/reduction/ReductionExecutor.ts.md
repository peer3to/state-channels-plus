# ReductionExecutor.ts

> **Source:** [src/stateManager/reduction/ReductionExecutor.ts](../../../../../../../src/stateManager/reduction/ReductionExecutor.ts)

## Requirements

- [`REQ-DISPUTE-PIPE-3-PHE3SQ` (Deterministic reduction)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-3-phe3sq)
- [`REQ-ENFSNAP-4-ESP98F` (Disputed-fork advance rule)](../../../../../specification/enforcement/snapshot-adoption.md#req-enfsnap-4-esp98f)
- [`REQ-DISPUTE-PIPE-4-3YVDSA` (Atomic recovery)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-4-3yvdsa)
- [`REQ-DISPUTE-PIPE-6-6FZB9M` (Minimal intervention and convergence)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-6-6fzb9m)
- [`REQ-LIF-10-QR8NQ9` (Terminal runtime departure)](../../../../../specification/settlement/lifecycle.md#req-lif-10-qr8nq9)
- [`REQ-SDK-ARCH-5-AAM7YK` (Chain submissions survive concurrent inclusion)](../../../../../specification/runtime/sdk.md#req-sdk-arch-5-aam7yk)
- [`REQ-DVP-2-RG8QR3` (Reducer reads event-synchronized windows)](../../../../../specification/disputes/dispute-processing.md#req-dvp-2-rg8qr3)
- [`REQ-DVP-3-CFFAW1` (Incorrect reductions are challenged in time)](../../../../../specification/disputes/dispute-processing.md#req-dvp-3-cffaw1)
- [`REQ-DISPUTE-PIPE-14-5C2SXH` (Act only on a window the chain still holds)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-14-5c2sxh)

## UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37

Attempt discipline

- Setup: Race concurrent reducers; drop events then recover; stage a spectator cut off before the window's reduced head or with its applied inbound run unavailable; stage a committed participant without the window's reduced head or with its applied inbound run unavailable; clear the window before the attempt reads it; fail the provider; supersede with a final dispute; hold the fork adoption post while the successor is disputed, a later reduction becomes final, or a leaver's post of a reduced fork with no participant closes the channel; drop a leaving member to SYNCED during its install
- Oracle: Convergence classified; unsynchronized windows never reduce; a non-participant without reduce data aborts cleanly, a committed participant without it fails fatally with no retry; a cleared window ends the attempt with nothing installed; provider failure fatal; supersession stands down; a settled adoption refusal is neither retried nor reported; a member that left during its install sends no reduction

- [ ] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P1` — concurrent convergence
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P2` — event recovery before reduce
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P3` — empty window escalates
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P4` — superseded stand-down
- [ ] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P5` — provider failure fatal
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P9` — an ordinary attempt whose result the chain already records (a final dispute finalized the window) completes locally and submits no chain write; the chain snapshot stays where it was until a snapshot post walks the fork
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P10` — a held dispute read returning no data after live sync changes the fork reschedules nothing
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P11` — a held candidate computation returning no candidate after live sync reschedules nothing
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P12` — a held real candidate computation resumed after live sync persists and submits nothing obsolete
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P13` — a leaving signer that another peer's chain adoption drops to SYNCED during installation completes the local install and sends no reduction transaction
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P17` — the reduce is sent as its own transaction and a failed adopt-only post is retried once, after which the chain holds the reduced fork
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P18` — when the retry fails too there is no third attempt, and a request made while the retry is pending posts nothing: the failure surfaces as a detached error, the reduce stays recorded and the chain keeps its fork
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P19` — the first reduce is mined and reverts out of gas, the EVM error handler resends it and the resend is mined: the chain adopts the reduced fork and no detached error is reported
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P20` — the runtime aborts while the reduce send is held after the local install, with the disposal held: the send released after the cut sends no transaction
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P21` — an adopt-only post prepared against the successor and sent after a later reduction of the successor became final reverts with `RaceConditionSnapshotUpdateNotLatestFork`; the refusal is settled: no detached failure, no retry, no further adoption post, and the chain snapshot stays where it was
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P22` — an adopt-only post prepared against the successor and sent after the successor's dispute opened reverts with `RaceConditionSnapshotUpdateDisputedFork`; the refusal is settled: no detached failure, no retry, no further adoption post, and the chain snapshot stays where it was
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P23` — an adopt-only post of a reduced fork with no participant, prepared and held at its send while a leaver's post of that fork closes the channel, reverts with `RaceConditionGenesisTimestampNotAvailable`; the refusal is settled: no detached failure and no retry
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P24` — a spectator whose applied inbound run is unavailable aborts cleanly at its reduction without a throw; the participants still reduce
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P25` — another reducer's committed reduction while this participant does not hold the reduced head is not challenged and does not throw
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P26` — a committed participant without reduce data (its applied inbound run unavailable) fails fatally at its reduction and schedules no retry
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P27` — a spectator behind the window's reduced head aborts cleanly at its reduction without a throw; the participants still reduce
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P32` — a reduction challenge refused with `ErrorCantParticipateInDispute` for a participant the chain does not list: it keeps its status, with no leave and no abort
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P33` — a committed participant that never received the window's reduced head and did not audit its dispute replays the head from the dispute's own proof and reduces like the others
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P34` — a later snapshot clears the window before the attempt's first kill period read: the completion resolves with nothing installed, no retry, no dispute and no abort
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P35` — a later snapshot clears the window while the attempt is held at its dispute read: the fresh kill period read finds no window and ends it the same way
- [x] `UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P36` — after a failed adopt-only post and its failed retry, a new request sends exactly one more post, and the chain adopts the reduced fork
