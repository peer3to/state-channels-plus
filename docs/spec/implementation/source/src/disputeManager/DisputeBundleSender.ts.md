# DisputeBundleSender.ts

> **Source:** [src/disputeManager/DisputeBundleSender.ts](../../../../../../src/disputeManager/DisputeBundleSender.ts)

## Requirements

- [`REQ-DISPUTE-PIPE-17-F8JXF8` (Independent submission results and retries)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-17-f8jxf8)
- [`REQ-DISPUTE-PIPE-5-RZZB48` (Mirrored canonical audit)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-5-rzzb48)
- [`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../../../../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)
  Partial: `gasLimitFor` funds one replay per transaction within `MAX_TRANSACTION_GAS`, but one bundle carries every fraud proof, so a bundle with several replays can need more than the cap; it is then sent at the cap and fails on-chain ([`FIND-GASEST-2-94YFZ6`](../../../../audit/open-findings.md#find-gasest-2-94yfz6)).
- [`REQ-SDK-ARCH-5-AAM7YK` (Chain submissions survive concurrent inclusion)](../../../../specification/runtime/sdk.md#req-sdk-arch-5-aam7yk)

## UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9

Replay sends funded upfront

- Setup: `dispute(forkId)` with a held fraud proof and `dispute(forkId, { kill })` with a stored proof and an open kill period on a running peer; a replaying kill refutes a timeout with posted calldata (`TimeoutCalldataPosted`) or challenges a state-proof block with an invalid transition, a non-replaying kill answers a dispute without a reason (`InvalidDisputeReason`), alone or in a bundle with the own upload; the chain's gas estimate is scaled, and the reads of `getStateTransitionReplayGas` and the latest block are recorded, changed or failed; one kill runs on a 6.5M (poker-sized) transition budget
- Oracle: A send with a call that replays a transition carries `gasLimit` = min(estimate + replay gas, `MAX_TRANSACTION_GAS`, latest block gas limit); any other send carries the estimate plus the signer's headroom and reads neither the replay gas nor the latest block; one read serves every later replaying send; a failed read is fatal and sends nothing; a replaying send capped below its need is mined and reverts, is not resent and rejects, and a bundle then lands none of its calls; a retry of a replaying send keeps its capped limit, a retry of a non-replaying send takes a fresh estimate

- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P3` — an upload without fraud proofs (plain or calldata) is sent at its estimate plus the signer's headroom and reads no replay gas
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P14` — a dispute bundle whose estimate is a fraction of the real one is sent at that estimate plus the replay gas
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P15` — a replaying kill whose `applyDisputeFraudProofs` estimate is a fraction of the real one, below the gas the kill uses, is sent at that estimate plus the replay gas, is mined, and slashes the disputer
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P10` — a dispute and a later kill share one replay-gas read
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P12` — a failed replay-gas read is fatal for a dispute: nothing is sent and it is not read again
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P13` — a failed replay-gas read is fatal for a kill: nothing is sent, it is not read again and the disputer stays unslashed
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P18` — a replaying kill whose estimate plus replay gas exceeds the latest block's gas limit (below `MAX_TRANSACTION_GAS`) is sent with that block's gas limit
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P19` — a kill whose latest-block read fails is fatal: nothing is sent and the disputer stays unslashed
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P17` — a kill whose stored proof is a `TimeoutCalldataPosted` refutation (a dispute fraud proof that replays the posted block) is sent at its estimate plus the replay gas, is mined, slashes the disputer and kills the timeout dispute
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P20` — a kill whose stored proof replays no transition (`InvalidDisputeReason`) is sent at its estimate plus the signer's headroom, without the replay gas, reads neither the replay gas nor the latest block, is mined, and slashes the spammer
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P23` — a bundle that kills a dispute without a reason (no replay) is sent at its estimate plus the signer's headroom, without the replay gas, reading neither the replay gas nor the latest block, and the kill lands
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P21` — a replaying kill whose estimate plus replay gas exceeds `MAX_TRANSACTION_GAS` is sent at `MAX_TRANSACTION_GAS`, is mined, and slashes the disputer
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P22` — a replaying kill on a 6.5M transition budget is sent at its estimate plus the replay gas, within `MAX_TRANSACTION_GAS`, is mined, slashes the disputer and kills the timeout dispute
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P24` — a bundle that kills a timeout dispute by refuting it with posted calldata (the only replaying proof) is sent at its estimate plus the replay gas, and the kill lands and slashes the disputer
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P25` — a kill whose stored proof is a `DisputeInvalidBlockInStateProofApplyFraudProof` (a state-proof block with an invalid transition) is sent at its estimate plus the replay gas, is mined, and slashes the submitter
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P26` — a dispute bundle whose estimate plus replay gas exceeds `MAX_TRANSACTION_GAS` is sent at `MAX_TRANSACTION_GAS`
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P27` — a dispute bundle whose estimate plus replay gas exceeds the latest block's gas limit (below `MAX_TRANSACTION_GAS`) is sent at that block's gas limit
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P28` — a replaying kill capped at the replay gas alone (below its need) is mined once and reverts, is not resent, rejects, leaves the timeout dispute committed, and slashes nobody
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P29` — a replaying kill-and-dispute bundle capped below its need is mined once and reverts as a whole, is not resent, `dispute` rejects fatally and no kill is sent alone
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P30` — a replaying kill capped at the replay gas alone whose retry preflight passes is resent at the replay gas, not a fresh estimate: both sends revert and the kill rejects
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P31` — a non-replaying kill whose estimate plus headroom runs out of gas is resent at a fresh estimate plus headroom, lands, and slashes the spammer
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P32` — a non-replaying kill lands at its estimate plus the signer's headroom while the replay-gas read would fail, because it never reads it
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P33` — a dispute whose only fraud proof replays nothing (`BlockDoubleSign`) sends its bundle at its estimate plus the signer's headroom and reads neither the replay gas nor the latest block
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P34` — a bundle that kills a dispute without a reason (no replay) and carries an invalid-transition fraud proof (replays) is sent at its estimate plus the replay gas
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P35` — a replaying kill on a 17M transition budget, whose replay gas is most of `MAX_TRANSACTION_GAS`, is sent at `MAX_TRANSACTION_GAS`, is mined and slashes the disputer
