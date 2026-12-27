# Co-signed final dispute: implementation plan

Status: proposal, not implemented.

This is the change surface and the test plan for [the design](cosigned-final-dispute.md). "Item N" is an [open item](cosigned-final-dispute.md#open-items) of the design. Text marked with an item depends on its decision.

## What exists already

- The contract finalizes a dispute that every required member signed ([`_isDisputeThresholdFinal`](../../contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L228-L246)).
- The contract accepts one dispute per disputer and window ([`_hadParticipantPostedEvidence`](../../contracts/V1/StateChannelDiamondProxy/utils/DisputeUtils.sol#L161-L167)).
- The client adopts a final dispute without an audit ([`prepareFinalDisputeGenesis`](../../src/eventHandlers/EventHandler.ts#L791-L862)).
- The audit replays on a detached copy ([`DisputeReplay`](../../src/stateManager/dispute/DisputeReplay.ts#L40-L45)).
- Building a dispute and signing it are separate steps ([`constructDispute`](../../src/disputeManager/DisputeBuilder.ts#L161-L168), [`sign`](../../src/disputeManager/DisputeBuilder.ts#L171-L185)).
- Fraud proofs and the upload go in one transaction, proofs first ([`send`](../../src/disputeManager/DisputeBundleSender.ts#L139-L177)).

## Change surface

**Contracts.** One change, the [posting window](cosigned-final-dispute.md#posting-window): [`postBlockCalldata`](../../contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol#L179-L212) calculates the limit from the timestamp of the block and refuses a later post. An overflow of the sum counts as no limit, as in [`_getTimeoutDeadline`](../../contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol#L146-L163). The `maxTimestamp` argument is removed, so the contracts and the client must be released together. This also changes the declaration in [`StateChannelManagerInterface`](../../contracts/V1/StateChannelManagerInterface.sol#L20), the generated bindings, the selector and every direct caller in the harness and the tests.

**Off-chain**

- **New service** in `src/rpc/network/services/disputeAgreement/` (`DisputeAgreementService`, `DisputeAgreementRpcMethods`), registered next to [`isForkDisputedService`](../../src/rpc/network/MainRpcService.ts#L57). It owns the messages (item 4), the views and signatures of the round, the cache and the timer (item 3). Messages go only to required members.
- **[DisputeManager.ts](../../src/disputeManager/DisputeManager.ts#L176-L208):** negotiate before the upload, unless the own leave is the only reason. With all signatures, send the final dispute. Otherwise continue with today's upload ([`submit`](../../src/disputeManager/DisputeManager.ts#L677-L752)).
- **[DisputeBuilder.ts](../../src/disputeManager/DisputeBuilder.ts#L487-L608):** build a merged view (item 2) from audited views with the same code that builds the member's own dispute ([`build`](../../src/disputeManager/DisputeBuilder.ts#L487-L608)). Put the collected signatures into the confirmation.
- **[DisputeValidationService.ts](../../src/stateManager/dispute/DisputeValidationService.ts#L62-L83):** audit a view that is not on chain. Missing local data makes the member abstain. The cache keeps the verdict and the replayed state.
- **[DisputeTimeoutAudit.ts](../../src/stateManager/dispute/DisputeTimeoutAudit.ts#L86-L96):** audit a timeout when no window exists (item 6).
- **State proof:** a newer block from an audited view enters the member's open proof through the normal block pipeline. A frozen proof stays unchanged.
- **Freeze:** a signature on a view freezes the member's own proof. The freeze needs its own state. Today one marker means both "frozen" and "own dispute accepted" ([`hasAcceptedDispute`](../../src/disputeManager/DisputeManager.ts#L225-L229)), so a co-signature that sets it would stop the member's own fallback upload. Block production and block signatures read the freeze ([`isForkFrozen`](../../src/stateManager/block/BlockProductionService.ts#L183-L191), [`isHeldWhileFrozen`](../../src/stateManager/ingest/BlockQueueManager.ts#L508-L522)). The last check, the freeze and the signature run behind the same mutex barrier as the own upload ([`upload`](../../src/disputeManager/DisputeManager.ts#L593-L618)). A refused upload and an attempt without a reason release the marker today ([`releaseMarker`](../../src/disputeManager/DisputeManager.ts#L788-L795)). With this design both keep the freeze.
- **Timeouts:** before a member signs a timeout, it checks both conditions of [Timeouts](cosigned-final-dispute.md#timeouts) at the latest block. It makes the same check before it freezes for its own timeout. When the chain refuses the signed timeout because the writer posted, a frozen member builds the forced timeout. Today the refused timeout is dropped and the block pipeline judges the post first ([`onPostedCommitment`](../../src/stateManager/chainFallback/ParticipantTimeoutService.ts#L336-L404)).
- **[CalldataPostingService.ts](../../src/stateManager/chainFallback/CalldataPostingService.ts#L37-L120):** remove the calculation of `maxTimestamp` and the lookup of the previous block for it. A refused late post is only logged, as today.
- **Persistence:** the freeze must survive a restart, so it is stored before the signature is sent.
- **`LoggerUtils`:** metadata for views and signatures.

**Spec.** Follow [docs/spec/AGENTS.md](../spec/AGENTS.md).

| Document                                                                                                                                                                                                                                                                                                                                                               | Change                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| [dispute-processing.md, Stage 3](../spec/specification/disputes/dispute-processing.md#stage-3--chain-intake-auditor-role)                                                                                                                                                                                                                                              | Views also arrive over peer communication. Add the negotiation before the submission.                                            |
| [`REQ-DISPUTE-PIPE-5-RZZB48`](../spec/specification/disputes/dispute-processing.md#req-dispute-pipe-5-rzzb48)                                                                                                                                                                                                                                                          | Audit of a view that is not on chain. A member without the data abstains.                                                        |
| [`REQ-DISPUTE-PIPE-8-BVR8XV`](../spec/specification/disputes/dispute-processing.md#req-dispute-pipe-8-bvr8xv)                                                                                                                                                                                                                                                          | A signature on a view also freezes the proof, and a refused upload keeps the freeze.                                             |
| [`REQ-DISPUTE-PIPE-11-HRGJ43`](../spec/specification/disputes/dispute-processing.md#req-dispute-pipe-11-hrgj43), [`REQ-DISPUTE-PIPE-12-F85KF2`](../spec/specification/disputes/dispute-processing.md#req-dispute-pipe-12-f85kf2)                                                                                                                                       | A member that signed a timeout after it was certain forces it when the writer posts late.                                        |
| [`REQ-BLOCK-PIPE-15-KAKJ4K`](../spec/specification/block-progression/block-processing.md#req-block-pipe-15-kakj4k), [time.md](../spec/specification/protocol-model/time.md), [finality.md](../spec/specification/protocol-model/finality.md), [lifecycle.md](../spec/specification/settlement/lifecycle.md), [disputes.md](../spec/specification/disputes/disputes.md) | The posting window. A block with a valid timestamp can no longer be posted late. The deadline check and the forced timeout stay. |
| [disputes.md, Future Work](../spec/specification/disputes/disputes.md#future-work)                                                                                                                                                                                                                                                                                     | "Fast-path finalization with threshold evidence" becomes requirements.                                                           |

## Test plan

Each case is a static `it` or a forge test. IDs are created with the spec tooling.

**Forge**

1. A dispute with all required signatures finalizes, without a window and in a window with other disputes.
2. With one signature missing it is an ordinary dispute.
3. Two final disputes of one fork: the first is accepted, the second is refused.
4. A fraud proof and a final dispute without the slashed member's signature finalize in one transaction.
5. A moved inbound head, a refused timeout and a listed slash that is not on chain each refuse a final dispute.
6. A post in the last second of the window is accepted, and one second later it is refused, for block one and for a later block.
7. A timeout uploaded after the deadline of the writer: the exact previous block can no longer be posted. A different block posted for the previous height does not refute the timeout.

**Unit** (harness, no mocks, `test/AGENTS.md`)

- _Audit of a view:_ valid, invalid, with a bad fraud proof, with a timeout and no window, with missing data. None of them changes the member's proof or live state.
- _Merge:_ the most advanced view wins, slashes are combined, two leaves give no final dispute.
- _Newer block:_ an open proof takes a replayed block from another view. A frozen proof does not. Replaying a view does not freeze the proof.
- _Cache:_ a second view reuses valid results. A changed chain fact makes a result invalid.
- _Data:_ members missing from the signatures of the first block or the last milestone get the data. A member that cannot audit abstains.
- _Signing:_ a member can sign a second, different view in the round. It does not sign a view that lacks a block it signed. After a signature its proof is frozen and it signs no block, also after a restart and after a refused upload. A block that is in work during the last check of the view is either in the signed view or not signed.
- _Timeout:_ a member does not sign before the deadline, or after a post in time. A post of the previous block in its window moves the deadline, a post of a different block does not. After a late post it builds a forced timeout. A pending joiner's own ordinary dispute does not name the timeout (item 8). An own ordinary timeout freezes only after the same check.
- _Service:_ a sender that is not a required member is ignored, and the work per sender is bounded (item 4).

**E2E**

1. A leave as the only reason starts no negotiation and settles through today's process without the other members.
2. A double-signer is slashed in the transaction of the final dispute.
3. Two members hold different latest blocks: they converge on the newer one and finalize.
4. A pending joiner gets the data over RPC, audits it and signs.
5. A pending joiner that cannot audit abstains: today's process runs and protects it.
6. A member goes silent during the negotiation: today's process gives the same outcome as without negotiation.
7. A timeout of an offline writer falls back, and the paused next writer is not timed out (item 3).
8. A leaver collects all signatures on a view that also has a slash, and does not upload it: the other members settle the fork with their own disputes, with a compatible outcome.
9. After all members signed the timeout, the late writer fills its slot with a block that has a later, invalid timestamp: the members submit the timeout by force, the fork settles, and no signer is slashed.
10. A snapshot lands between audit and upload: the fork settles.
11. The late writer posts a block with a valid timestamp after its deadline: the contract refuses the post, and the ordinary timeout succeeds.

The existing late-post tests post a valid block after the deadline and expect success (`stageLatePostDuringTimeoutUploads`). They change to the two cases 9 and 11.
