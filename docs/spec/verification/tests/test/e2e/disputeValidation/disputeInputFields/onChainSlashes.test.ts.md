# onChainSlashes.test.ts

Test file: [test/e2e/disputeValidation/disputeInputFields/onChainSlashes.test.ts](../../../../../../../../test/e2e/disputeValidation/disputeInputFields/onChainSlashes.test.ts)

## Overview

Three tests change `dispute.input.onChainSlashes`. A listed address that is not slashed on chain, and a list with more addresses than the channel has participants, are refused at upload with `RaceConditionOnChainSlashes`: nothing is committed and nobody is slashed. In the third test a participant is slashed and removed through a full dispute cycle, and a later dispute lists that address although the snapshot no longer has it. That dispute commits without auditing data and is killed as `InvalidDisputeReason`.

## Tests

- `dispute.input.onChainSlashes includes address not slashed on-chain → upload refused with RaceConditionOnChainSlashes, nothing committed, nobody slashed`: none
- `dispute.input.onChainSlashes contains address not in latestStateSnapshot participants → InvalidDisputeReason`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P20, UNIT-TEST-DISPUTE-FRAUD-PROOF-SERVICE-1-ZVPVC0.P13, REQ-DISPUTE-PIPE-5-RZZB48.T1.P16, REQ-DIS-1-XAJ1VA.T1.P5
- `dispute.input.onChainSlashes has more distinct addresses than the channel has participants → upload refused with RaceConditionOnChainSlashes, nothing committed, nobody slashed`: none
