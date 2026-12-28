# E2E-FinalDispute.test.ts

Test file: [test/e2e/E2E-FinalDispute.test.ts](../../../../../../test/e2e/E2E-FinalDispute.test.ts)

## Overview

The suite stages threshold-final disputes (signed by the full participant set) on a real four-peer
channel via the harness helpers `submitFinalDispute` / `submitFinalDisputeFromStoredEvidence` and
resolves them on-chain with `resolveFinalDispute`. It asserts the final-dispute fast path in the
reduction stack: the exact final output (fork id and genesis timestamp) is installed without
running `validateDispute`, a late non-final delivery of the dispute against the source fork, which
is no longer current, replayed at the final dispute's own log coordinate, enters no validation and leaves the successor authoring and finalizing blocks, a queued ordinary reduction task released afterwards is a no-op (no
second `onSetState`; the completed reduction joins the final fork), duplicate completion via
`awaitReduction` is idempotent, and a peer whose `DisputeCommitted` delivery was withheld still
lands on the exact final output during reduction. A participant with a pending leave whose turn falls
after a direct final-dispute reduction has its leave re-homed onto the reduced fork and settled exactly once.
That case authors only after every honest peer reports the completed reduction and the honest mesh
is back in sync, because the reconnect after reduction outlasts one write's sync wait on a loaded farm.
A forced failure of final-dispute output
preparation propagates as a fatal host error while the peer stays `PARTICIPATING`. In the last
two cases the threshold-final dispute ends at an unfinalized tail that the slashed, excluded peer never
received: that peer replays the tail from the dispute's own proof and leaves the channel, or fails fatally when it
holds no state to replay from. The honest peers install the successor and author on it. Oracles are
host-side queries (fork ids, genesis timestamps, completed-reduction lookups, status), event-spy
counts, and quiesced host errors. Ordinary (non-final) reduction submission outcomes are out of
scope (`E2E-ReductionManager`, `test/stateManager/ReductionManager.test.ts`).
The pending-leave case keeps the writer slot alive through the shared `keepAuthoringUntil` helper while the
exit snapshot lands, with the leaver marked AFK from its exit turn on.

## Tests

- `threshold-final dispute installs its exact output and can post the next snapshot`: REQ-ENFDIS-1-8CSA6B.T1.P4, REQ-LIF-7-0XZBDM.T1.P3
- `direct final-dispute reduction re-homes a pending leave onto the reduced fork and settles it once`: REQ-DISPUTE-PIPE-3-PHE3SQ.T1.P19
- `threshold-final dispute makes a queued reduction timeout a no-op`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P4
- `duplicate completion is idempotent`: none
- `missed final-dispute delivery recovers the exact final output during reduction`: REQ-DIS-6-Y92H1M.T1.P16
- `failed final-dispute preparation propagates without abandoning participation`: REQ-DIS-6-Y92H1M.T1.P15
- `a threshold-final dispute ends at an unfinalized tail the slashed, excluded peer never received → the slashed peer replays the dispute's proof, installs the successor without a seat and leaves the channel with no abort, the honest peers author on the successor`: REQ-DISPUTE-PIPE-5-RZZB48.T4.P15
- `the slashed, excluded peer holds neither the unfinalized tail of a threshold-final dispute nor the state the tail starts from → it fails fatally on the missing latest state and aborts, the honest peers author on the successor`: REQ-DISPUTE-PIPE-5-RZZB48.T4.P13
