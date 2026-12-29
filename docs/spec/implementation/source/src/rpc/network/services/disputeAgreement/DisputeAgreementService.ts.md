# DisputeAgreementService.ts

> **Source:** [src/rpc/network/services/disputeAgreement/DisputeAgreementService.ts](../../../../../../../../../src/rpc/network/services/disputeAgreement/DisputeAgreementService.ts)

## Requirements

- [`REQ-DISPUTE-AGREE-1-FRWRTH` (Share and audit views)](../../../../../../../specification/disputes/dispute-processing.md#req-dispute-agree-1-frwrth)
- [`REQ-DISPUTE-AGREE-2-3QNJ30` (One merge rule)](../../../../../../../specification/disputes/dispute-processing.md#req-dispute-agree-2-3qnj30)
- [`REQ-DISPUTE-AGREE-3-W2G7HF` (Commit to one outcome)](../../../../../../../specification/disputes/dispute-processing.md#req-dispute-agree-3-w2g7hf)
- [`REQ-DISPUTE-AGREE-4-VCDWEK` (Upload the final dispute)](../../../../../../../specification/disputes/dispute-processing.md#req-dispute-agree-4-vcdwek)
- [`REQ-DISPUTE-AGREE-5-B0A2G6` (The negotiation never delays the chain process)](../../../../../../../specification/disputes/dispute-processing.md#req-dispute-agree-5-b0a2g6)

## UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX

A member counts only valid views and signatures of required members, and penalizes nobody for an invalid one

- Setup: A running channel; one member receives views and signatures of the others, unchanged or with one field changed
- Oracle: The round keeps exactly the valid views; an ignored or invalid message leaves the sender connected and stores no counter evidence; a final dispute forms only from signatures that recover to their sender

- [x] `UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P1` — a view that names another author than its sender is dropped
- [x] `UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P2` — a view above the size limit of a sync answer is dropped
- [x] `UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P3` — a view beyond the second of one member is ignored
- [x] `UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P4` — a signature that does not recover to its sender over the merged dispute counts for nothing
- [x] `UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P5` — a signature beyond the second of one member is ignored
- [x] `UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P6` — a view built at a chain block the node has not reached is audited once the node reaches it
- [x] `UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P7` — a view built at a chain block the node does not reach within `agreementTime` does not count; a newer one of its sender does
- [x] `UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P8` — without the signature of the only required member there is no final dispute
- [x] `UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P9` — a view that differs from the shared one in its fraud proofs only goes out as a replacement; an equal one does not
- [x] `UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P10` — a view replaced while it waits for its chain block is never audited; the newer one counts at once
