# DisputeBuilder.test.ts

Test file: [test/unit/DisputeBuilder.test.ts](../../../../../../test/unit/DisputeBuilder.test.ts)
Exercises: [DisputeBuilder.ts](../../../../implementation/source/src/disputeManager/DisputeBuilder.ts.md)

## Overview

The suite drives the builder on a running in-process channel, through `DisputeManager.constructDispute` and through the evidence comparison with another dispute. Every changed input reaches the builder through its real owner: authored blocks, `leaveChannel`, the participant timeout service and the validation pipeline.

The comparison cases check when the dispute built for a comparison is reused. Unchanged inputs reuse it, and the comparison reduces on the chain, not on the local diamond. A signature merged into the unchanged latest block causes a new build at the same height that adds no evidence. A chain that no longer allows the omission of auditing data causes a new build that posts the data; this case serves the earlier chain view with `serveChainReadsBefore`. A committed reduction of the fork drops the built dispute.

The construction cases change one input after a first construction (a newer block, an exit, a timeout, a fraud proof) and check that field in the next dispute. An honest auditor accepts the timeout case. The held case commits a newer block after the construction read the maintained proof and the tip: that construction proves the block it read throughout, and the next one proves the newer block.

## Tests

- `unchanged inputs → the second comparison reuses the dispute built for the first`: UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P3
- `the comparison of a dispute with the evidence already built reduces on the chain, never the local diamond`: REQ-MIRROR-6-0WSB4V.T1.P27
- `a valid signature merged into the unchanged latest block after a comparison → the next comparison builds again from current storage, at the same height, adds no evidence to the dispute built before the signature, and the chain accepts the rebuilt dispute`: REQ-DISPUTE-PIPE-6-6FZB9M.T1.P14, UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P1
- `a dispute built for a comparison omits its auditing data, then the chain no longer allows the omission → the next comparison builds again and posts the data`: UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P10
- `the fork's reduced result committed after a comparison → the built dispute is dropped`: UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P11
- `a newer latest block after a construction → the next dispute proves the later block`: UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P4
- `an exit started after a construction → the next dispute carries the self-removal`: UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P5, UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P3
- `a real timeout becoming eligible after a construction → the next dispute claims it and an honest auditor accepts it`: UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P6
- `real fraud evidence stored after a construction → the next dispute applies its proof and lists the slash`: UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P7
- `a newer block committed while construction is held after its one read of the maintained proof and tip → that construction proves the block it read throughout; the next construction proves the newer block`: REQ-DISPUTE-PIPE-6-6FZB9M.T1.P15, UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P2
