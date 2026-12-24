# E2E-BlockQueueManager.test.ts

Test file: [test/e2e/E2E-BlockQueueManager.test.ts](../../../../../../test/e2e/E2E-BlockQueueManager.test.ts)

## Overview

The suite exercises `BlockQueueManager` on real running sessions — real blocks, real signatures,
live collaborators — poking the component host-side through the harness control RPC
(`ingestBlockConfirmationWait`, `execOnHost`, query/byzantine/rpcStub services). It covers the
ingest guards (forged author signature, author signatures in contract-rejected encodings,
wrong-channel block, outsider-authored block), the
queue-timeout expiry branches (a future block its source cannot prove, queued-entry merge into a
stored block with strays stripped and the supplier blacklisted, unknown-fork probe that asks only
the sender, never the author, and blacklists a sender whose proof leaves the fork out, including a genuine old-fork
block replayed to a later spectator), the wrong-fork recovery paths
(local reduction at ingest when the current fork is disputed, quarantine-for-sync of unknown
forks, queue drain after a fork transition), the `wrongGenesisDetected` strategy fallback with and
without a genesis snapshot, blocks of a left fork inside and after the grace time, and the queue-timeout window arithmetic.
The allowance and stored-copy quota cases send variants of a supplier's own signature, check the bounded
retention, and expect the supplier's blacklist as a double signer.
Oracles are storage/queue/blacklist/connection state read over the query RPC, event-spy counts
(`onSetState`, dispute events), recorded rpc-stub call counts and targets, and — in the host-side
unit-scope tests — captured scheduler calls and strategy return values. The validation predicate
chain itself is out of scope (owned by `test/unit/ValidationService.test.ts`), as is on-chain
dispute adjudication. The formerly bundled permutations are now split into one-scenario IDs, so
the expiry branches this suite demonstrates are assigned per test; expiry branches the suite
does not reach (`UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P1` gate order, `.P3` generic drop, `.P4`
stale-fork silent drop at expiry, `.P5` own-fork coalescing, `.P7` schedule branch) stay
unassigned.
The signature-encoding case holds back an author's next block (stubbed broadcast), then feeds the
observer that block with each contract-rejected re-encoding of the author's real signature from
`SignatureEncodingFixture`, relayed by a third peer. Every copy blacklists its supplier and the block stays out of storage, so it is
neither committed nor countersigned. The same bytes with the canonical signature are then
committed, and the stored block carries the observer's countersignature — the positive control
that the refusals were about the encoding only.
The first test (`known slashes reject network contributions even when slash log recovery fails`)
runs the shared `assertSlashAdmission("failed-recovery")` helper; no permutation is assigned to it
yet.
Spectator spawns in this suite go through the shared `addSpectatorAuthoring` helper (`test/harness/JoinActions.test.ts.md`): the spawn runs unawaited while the named participants keep authoring, bounded by literal minimum and maximum block counts, so no spawn or promotion sits inside an idle authoring window.

The spectator drain case holds a fresh spectator's sync with the channel tip in its payload and
suppresses its queue timeouts; a copy of the tip is ingested and queues, and the next block reaches the
spectator by the participants' gossip, which `WaitForSyncStatusGuard` retains (recorded, not yet at queue
intake) while the sync is held. Once the sync stores the tip, the spectator must apply the gossiped block
and hold no queued entry for it.

The committed-dispute case holds one observer's reductions and queue timeouts. The leader authors
its real next block off the wire, so the other participants time it out and commit a dispute
against the current fork. Before that commitment, the observer queues a future block from the
leader. After the commitment the queued entry and the leader's genuine next block, delivered
afterwards, are both queued, and neither is executed or stored. The observer's next height and fork stay unchanged.

## Tests

- `known slashes reject network contributions even when slash log recovery fails`: none
- `an unknown-source copy that arrives while a sync toward its sender runs asks the sender for its own proof: the valid proofs leave the sender absent, so it is blacklisted with nothing queued`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P24
- `failed ingress sync ends intake with a counted close of its sender, no blacklist and no queued triggering block`: REQ-GOSSIP-4-J5Z4DF.T1.P29, INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P25, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P58
- `a real slash rejects the next supplier copy without changing held honest work`: REQ-GOSSIP-4-J5Z4DF.T1.P4, INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P3
- `repeated stored network copies from one source while the first merge is held: a copy filling the source's quota with distinct eligible signers adds exactly the missing signature, the held bytes stay; valid signature variants of the held source add none, its held bytes stay and it is blacklisted`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P22
- `one supplier's valid signature variants cannot spend another participant's allowance`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P6, REQ-ID-5-GW1ZEY.T1.P18
- `observed slash removes cached eligibility before the next stored network copy`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P7
- `an authoritative slash refresh discards a cache-miss copy without sync`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P8
- `a pending join cache miss refreshes from chain before stored-copy admission without sync`: REQ-GOSSIP-4-J5Z4DF.T1.P2, INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P9, REQ-GOSSIP-4-J5Z4DF.T1.P34, UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P10
- `a delivered pending join event admits the first network copy without another read`: REQ-GOSSIP-4-J5Z4DF.T1.P3, INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P10
- `successful ingress sync ends the request without queueing the triggering copy`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P26, REQ-GOSSIP-4-J5Z4DF.T1.P35
- `independent source allowances preserve honest signatures for ordinary processing`: REQ-GOSSIP-4-J5Z4DF.T1.P10, INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P23
- `stored block survives malformed confirmations from one eligible network supplier`: REQ-GOSSIP-4-J5Z4DF.T1.P11, INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P15
- `ingest rejects a block confirmation with a forged author signature`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P17
- `ingest refuses author signature encodings the contracts reject, then commits the canonically signed block`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P40, INV-MIRROR-1-VAF778.T1.P10
- `ingest drops a wrong-channel block and cuts the transport when the sender is known`: REQ-BLOCK-PIPE-2-PCXNT6.T1.P10
- `a block confirmation whose block bytes do not decode still cuts its sender`: REQ-GOSSIP-2-9PMMNH.T1.P4, UNIT-TEST-STATE-TRANSITION-METHODS-1-AVMVVT.P3
- `ingest cuts both an eligible relayer and the author of an outsider-authored block`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P18
- `future block whose source proves its lineage at queue timeout is applied and the source kept`: REQ-BLOCK-PIPE-4-CF52J6.T1.P7, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P8
- `future block at a height its source holds a different block at queue timeout is dropped and the source excluded`: REQ-BLOCK-PIPE-4-CF52J6.T1.P8, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P10
- `junk supplier is excluded even when another sync toward it is in flight at queue timeout`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P12
- `future block at a height its source never reached at queue timeout is dropped and the source struck`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P11
- `a spectator whose sync stores a queued tip copy applies the next gossiped block without its queue timeout`: REQ-BLOCK-PIPE-6-XQ0RTT.T1.P7
- `queued entry that becomes stored merges at queue timeout: strays stripped, supplier blacklisted`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P6
- `recovers the first reduced-fork block by reducing locally at ingest`: REQ-BLOCK-PIPE-9-QA66GT.T1.P5
- `a disputed-fork check during ingest that no RPC provider answers is fatal, a local failure: nothing queued or stored, the honest sender not blacklisted`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P54, REQ-GOSSIP-2-9PMMNH.T2.P1
- `a kill-period chain read no RPC provider answers while scheduling fork recovery is fatal, a local failure: nothing queued or stored, the honest sender not blacklisted`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P55, REQ-GOSSIP-2-9PMMNH.T2.P2
- `a chain read no RPC provider answers during the sender's eligibility refresh is fatal, a local failure: the copy not queued, the honest sender not blacklisted`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P56, REQ-GOSSIP-2-9PMMNH.T2.P3
- `an absent sender whose intake-gate sync fails on our side: fatal, an internal failure; the copy is not queued, the sender gets no verdict`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P57, REQ-GOSSIP-2-9PMMNH.T2.P4, UNIT-TEST-STATE-TRANSITION-METHODS-1-AVMVVT.P4
- `an absent sender whose intake-gate sync meets a chain read no RPC provider answers on our side: fatal, a local failure; the copy is not dropped for redelivery, the sender gets no verdict`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P71
- `queues an unknown-fork block for sync; the failed sync, not the queue, punishes the supplier`: REQ-BLOCK-PIPE-4-CF52J6.T1.P13, REQ-BLOCK-PIPE-4-CF52J6.T1.P6
- `a queue timeout accepts a proved successor fork without excluding the supplier or author`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P13, REQ-SYNC-1-T2589H.T1.P8
- `unknown-fork timeout asks only the sender to sync, never the author`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P9, REQ-BLOCK-PIPE-4-CF52J6.T1.P10
- `an unknown-fork block sent after the participant's current fork was in place: only the sender is asked; its valid latest-fork proof does not prove the block's fork, so it is blacklisted; the participant stays PARTICIPATING and the author keeps it`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P19
- `a later spectator that never held an old fork receives a replayed block of it: only the replayer is asked to prove it; its latest-fork proof is of another fork, so the replaying participant is blacklisted and the spectator aborts`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P27
- `still recovers via local reduction when the raced block is on yet another unknown fork; its sender serves the latest fork, not the block's fork: blacklisted with no strike, although the block arrived before the fork change`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P20
- `drains an early reduced-fork block once the fork transition catches up`: REQ-BLOCK-PIPE-6-XQ0RTT.T1.P4
- `missing genesis: no proof to build, sources blacklisted, no dispute`: none
- `present genesis: builds the WrongGenesis proof and disputes the fork`: REQ-BLOCK-PIPE-8-N529VH.T1.P10
- `never validates an entry whose fork is not current`: REQ-BLOCK-PIPE-6-XQ0RTT.T1.P8
- `learning the dispute freezes the fork at once: both queued blocks of the fork stay queued while the fork is still current, before any queue timeout or reduction`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P28
- `a committed dispute keeps the queued block and queues the leader's genuine next block, and executes neither; the head stays put`: REQ-LIF-7-0XZBDM.T1.P1
- `a spectator that left the fork receives a block on it after the grace period: the sender is blacklisted at once with no sync request, and the spectator aborts`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P29
- `a participant that left the fork receives a block on it after the grace period: the sender is blacklisted at once with no sync request, and the participant stays PARTICIPATING`: REQ-BLOCK-PIPE-13-F31AE4.T1.P2
- `a participant that left the fork, its retained proof full at the chain's milestone block bound, receives a new-height block on it after the grace period: judged as an old-fork block, not as a block at the bound; the sender is blacklisted at once with no sync request`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P30
- `a participant that left the fork receives a block on it within the grace period → dropped with no verdict: no blacklist, no strike, no sync request, not queued`: REQ-BLOCK-PIPE-13-F31AE4.T1.P1
- `a participant that left the fork receives a block on it within the grace time, but a posted snapshot pruned the new fork's block zero → the grace period is over: the sender is blacklisted`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P31
- `a block on the fork that arrived before the change and is processed after it is dropped with no verdict: no blacklist, no strike, no sync request`: REQ-BLOCK-PIPE-13-F31AE4.T1.P3
- `a final block on the successor pruned its block zero with grace time left → the grace is over: the sender of a block on the left fork is blacklisted with no sync request, and the participant stays PARTICIPATING`: REQ-BLOCK-PIPE-13-F31AE4.T1.P4
- `one block on the left fork from two senders, the first copy before the change and the second after the grace period → only the second sender is blacklisted, also when the first copy is processed last`: REQ-BLOCK-PIPE-13-F31AE4.T1.P5
- `a spectator's block on an unknown fork arrived before its fork change and is probed after it; the sender proves the successor, not the block's fork → the sender is blacklisted with no strike and the spectator aborts`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P32
- `schedules the full window fresh, only the remainder after aging, and nothing at the deadline`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P2
