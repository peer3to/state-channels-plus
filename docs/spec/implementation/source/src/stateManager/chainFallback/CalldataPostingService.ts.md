# CalldataPostingService.ts

> **Source:** [src/stateManager/chainFallback/CalldataPostingService.ts](../../../../../../../src/stateManager/chainFallback/CalldataPostingService.ts)

## Requirements

- [`REQ-DA-1-NVV85Z` (Block data whose calldata commitment is posted MUST be recoverable from the…)](../../../../../specification/security/data-availability.md#req-da-1-nvv85z)

## UNIT-TEST-CALLDATA-POSTING-SERVICE-1-P42419

Conditional publication and receipt recovery

- Setup: Real session; invoke maybePostBlockOnChain with stored or absent block; run the delayed task after its block became final, was pruned, or its fork was left
- Oracle: Post only a block of the current fork that is not final; handled receipt failures do not escape through diagnostic collection

- [x] `UNIT-TEST-CALLDATA-POSTING-SERVICE-1-P42419.P1` — fully signed block posts nothing
- [x] `UNIT-TEST-CALLDATA-POSTING-SERVICE-1-P42419.P2` — missing block is a no-op
- [x] `UNIT-TEST-CALLDATA-POSTING-SERVICE-1-P42419.P3` — incomplete agreement publishes calldata
- [x] `UNIT-TEST-CALLDATA-POSTING-SERVICE-1-P42419.P4` — expired deadline at the mined receipt is handled before detached collection
- [x] `UNIT-TEST-CALLDATA-POSTING-SERVICE-1-P42419.P7` — the delayed tasks of blocks that became final and were pruned, also below an adopted anchor, post nothing and do not fail
- [x] `UNIT-TEST-CALLDATA-POSTING-SERVICE-1-P42419.P8` — a block made final by the next block's signatures alone posts nothing
- [x] `UNIT-TEST-CALLDATA-POSTING-SERVICE-1-P42419.P9` — an unfinalized block whose fork was left, and later deleted, posts nothing and does not fail on a missing predecessor
