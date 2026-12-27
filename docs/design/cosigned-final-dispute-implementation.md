# Co-signed final dispute: implementation plan

Status: proposal, not implemented. The design has no open questions.

This is the change surface and the test plan for [the design](cosigned-final-dispute.md).

## What exists already

- The contract finalizes a dispute that every required member signed ([`_isDisputeThresholdFinal`](../../contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L228-L246)).
- The contract accepts one dispute per disputer and window ([`_hadParticipantPostedEvidence`](../../contracts/V1/StateChannelDiamondProxy/utils/DisputeUtils.sol#L161-L167)).
- The client adopts a final dispute without an audit ([`prepareFinalDisputeGenesis`](../../src/eventHandlers/EventHandler.ts#L791-L862)).
- The audit replays on a detached copy ([`DisputeReplay`](../../src/stateManager/dispute/DisputeReplay.ts#L40-L45)).
- Building a dispute and signing it are separate steps ([`constructDispute`](../../src/disputeManager/DisputeBuilder.ts#L161-L168), [`sign`](../../src/disputeManager/DisputeBuilder.ts#L171-L185)).
- Fraud proofs and the upload go in one transaction, proofs first ([`send`](../../src/disputeManager/DisputeBundleSender.ts#L139-L177)).
- Timers run through [`TimeoutManager`](../../src/utils/TimeoutManager.ts), and the writer's deadline comes from [`timeoutWaitTime`](../../src/types/time.ts#L19-L30).

## Change surface

**Contracts.** Three changes.

- The [posting window](cosigned-final-dispute.md#posting-window): [`postBlockCalldata`](../../contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol#L179-L212) calculates the limit from the timestamp of the block and refuses a later post. An overflow of the sum counts as no limit, as in [`_getTimeoutDeadline`](../../contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol#L146-L163). The `maxTimestamp` argument is removed, so the contracts and the client must be released together. This also changes the declaration in [`StateChannelManagerInterface`](../../contracts/V1/StateChannelManagerInterface.sol#L20), the generated bindings, the selector and every direct caller in the harness and the tests.
- The [upload of a final dispute](cosigned-final-dispute.md#upload), about four lines in [`_uploadDispute`](../../contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L56-L126): compute `isThresholdFinal` before the sender check, accept the sender when `isThresholdFinal || msg.sender == disputer`, and run the already-posted check only when the upload is not final. The participation check stays for every sender.
- The [list of leaves](cosigned-final-dispute.md#leaves): `bool selfRemoval` becomes `address[] selfRemovals` in [`DisputeTypes.sol`](../../contracts/V1/types/DisputeTypes.sol#L56). Inside the existing `if (!isThresholdFinal)` branch of `_uploadDispute`, an ordinary upload is refused unless the list is empty or holds only the disputer. The output uses the list directly and the helper [`_selfRemovals`](../../contracts/V1/StateChannelDiamondProxy/DisputeVerificationFacet.sol#L607-L611) is deleted; `reduce` adds the disputer when the list is not empty. [`_hasDisputeReason`](../../contracts/V1/StateChannelDiamondProxy/utils/DisputeUtils.sol#L172-L180) tests the list length. The SDK readers change with it: [`DisputeBuilder`](../../src/disputeManager/DisputeBuilder.ts#L359) (three places), the ABI string in [`disputes.ts`](../../src/types/disputes.ts#L43), one log line in [`LoggerUtils`](../../src/utils/LoggerUtils.ts#L923) and the tests that build a dispute.

**Off-chain**

- **New service** in `src/rpc/network/services/disputeAgreement/` (`DisputeAgreementService`, `DisputeAgreementRpcMethods`), registered next to [`isForkDisputedService`](../../src/rpc/network/MainRpcService.ts#L57). It owns the three [messages](cosigned-final-dispute.md#sharing-data), the views and signatures of the round, the cache and the `agreementTime` limit. Messages go only to required members, and a message from any other sender is ignored. The work per sender and round is bounded. A view that fails the audit is dropped without a penalty.
- **[DisputeManager.ts](../../src/disputeManager/DisputeManager.ts#L176-L208):** negotiate before the upload. A member whose only reason is its own leave uploads first and negotiates in the window this opens. A member signs a merged view only if it holds a reason of its own in it or the fork has a window. In an open window, upload at once and negotiate alongside. With all signatures, the disputer named in the final dispute sends it at once, and any other member sends it only if no final `DisputeCommitted` for the fork is on chain two blocks after it got the full set. Otherwise continue with today's upload ([`submit`](../../src/disputeManager/DisputeManager.ts#L677-L752)).
- **[DisputeBuilder.ts](../../src/disputeManager/DisputeBuilder.ts#L487-L608):** build the merged view with the [merge rule](cosigned-final-dispute.md#audit-and-merge) from audited views, with the same code that builds the member's own dispute ([`build`](../../src/disputeManager/DisputeBuilder.ts#L487-L608)): copy the base view's bytes, add the sorted union of slashes and the sorted union of leaves without the slashed members, keep a timeout only at base tip + 1, set the base view's author as disputer and leave out the auditing data. Put the collected signatures into the confirmation.
- **[DisputeValidationService.ts](../../src/stateManager/dispute/DisputeValidationService.ts#L62-L83):** audit a view that is not on chain. Missing local data makes the member abstain. The cache keeps the verdict and the replayed state.
- **[DisputeTimeoutAudit.ts](../../src/stateManager/dispute/DisputeTimeoutAudit.ts#L86-L96):** when no window exists, check the timeout's `minTimeStamp` against the timestamp of the latest block instead of throwing.
- **State proof:** a newer block from an audited view enters the member's open proof through the normal block pipeline. A frozen proof stays unchanged, and a frozen member can still sign an audited view that ends above its frozen tip.
- **Freeze:** a signature on a view freezes the member's own proof. The freeze needs its own state. Today one marker means both "frozen" and "own dispute accepted" ([`hasAcceptedDispute`](../../src/disputeManager/DisputeManager.ts#L225-L229)), so a co-signature that sets it would stop the member's own fallback upload. Block production and block signatures read the freeze ([`isForkFrozen`](../../src/stateManager/block/BlockProductionService.ts#L183-L191), [`isHeldWhileFrozen`](../../src/stateManager/ingest/BlockQueueManager.ts#L508-L522)). The last check, the freeze and the signature run behind the same mutex barrier as the own upload ([`upload`](../../src/disputeManager/DisputeManager.ts#L593-L618)). A refused upload and an attempt without a reason release the marker today ([`releaseMarker`](../../src/disputeManager/DisputeManager.ts#L788-L795)). With this design both keep the freeze. The stored state holds the signed outcome next to the freeze marker; both are written before the signature is sent, and a view with another outcome is refused.
- **Paused writer:** a helper next to [`timeoutWaitTime`](../../src/types/time.ts#L19-L30) gives the chain point. On a freeze, and on a signature on a view with a higher tip, a member that is the next writer at that tip and holds no block at the next height schedules one task through `TimeoutManager` at the later of now and the chain point. The task reads the window creation time, as [`doesWindowPredateTimeout`](../../src/stateManager/chainFallback/ParticipantTimeoutService.ts#L546-L561) does, and the settlement state. If both are empty it sends the final dispute when it holds every signature, otherwise it calls the own upload ([`dispute`](../../src/disputeManager/DisputeManager.ts#L176-L208)). After a restart the task is computed again from the frozen proof.
- **[ParticipantTimeoutService.ts](../../src/stateManager/chainFallback/ParticipantTimeoutService.ts#L81-L302):** `tryTimeoutParticipant` returns on a frozen fork, except for the forced form of a timeout the member already committed to. Before a member signs a timeout, it checks both conditions of [Timeouts](cosigned-final-dispute.md#timeouts) at the latest block. It makes the same check before it freezes for its own timeout. When the chain refuses the signed timeout because the writer posted, a frozen member builds the forced timeout. Today the refused timeout is dropped and the block pipeline judges the post first ([`onPostedCommitment`](../../src/stateManager/chainFallback/ParticipantTimeoutService.ts#L336-L404)).
- **Pending joiner:** its own ordinary dispute names its pending join as the reason and never a timeout.
- **[UploadRefusal.ts](../../src/disputeManager/UploadRefusal.ts#L127-L130):** once the member has seen the final dispute on chain, any refusal of its own copy means the fork is settled, not a missed deadline or a fatal error.
- **[CalldataPostingService.ts](../../src/stateManager/chainFallback/CalldataPostingService.ts#L37-L120):** remove the calculation of `maxTimestamp` and the lookup of the previous block for it. A refused late post is only logged, as today.
- **Persistence:** the freeze must survive a restart, so it is stored before the signature is sent.
- **`LoggerUtils`:** metadata for views and signatures.

**Spec.** Follow [docs/spec/AGENTS.md](../spec/AGENTS.md).

| Document                                                                                                                                                                                                                                                                                                                                                               | Change                                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| [dispute-processing.md, Stage 3](../spec/specification/disputes/dispute-processing.md#stage-3--chain-intake-auditor-role)                                                                                                                                                                                                                                              | Views also arrive over peer communication. Add the negotiation before the submission, and alongside it in an open window.             |
| [`REQ-DIS-2-PKVZ7E`](../spec/specification/disputes/disputes.md#req-dis-2-pkvz7e)                                                                                                                                                                                                                                                                                      | Any member that can participate may upload a final dispute, also after its own upload in the window. A final omits its auditing data. |
| [`REQ-DISPUTE-PIPE-5-RZZB48`](../spec/specification/disputes/dispute-processing.md#req-dispute-pipe-5-rzzb48)                                                                                                                                                                                                                                                          | Audit of a view that is not on chain, and of a timeout without a window. A member without the data abstains.                          |
| [`REQ-DISPUTE-PIPE-8-BVR8XV`](../spec/specification/disputes/dispute-processing.md#req-dispute-pipe-8-bvr8xv)                                                                                                                                                                                                                                                          | A signature on a view also freezes the proof, and a refused upload keeps the freeze. A frozen next writer uploads at its chain point. |
| [`REQ-DISPUTE-PIPE-11-HRGJ43`](../spec/specification/disputes/dispute-processing.md#req-dispute-pipe-11-hrgj43), [`REQ-DISPUTE-PIPE-12-F85KF2`](../spec/specification/disputes/dispute-processing.md#req-dispute-pipe-12-f85kf2)                                                                                                                                       | A member that signed a timeout after it was certain forces it when the writer posts late. A frozen member starts no new timeout.      |
| [`REQ-BLOCK-PIPE-15-KAKJ4K`](../spec/specification/block-progression/block-processing.md#req-block-pipe-15-kakj4k), [time.md](../spec/specification/protocol-model/time.md), [finality.md](../spec/specification/protocol-model/finality.md), [lifecycle.md](../spec/specification/settlement/lifecycle.md), [disputes.md](../spec/specification/disputes/disputes.md) | The posting window. A block with a valid timestamp can no longer be posted late. The deadline check and the forced timeout stay.      |
| [disputes.md](../spec/specification/disputes/disputes.md), [data-types.md](../spec/specification/protocol-model/data-types.md), [lifecycle.md](../spec/specification/settlement/lifecycle.md) (`REQ-LIF-10`), [progress-markers.md](../spec/specification/storage/progress-markers.md)                                                                                 | `selfRemoval` becomes the list `selfRemovals`. A final dispute lists every leaver; an ordinary dispute only its disputer.             |
| [disputes.md, Future Work](../spec/specification/disputes/disputes.md#future-work)                                                                                                                                                                                                                                                                                     | "Fast-path finalization with threshold evidence" becomes requirements.                                                                |

## Test plan

Each case is a forge test or a direct `it("literal name", ...)` with a static name, as `test/AGENTS.md` requires. IDs are created with the spec tooling.

**Forge**

1. A dispute with all required signatures finalizes, without a window and in a window with other disputes.
2. With one signature missing it is an ordinary dispute.
3. Two final disputes of one fork with the same output: the first is accepted, the second is refused.
4. A fraud proof and a final dispute without the slashed member's signature finalize in one transaction.
5. A moved inbound head, a refused timeout and a listed slash that is not on chain each refuse a final dispute.
6. A post in the last second of the window is accepted, and one second later it is refused, for block one and for a later block.
7. A timeout uploaded after the deadline of the writer: the exact previous block can no longer be posted. A different block posted for the previous height does not refute the timeout.
8. A member other than the disputer uploads a final dispute and it finalizes. A sender that cannot participate is refused. A member other than the disputer that uploads an ordinary dispute is refused.
9. A final dispute from a member that already posted an ordinary dispute in the window is accepted. A second ordinary dispute of that member is still refused.
10. A second copy of a final dispute is refused with `RaceConditionDisputeEvidencePeriodExpired`.
11. A final dispute without auditing data finalizes.
12. An ordinary dispute that lists a leave other than its disputer is refused. A final dispute with two leaves removes and pays both.
13. A final dispute uploaded into a window with a conflicting ordinary dispute overrides it.
14. A window created at the writer's chain point: a later timeout with an honest `minTimeStamp` is refused, and one with a false `minTimeStamp` is killed by `TimeoutTooEarly`.

**Unit** (harness, no mocks, `test/AGENTS.md`)

- _Audit of a view:_ valid, invalid, with a bad fraud proof, with missing data. A timeout without a window passes when `minTimeStamp` is at or before the latest block and fails when it is after. None of them changes the member's proof or live state.
- _Merge rule:_ two members that hold the same views in a different order build identical bytes. The base is the view of the lowest address at the winning block, copied unchanged, and its author is the disputer. Slashes are the sorted union. A timeout at base tip + 1 is kept, any other is dropped. Leaves are the sorted union without slashed members, and two leaves give one final dispute. A view that lists a leave other than its author is dropped. The merged view has no auditing data.
- _Newer block:_ an open proof takes a replayed block from another view. A frozen proof does not. Replaying a view does not freeze the proof. A frozen member signs an audited view above its frozen tip and its proof stays at the frozen tip.
- _Cache:_ a second view reuses valid results. A changed chain fact makes a result invalid.
- _Data:_ members missing from the signatures of the first block or the last milestone get the data. A member that cannot audit abstains.
- _Signing:_ a member signs a second view with the same outcome (forced timeout, other base author). It refuses a view with another outcome, also after a restart and after a refused upload. It signs a merged view only if it holds a reason of its own in it or the fork has a window. It does not sign a view that lacks a block it signed. After a signature its proof is frozen and it signs no block, also after a restart and after a refused upload. A block that is in work during the last check of the view is either in the signed view or not signed.
- _Upload:_ the disputer sends the final dispute at once. Another holder sends it after two blocks without a final `DisputeCommitted`, and does not send it when that event arrives first. An ordinary `DisputeCommitted` does not stop it. Any refusal of a copy after a seen final dispute settles the fork and is not fatal.
- _Paused writer:_ the task fires at the chain point, and at once when the member freezes after it. It does nothing when the fork has a window, is settled, or the member holds its block. With every signature it sends the final dispute, otherwise its own ordinary dispute. After a restart the task is scheduled again.
- _Timeout:_ a member does not sign before the deadline, or after a post in time. A post of the previous block in its window moves the deadline, a post of a different block does not. After a late post it builds a forced timeout. A frozen member starts no new timeout, and still rebuilds a timeout it committed to as a forced timeout. A pending joiner's own ordinary dispute names its pending join and not the timeout. An own ordinary timeout freezes only after the same check.
- _Service:_ a sender that is not a required member is ignored, and the work per sender is bounded. A view that fails the audit is dropped without a penalty. A fraud proof against a block found in the audit is kept.

**E2E**

1. A leave as the only reason is uploaded first, and the members then sign a final dispute that ends the window early.
2. A double-signer is slashed in the transaction of the final dispute.
3. One member is frozen at block 10 and another holds block 11: all sign the merged view at 11 and finalize.
4. A pending joiner gets the data over RPC, audits it and signs.
5. A pending joiner that cannot audit abstains: today's process runs and protects it.
6. A member goes silent during the negotiation: today's process gives the same outcome as without negotiation.
7. A member with a forced-inbound reason never signs, and the frozen next writer uploads at its chain point: a timeout of that writer after its deadline is refused, and the fork settles.
8. A leaver collects all signatures on a view that also has a slash, and does not upload it: another member uploads the final dispute two blocks later, and the fork settles.
9. After all members signed the timeout, the late writer fills its slot with a block that has a later, invalid timestamp: the members submit the timeout by force, the fork settles, and no signer is slashed.
10. A snapshot reaches the chain between audit and upload: the fork settles.
11. The late writer posts a block with a valid timestamp after its deadline: the contract refuses the post, and the ordinary timeout succeeds.
12. A window is already open: each member uploads its own view, the members sign the merged view, and the final dispute ends the window early.
13. The block participants hide from a pending joiner a block of the writer that they all signed: the joiner's own dispute names its pending join, and the joiner is not slashed.
14. One member breaks the merge rule: no final dispute, and today's process settles the fork with the same outcome.
15. Two members leave at once: one final dispute removes and pays both.
16. A member signs the final dispute and then uploads a contradicting ordinary dispute: a holder uploads the final dispute into the window, and it settles the fork.

The existing late-post tests post a valid block after the deadline and expect success (`stageLatePostDuringTimeoutUploads`). They change to the two cases 9 and 11.
