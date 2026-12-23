# ProofBuilder.ts

> **Source:** [src/stateProof/ProofBuilder.ts](../../../../../../src/stateProof/ProofBuilder.ts)

## Requirements

- [`REQ-SP-5-MTE4RV` (The last block of the last milestone commits the latest claimed state)](../../../../specification/disputes/state-proofs.md#req-sp-5-mte4rv)
- [`REQ-SP-8-FBJVPV` (Each peer maintains one minimal proof per fork while the fork progresses)](../../../../specification/disputes/state-proofs.md#req-sp-8-fbjvpv)
- [`REQ-SP-12-ZS12X3` (A valid new signature of a required signer merges into its retained block, also…)](../../../../specification/disputes/state-proofs.md#req-sp-12-zs12x3)
- [`REQ-SP-13-HDX4ZE` (A milestone holds at most 32 blocks, its first block included)](../../../../specification/disputes/state-proofs.md#req-sp-13-hdx4ze)

## UNIT-TEST-PROOF-BUILDER-1-SMADYB

Scopes, trimmed signatures and encoded size

- Setup: Build the proof of one held fork in the tip, final and dispute scopes, with different tails and with redundant signatures
- Oracle: The tip scope ends at the tip with every tail signature; the final scope ends at the final point; a trimmed run carries only the signatures its required signers need, and none for a signer that authors a block of the run; the measured bytes are those of the whole encoded proof

- [x] `UNIT-TEST-PROOF-BUILDER-1-SMADYB.P1` — with the same final point, a longer or larger tail measures more bytes, and the tail block count follows the tail
- [x] `UNIT-TEST-PROOF-BUILDER-1-SMADYB.P2` — with no milestone above the start the tip proof is the start's block alone, there is no final proof, and a snapshot that is not a genesis has no genesis proof
- [ ] `UNIT-TEST-PROOF-BUILDER-1-SMADYB.P3` — the dispute scope leaves out redundant signatures and the stored blocks keep them
- [ ] `UNIT-TEST-PROOF-BUILDER-1-SMADYB.P4` — a required signer that authors a block of the run has no confirmation signature in a trimmed run
