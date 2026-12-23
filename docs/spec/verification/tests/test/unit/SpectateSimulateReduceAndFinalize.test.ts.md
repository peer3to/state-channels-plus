# SpectateSimulateReduceAndFinalize.test.ts

Test file: [test/unit/SpectateSimulateReduceAndFinalize.test.ts](../../../../../../test/unit/SpectateSimulateReduceAndFinalize.test.ts)
Exercises: [SyncWindowLineage.ts](../../../../implementation/source/src/rpc/network/services/spectate/SyncWindowLineage.ts.md)

## Overview

The cases call the private `simulateReduceAndFinalize` of `SyncWindowLineage`, an `eth_call` of the chain's `reduceAndFinalize`, with the inputs of a real served window. The disputed window reduces to a fork that applies a top-up. Reductions of the peers are held, so the chain window is unreduced until a case reduces it.

The title value `false` stands for the outcomes `Final` and `Missing`; `true` stands for `Committed`.

The last case runs a whole sync and clears the window before the reduction call.

## Tests

- `expired unreduced window with its served inputs → true, the chain window stays unreduced`: UNIT-TEST-SPECTATE-SERVICE-3-2QP6RF.P1, INV-ENFDIS-1-1K65DT.T1.P1
- `window the chain reduced to the expected fork → false: the call only checks the claim and commits nothing, the chain keeps its fork`: UNIT-TEST-SPECTATE-SERVICE-3-2QP6RF.P2, INV-ENFDIS-1-1K65DT.T1.P4
- `window the chain reduced to another fork than expected → throws the expectation mismatch, the chain keeps its fork`: UNIT-TEST-SPECTATE-SERVICE-3-2QP6RF.P3, INV-ENFDIS-1-1K65DT.T1.P7
- `disputes naming a fork without a dispute window → false: the call passes without a window to reduce, the chain window stays unreduced`: UNIT-TEST-SPECTATE-SERVICE-3-2QP6RF.P4
- `disputes naming a channel without a dispute window → false: the call passes without a window to reduce, the chain window stays unreduced`: UNIT-TEST-SPECTATE-SERVICE-3-2QP6RF.P5
- `inbound list with a fabricated successor → throws the inbound validation revert`: UNIT-TEST-SPECTATE-SERVICE-3-2QP6RF.P6
- `unreduced window in its kill period → throws the kill period revert, the chain window stays unreduced`: UNIT-TEST-SPECTATE-SERVICE-3-2QP6RF.P7
- `a sync read the served unreduced window on chain, and the chain cleared it before the sync's own reduction call → abstained: no rejection, no strike, the responder is not blacklisted`: REQ-SYNC-4-AWHFPA.T1.P24, UNIT-TEST-SYNC-WINDOW-LINEAGE-1-0VCHCF.P8
