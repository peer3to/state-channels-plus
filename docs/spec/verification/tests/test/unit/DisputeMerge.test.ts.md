# DisputeMerge.test.ts

Test file: [test/unit/DisputeMerge.test.ts](../../../../../../../test/unit/DisputeMerge.test.ts)
Exercises: [DisputeBuilder](../../../../implementation/source/src/disputeManager/DisputeBuilder.ts.md)

## Overview

Real views of running members are merged by the builder of one or two members. Only the varied field of a view is changed.

## Tests

- `two members that hold the same views in another order build identical bytes, on the lowest address's view`: REQ-DISPUTE-AGREE-2-3QNJ30.T1.P1, UNIT-TEST-DISPUTE-BUILDER-MERGE-1-FDAWA3.P1
- `a view of a higher address proves a newer block → it is the base and its author is the disputer`: REQ-DISPUTE-AGREE-2-3QNJ30.T1.P2
- `the leaves of all views are listed once each in address order`: REQ-DISPUTE-AGREE-2-3QNJ30.T1.P3
- `a slashed member's view gives no base, timeout or leave, and its leave is not listed`: REQ-DISPUTE-AGREE-2-3QNJ30.T1.P4
- `a slashed member's dispute that stands in the window still counts for the base`: REQ-DISPUTE-AGREE-2-3QNJ30.T1.P5
- `a slash of an address that is no participant of the base state is left out`: REQ-DISPUTE-AGREE-2-3QNJ30.T1.P6
- `the plain timeout of another view at the height after the base → kept, and forced`: REQ-DISPUTE-AGREE-2-3QNJ30.T1.P7
- `a view a block behind times out the writer of that block → that timeout wins the reduction and no dispute can state it: nothing is merged`: REQ-DISPUTE-AGREE-2-3QNJ30.T1.P8
- `a view a block behind has a timeout and another lists a slash → the slash cancels the timeout, and the merged outcome is the reduction's`: REQ-DISPUTE-AGREE-2-3QNJ30.T1.P14
- `a timeout of the next writer next to a slash → the merged dispute states no timeout, and its outcome is the reduction's`: REQ-DISPUTE-AGREE-2-3QNJ30.T1.P18
- `two leaves in views at different blocks → the merged outcome is the reduction's`: REQ-DISPUTE-AGREE-2-3QNJ30.T1.P15
- `two views time out the next writer → the merged outcome is the reduction's`: REQ-DISPUTE-AGREE-2-3QNJ30.T1.P16
- `a base whose author has no reason → the merged dispute needs no open window`: REQ-DISPUTE-AGREE-2-3QNJ30.T1.P17
- `a joiner's view names a newer inbound head than the base → the merged dispute carries that head`: REQ-DISPUTE-AGREE-2-3QNJ30.T1.P13
