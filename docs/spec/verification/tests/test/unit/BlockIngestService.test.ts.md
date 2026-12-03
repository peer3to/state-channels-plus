# BlockIngestService.test.ts

Test file: [test/unit/BlockIngestService.test.ts](../../../../../../test/unit/BlockIngestService.test.ts)
Exercises: [BlockIngestService.ts](../../../../implementation/source/src/stateManager/ingest/BlockIngestService.ts.md)

## Overview

The suite drives the ingest boundary with real confirmations from a teleported session: stale-fork
recognition (current fork, zero hash, invented fork, the fork left behind by a dispute, non-current forks
known through a genesis snapshot or a held block), an already stored block confirmed twice, the on-chain
timestamp recorded on the stored block, a sourceless bad confirmation, carried inbound message runs that
advance or hold the store head, and the reject paths of the full pipeline. The mapped timestamp case waits
for the store to hold the timestamp instead of reading the block right after the confirmation returns:
the ingest reply lands before the store write, so an immediate read raced the recording. Oracles are the
queue storage, the stored block's timestamp, the peer cut set, and the harness hooks.

Two tests replay a dispute's state proof as the dispute audit does: the validation probe
(`runBlockConfirmationStructUnderDispute`) calls `onBlockConfirmationStruct` with a real
`DisputeValidationStrategy` for a constructed dispute at unfinalized index 0, with the replayed
block's bytes replaced by a hash that does not decode. When the dispute's own state-proof block is
also replaced, the canonical structure predicate finds it invalid: the probe returns
`{ accepted: false, threw: null }` and exactly one `DisputeInvalidBlockStructure` proof is stored.
When the state proof keeps its honest block, the predicate finds it valid: the probe returns
`{ accepted: true, threw: null }` and no proof is stored. Neither path throws, including the refusal
log over the undecodable bytes.

One test starts three peers with a 17M transition budget (`MAX_TRANSACTION_GAS` raised to 34M so its
replay requirement fits) and gives one non-leader peer the EVM's
default call gas (`executorCallGasLimitByPeer`), below what that budget needs. The leader authors the
next block off the wire (`authorNextBlockOffWireWait`), and the full ingest runs on the limited peer
(`runBlockIngest`): it throws an error naming `ErrorInsufficientGasForStateTransition`, returns no
keep-connection answer, fires no `invalidStateTransitionDetected` hook, stores no fraud proof,
disputes no fork and disconnects nobody, and the peer's next writer and next block height are
unchanged. The same confirmation on a third peer commits: keep-connection `true`, no error, no fraud
proof, no hook, and the height advances by one.

One reject-path test runs the wrong-snapshot-hash block through `runBlockIngest` on an observer whose
next local state write fails once and whose runtime abort is held: the probe still returns
keep-connection `false` with no error and the `invalidStateTransitionDetected` hook, the snapshot
assembly logs exactly one "failed to restore … aborting" error, one abort is held, and once it is
released the observer's `onAbort` fires.

The parked-delivery case parks a valid block on an observer's held state mutex, disposes the observer
with its disposal held and then frees the mutex: no frame from the observer reaches the other peers,
its nonce is unchanged and a rebuilt runtime for its signer engages.

The signer-admission cases feed an off-wire block with an extra signature to one observer. Two
observers hold their InboundMessagesProcessed events while the block carries a top-up they never
stored: a never-member signature is stripped and the sender cut, and a leaver signature at a peer
whose departure hop is not final is stored, both on the first judgement while the event is still
held. A spectator synced above an anchor that consumed a top-up it never stored, with its events
held, strips a never-member signature without cutting the sender and stores the block at once.
A joiner added and removed in one hop signs a fresh block above its exit while a recording stub
notes the state-mutex task at every inbound-run load: runs are loaded, none while the mutex is held
for the block, and the signature is stored. In a second case the observer lost the newest inbound
block of that run (`stageHopRunRecoverable`) and its inbound writes run, so only event recovery from
the chain restores it: the recovery runs before the mutex, the block is never held for the run
(`recordInboundRunHolds`), and it is stored on its first judgement with the signature.

Two cases hold a fresh block for an inbound run its observer lost
(`ingestFreshBlockAwaitingLostRun`): the observer's own hop lost the newest inbound block of its
consumed run and its inbound writes are held, and the block carries the joiner's signature. The
block is held off the queue and not stored. When the run arrives, the block is judged and stored
with the signature. When the run never arrives, the block leaves the hold at the end of its
agreement window and expires: it is neither held nor queued, and it is not stored.

## Tests

- `fresh signer validation reads the resulting participant union before persisting the snapshot`: UNIT-TEST-BLOCK-INGEST-1-JV64AS.P3
- `current fork, zero hash and an invented fork → all not stale`: none
- `the fork we left behind after a dispute → stale`: none
- `a non-current fork whose genesis snapshot we hold → stale`: none
- `the same confirmation ingested twice → accepted, signatures unchanged`: UNIT-TEST-BLOCK-INGEST-1-JV64AS.P4
- `a confirmation carrying an on-chain timestamp → the stored block records it`: UNIT-TEST-BLOCK-INGEST-1-JV64AS.P2
- `stray signatures on a stored block → stripped and supplier cut`: none
- `a sourceless bad confirmation → rejected without cutting any peer`: none
- `an undecodable replayed block whose state-proof structure is valid → true, no proof, no throw`: UNIT-TEST-BLOCK-INGEST-1-JV64AS.P8
- `a block one peer's local EVM refuses to run throws out of its ingest with no fraud proof, no dispute and the VM restored, while another peer commits it`: UNIT-TEST-BLOCK-INGEST-1-JV64AS.P9, REQ-ENFSM-1-DKJCY2.T1.P13
- `a run linked to a held inbound block → the store head advances with the snapshot`: UNIT-TEST-BLOCK-INGEST-2-8ZE5Z8.P1
- `runs with no reachable ancestor → persisted, the head never moves above the gap`: UNIT-TEST-BLOCK-INGEST-2-8ZE5Z8.P2
- `a linked writer block with a wrong snapshot hash → invalid transition, VM turn restored`: none
- `a linked writer block with a wrong snapshot hash whose restore fails → invalid transition, the runtime aborts`: UNIT-TEST-SNAPSHOT-ASSEMBLY-1-4G64J7.P14
- `a forged inbound message block → forged hook fires, block rejected`: UNIT-TEST-SPECTATINGVALIDATION-STRATEGY-1-CTD8AH.P28
- `a rejected block carrying a real inbound run → the run is not stored, the head stays put`: none
- `a valid block parked on the state mutex when the runtime is disposed → nothing leaves the runtime once the mutex frees`: UNIT-TEST-BLOCK-INGEST-1-JV64AS.P15
- `a leaver signs a fresh block above its exit at a peer whose final point is past the exit → its signature is stripped, the sender is kept and not cut`: REQ-BLOCK-PIPE-11-DCHAJ2.T1.P11
- `a key that was never in the channel signs a fresh block → its signature is stripped, the sender cut, and the block stored`: REQ-BLOCK-PIPE-11-DCHAJ2.T1.P10
- `a fresh block whose confirmations carry a signature that recovers no signer → its admission loads no run for it: the signature is stripped, the sender cut, and the block stored`: REQ-BLOCK-PIPE-11-DCHAJ2.T1.P25
- `a never-member key signs a fresh block whose own carried inbound run the peer cannot fetch → judged at once: its signature is stripped, the sender cut, and the block stored while the run's events are still held`: REQ-BLOCK-PIPE-11-DCHAJ2.T1.P15
- `a leaver signs a fresh block above its exit, the block carrying an inbound run the peer cannot fetch, at a peer whose departure hop is not final → admitted at once: the block is stored with that signature and the sender is not cut`: REQ-BLOCK-PIPE-11-DCHAJ2.T1.P14
- `a joiner's signature on a fresh block needs an inbound run this peer lost → the block is held off the queue with no retry and not stored, then judged once the run arrives: stored with the signature`: REQ-BLOCK-PIPE-11-DCHAJ2.T1.P22, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P68
- `a fresh block held for an inbound run this peer lost, and the run never arrives → at the end of its agreement window it leaves the hold and expires: not held, not queued, not stored`: REQ-BLOCK-PIPE-11-DCHAJ2.T1.P23, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P69
- `a fresh block held for an inbound run this peer lost, and the run never arrives → it leaves the hold only once its agreement window has ended, so the next judgment expires it: it is never held again`: REQ-BLOCK-PIPE-11-DCHAJ2.T1.P24, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P70
- `a leaver signs a fresh block above its exit at a peer whose departure hop is not final, while a queued stored-proof write is held → judged without waiting for the write: the block is stored with that signature while the write is still held`: REQ-BLOCK-PIPE-11-DCHAJ2.T1.P20
- `a joiner added and removed in one hop signs a fresh block above its exit, with the stored-proof writes held → the inbound run its admission reads is loaded once, before the state mutex, the judgement under the mutex loads none, and the signature is admitted`: UNIT-TEST-BLOCK-INGEST-1-JV64AS.P16
- `a joiner added and removed in one hop signs a fresh block above its exit, and this peer lost the newest inbound block of that hop's run while the chain keeps its log → the run is recovered from the chain before the state mutex, never under it: the block is never held and is stored on its first judgement with the signature`: UNIT-TEST-BLOCK-INGEST-1-JV64AS.P17
