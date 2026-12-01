# SpectateServiceReplayBase.test.ts

Test file: [test/unit/SpectateServiceReplayBase.test.ts](../../../../../../test/unit/SpectateServiceReplayBase.test.ts)

## Overview

Exercises sync replay from the verified predecessor, including a compact proof with unavailable older coordinate history. The spectator is created and synced at genesis before the two initial blocks, so runtime startup cannot consume an active authoring window. The subsequent cutoff and final-block count preserve the equal-base and one-below-base premises.

The `staged install` cases (staging in `test/fixtures/SyncInstallStaging.ts`) hold the requester's sync
install after the proof is staged. With a conflicting block stored at the base height in that window as
a dispute audit stores its replayed blocks, outside the state mutex, the held install commits all the same. Without it the held install commits and the sync reaches the tip with no blacklist. A requester
that already holds the base, with its executed base block replaced by a conflicting one, aborts before any
install (the install entry is recorded as never called) and keeps its state. A runtime stopped while the
install is held returns false, keeps its state and does not blacklist the responder. When the install's
commit callback throws after the VM write, the VM is written back to the pre-install state, the install
state equals the state before the sync, the sync rejects with that same error and the responder is not
blacklisted.

The `monotonic install` cases (staging in `test/fixtures/MonotonicSyncInstallStaging.ts`) give two
honest sources different final points on one fork: the second tail writer and the observer stop
taking network confirmations, and the blind third writer takes the tail through its control port
and signs it, so only the first tail writer finalizes up to the tip. The observer syncs from that
source and installs the tip without ever holding the state at the other source's final point. Its
tip then keeps only the author's signature, so it cannot prove its own tip final and the other
source's proof is walked from below that point. The observer then syncs from the other source:
the sync succeeds with no blacklist, the install entry is recorded as never called, the replayed
block it never held stays absent, and its VM state equals the first source's. After network
confirmations flow again the participants author three blocks: the observer executes them, its
state matches, and it has no fraud proof, no dispute and no blacklisted participant. The spectator
stays `SYNCED`; the pending joiner stays `PENDING_PARTICIPANT` through the sync and is
`PARTICIPATING` once a live block seats it.

## Tests

- `requester's latest height equals the served base height → it keeps its own state as the replay base and syncs to the tip`: REQ-SP-10-JMVHTB.T5.P17, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P89
- `requester's latest height one below the served base height → the base is installed, then the sync reaches the tip`: REQ-SP-10-JMVHTB.T5.P18, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P90
- `a dispute audit stores a conflicting side block at the served base height between staging and commit → the held install commits and the sync reaches the tip`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P105
- `nothing stored between staging and commit → the held install commits and the sync reaches the tip`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P106
- `requester holds the base and its executed block conflicts with the served history → aborted, local state kept`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P107
- `runtime disposed while the install is held → nothing reaches the responder or another peer after the cut, the disposal is not held`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P101
- `the install's commit callback throws after the VM write → VM restored to the pre-install state, fork unchanged, the sync rejects with that error and no verdict on the responder`: UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P18
- `requester jumped past the base through another source's sync, then a payload based there → local state kept, no install, the next live blocks execute with no fraud proof`: INV-SYNC-3-A7A2ED.T1.P31, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P108
- `pending joiner jumped past the base through another source's sync, then a payload based there → local state kept, stays pending, the next live blocks execute with no dispute`: INV-SYNC-3-A7A2ED.T1.P32, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P109
- `requester kept the served base's state only as audit evidence and is served other bytes for it → it replays from the evidence state and syncs, the responder is not blacklisted`: REQ-SP-10-JMVHTB.T2.P16
