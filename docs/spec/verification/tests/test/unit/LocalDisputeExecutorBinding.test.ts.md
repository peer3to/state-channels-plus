# LocalDisputeExecutorBinding.test.ts

Test file: [test/unit/LocalDisputeExecutorBinding.test.ts](../../../../../../test/unit/LocalDisputeExecutorBinding.test.ts)
Exercises: [LocalDisputeExecutor.sol](../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/LocalDisputeExecutor.sol.md)

## Overview

Twelve cases over the two local contracts the runtime binds. Two read the generated
`LocalDisputeExecutor__factory.abi`: it declares exactly the eight functions that run the state
machine, and neither `getStateSnapshot` nor `getParticipants`, so no chain getter is offered against
the executor's empty storage.

One case reads the generated `UtilityFacet__factory` ABI and requires every name in `LOCAL_UTILITY_CHECKS`, the list the runtime's binding type is derived from, to be a `pure` function, so a view getter added to the list fails (the type check alone would accept it).

The other cases deploy the contracts into a local VM through the production factory
(`createDiamondStateMachine` over a Math state machine, with no mocks) and call them through the
runtime's own bindings. On the local `UtilityFacet`, each of `hasDisputeReason`,
`isDisputeInboundAnchorBehindLatestState` and `isBlockAuthorParticipant` is called once for a case
that holds and once for a case that does not, over factory-built disputes, snapshots (pinned by
their real hash) and blocks. On the executor, `verifyOutboundMessageBlocks` runs three runs between
factory-built snapshots: an empty run between equal snapshots is valid, a one-block run whose
message balance sums to the upper snapshot's total withdrawals is valid (the sum is taken by the
state machine the executor holds), and an empty run that does not reach the upper snapshot's
outbound head is invalid. The three delegations that need a revert or a state proof are covered by
the forge suite of the dispute verification facet.

## Tests

- `declares exactly the eight functions that run the state machine`: UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-3-RMWJ6M.P1
- `declares no chain getter, which would read the executor's empty storage`: UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-3-RMWJ6M.P2
- `every check the binding offers is a pure function of the UtilityFacet ABI`: UNIT-TEST-UTILITY-FACET-4-FQS5FG.P7
- `hasDisputeReason: a self-removal dispute has a reason`: UNIT-TEST-UTILITY-FACET-4-FQS5FG.P1
- `hasDisputeReason: a dispute with no timeout, slash, self-removal, forced inbound or window requirement has none`: UNIT-TEST-UTILITY-FACET-4-FQS5FG.P2
- `isDisputeInboundAnchorBehindLatestState: an inbound height below the snapshot's is behind`: UNIT-TEST-UTILITY-FACET-4-FQS5FG.P3
- `isDisputeInboundAnchorBehindLatestState: the snapshot's own inbound height and hash are not behind`: UNIT-TEST-UTILITY-FACET-4-FQS5FG.P4
- `isBlockAuthorParticipant: the author of a block is a participant of the previous snapshot`: UNIT-TEST-UTILITY-FACET-4-FQS5FG.P5
- `isBlockAuthorParticipant: an author in neither snapshot is not a participant`: UNIT-TEST-UTILITY-FACET-4-FQS5FG.P6
- `verifyOutboundMessageBlocks: an empty run between equal snapshots is valid`: UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-3-RMWJ6M.P3
- `verifyOutboundMessageBlocks: a run whose balances sum to the upper snapshot's total is valid`: UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-3-RMWJ6M.P4
- `verifyOutboundMessageBlocks: a run that does not reach the upper snapshot's outbound head is invalid`: UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-3-RMWJ6M.P5
