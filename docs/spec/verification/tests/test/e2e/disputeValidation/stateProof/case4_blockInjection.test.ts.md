# case4_blockInjection.test.ts

Test file: [test/e2e/disputeValidation/stateProof/case4_blockInjection.test.ts](../../../../../../../../test/e2e/disputeValidation/stateProof/case4_blockInjection.test.ts)

## Overview

The suite exercises `REQ-FP-7-4DD0D7` end to end. It checks the header binding between a dispute and each block in its state proof. `stubConstructDispute` rewrites peer 3's dispute: the header `channelId` or `forkId` of one block is random. On a block after the protected start the honest peers kill the dispute with `DisputeStateProofHeaderMismatch`; on the protected first block of the last milestone the kill uses `DisputeInvalidStateProof`. Two cases rewrite the dispute input and the whole proof to one nonexistent fork: the dispute commits, no kill fires in the observation window, and every honest peer stays on its fork. Two skipped declarations point to `uploadRevert/channelId.test.ts` and `disputeInputFields/forkId.test.ts`.

## Tests

- `stateProof.milestones[0].blockConfirmations[-1].header.channelId = random → DisputeStateProofHeaderMismatch`: none
- `stateProof.milestones[0].blockConfirmations[-1].header.forkId = random → DisputeStateProofHeaderMismatch`: none
- `stateProof.milestones[0].blockConfirmations[1].header.forkId = random (block one) → DisputeStateProofHeaderMismatch`: none
- `stateProof.milestones[-1].blockConfirmations[-1].header.channelId = random (protected first block) → DisputeInvalidStateProof`: none
- `stateProof.milestones[-1].blockConfirmations[-1].header.forkId = random (protected first block) → DisputeInvalidStateProof`: none
- `dispute.input.channelId = random → upload fails → ErrorCantParticipateInDispute`: none
- `dispute.input.forkId = random (stateProof still on real fork) → junk fork ignored`: none
- `genesis block-0 milestone: uniform junk forkId → committed, no kill, honest peers stay on current fork`: none
- `milestones: uniform junk forkId → committed, no kill, honest peers stay on current fork`: none
