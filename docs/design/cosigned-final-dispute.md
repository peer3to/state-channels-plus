# Design: Co-signed final dispute

Status: proposal, not implemented.

The change surface and the test plan are in [cosigned-final-dispute-implementation.md](cosigned-final-dispute-implementation.md). "Today" means the code as it is now, without this design.

## Overview

Today a dispute settles through a window on chain: members upload their disputes, kill invalid ones, wait for the kill period to end and reduce the rest.

With this design the members first negotiate over RPC. They exchange their dispute views, audit them, merge them and sign one view. If every required member signs the same view, one transaction finalizes the dispute at once. If any part of the negotiation fails, the on-chain dispute process of today runs unchanged.

```mermaid
sequenceDiagram
    participant A as A (starts the dispute)
    participant B
    participant C
    participant Chain
    A->>B: view + data
    A->>C: view + data
    B->>A: view + data
    C->>A: view + data
    Note over A,C: each member audits and merges the views on its own
    A->>B: merged view
    A->>C: merged view
    B->>A: signature
    C->>A: signature
    alt every required member signed the same view
        A->>Chain: one transaction, final
    else anything failed
        Note over A,Chain: today's on-chain dispute process
    end
```

The diagram shows only the messages to and from A. Every member shares its view with every other member.

The [open items](#open-items) have a proposal each and must be confirmed before implementation.

## Terms

| Term             | Meaning                                                                                                                                                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| required members | the on-chain threshold set: snapshot participants and pending joiners, without the members slashed on chain ([`_getOnChainThresholdSet`](../../contracts/V1/StateChannelDiamondProxy/StateChannelCommon.sol#L107-L116)) |
| view             | a dispute with the data needed to audit it: its auditing data and the fraud proofs for the slashes it lists                                                                                                             |
| final dispute    | a dispute that carries the signature of every required member                                                                                                                                                           |
| round            | the dispute of one fork, from the first shared view until the chain settles the fork                                                                                                                                    |
| frozen proof     | a state proof that takes no more blocks or signatures ([`isFrozen`](../../src/stateProof/ProofStore.ts#L186-L192)). See [Freeze](#freeze).                                                                              |

## What the contract does today

The contract already accepts a final dispute. The client does not collect the signatures of other members: it uploads with an empty list of extra signatures ([`sign`](../../src/disputeManager/DisputeBuilder.ts#L171-L185)).

- **What is signed.** Every signature is over the full ABI encoding of the dispute ([`_isDisputeThresholdFinal`](../../contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L228-L246), [`signDispute`](../../src/utils/SignatureUtils.ts#L101-L108)). The encoding includes `disputer`. So all members must sign the same bytes, with the same disputer.
- **Who uploads.** Only the disputer named in the dispute, and only while it can participate ([`_uploadDispute`](../../contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L56-L65)).
- **What a final upload still checks.** The inbound head must be the latest ([`RaceConditionDisputeInboundNotLatest`](../../contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L66-L73)). The timeout must pass its race checks, and every listed slash must be on chain ([`_disputeRaceConditionCheck`](../../contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L168-L226)). In an existing window, the evidence period must be open or no commitment may survive, and the disputer must not have posted before ([`ErrorDisputeAlreadyPosted`](../../contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L113-L126)). It skips only the throttle.
- **What it does.** It ends both periods and commits the dispute's own output as the result ([`_commitToDisputeReducedResult`](../../contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L136-L148)). Disputes that are already in the window no longer count. Nobody can kill a final dispute, because its kill period is over ([`applyDisputeFraudProofs`](../../contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol#L20-L26)).

So the contract does not audit a final dispute. The audit of each signer is the only protection.

## Flow

1. **Start.** A member has a reason to dispute, as today. If its own leave is the only reason, it uploads as today and the negotiation is skipped ([Leaves](#leaves)). Otherwise it shares its view with all required members before it uploads.
2. **Share.** Each member that receives a view answers with its own view.
3. **Audit and merge.** Each member audits every view it receives and merges it with its own toward the most advanced valid view.
4. **Sign.** The members converge on one merged view. Each member checks that view, freezes its own proof and signs the view.
5. **Finalize.** With all required signatures, the disputer sends the fraud proofs and the final dispute in one transaction. The proofs run first, so a member they slash is no longer a required member.
6. **Fall back.** If a view, an audit, a signature or the upload fails, or the time runs out, today's process runs unchanged.

A member continues on the new fork only after the chain accepts the outcome. Signatures alone never let a member continue.

## Audit and merge

**Every member audits on its own.** This includes every pending joiner. No member relies on another member's audit, or on an honest snapshot participant.

The audit is today's [`audit`](../../src/stateManager/dispute/DisputeValidationService.ts#L62-L83). It replays on a detached copy and does not change the member's proof or live state ([`DisputeReplay`](../../src/stateManager/dispute/DisputeReplay.ts#L40-L45)). Three things are specific to a view from a peer:

- The audit does not check listed slashes, because the upload refuses a slash that is not on chain. The member therefore checks the fraud proofs that come with the view, with a read-only call at the latest block.
- The audit compares the view only with blocks that the disputer signed ([`tryCreateDisputeNotLatestStateProof`](../../src/stateManager/dispute/DisputeLatestStateAudit.ts#L250-L273)). Each signer also checks that the view contains the latest block the signer itself signed.
- The audit throws when required local data is missing. For a peer's view this is not fatal: the member asks for the data or abstains. An exhausted chain read stays fatal.

**The merge.** The most advanced valid view wins by the ranking that reduction uses ([`_reduceLatestBlock`](../../contracts/V1/StateChannelDiamondProxy/DisputeVerificationFacet.sol#L169-L222)). The merge adds the proven slashes and the timeout of the other valid views. A dispute can hold only one leave, the disputer's own ([`_selfRemovals`](../../contracts/V1/StateChannelDiamondProxy/DisputeVerificationFacet.sol#L607-L611)). So two members that leave at the same time cannot share one final dispute, and today's process runs.

**Newer blocks.** A member can verify and replay a newer block from another member's view and use it in its own state proof while that proof is open. Replaying a view does not freeze the proof. The proof freezes as described in [Freeze](#freeze). After that no block can be added to it.

Example: Alice has block 11 and Bob has only block 10. Bob replays block 11 from Alice's view and adds it to his proof. Both now have the same latest block.

**Cache.** A member keeps the intermediate results of audits and merges. When another view or more data arrives, it reuses each result that is still valid. A result stays valid while the bytes it was made from and the chain facts it read are unchanged.

## Sharing data

A member needs the data behind a view to audit it. The signatures in the state proof show who has it:

- The signers of the first block of the state proof and of the last milestone already have the corresponding data.
- The required members that are missing from those signatures get the data over RPC. A pending joiner is the usual case.

Members share as much as is needed, up to the full auditing calldata. RPC costs no fees on chain. A member that still lacks data can ask for it.

A member that cannot complete the audit abstains. Without its signature there is no final dispute. This protects a joiner that lacks data: it keeps all protections of today's process, where in the worst case the data is posted on chain.

## Freeze

A member freezes its state proof of the fork as soon as it initiates its own dispute, submits its view to an open window or signs a dispute, also the dispute of another member. From then on it signs no more blocks on that fork and does not advance its state there. Sharing or replaying a view does not freeze the proof, because the member has not agreed to an outcome yet.

The freeze is permanent for that fork. It stays when an upload is refused, and also when the chain can no longer accept the signed dispute. The member follows the dispute process until the fork is settled. The freeze must survive a restart of the node.

This makes a signature safe. Without the freeze, the members could sign a dispute at block 10 and then sign blocks 11 to 30. An upload of the old dispute would then finalize block 10 at once, and nobody could kill it.

The last check of the view, the freeze and the signature run under the validation mutex, after the admitted block work ended. Otherwise a block that is already in work could be signed between the audit of the view and its signature. The own upload has the same barrier today ([`upload`](../../src/disputeManager/DisputeManager.ts#L593-L618)).

If the members that signed do not observe finality in time, each submits its own ordinary dispute from its frozen proof and waits for the challenge period.

## Posting window

An author can post its block on chain only until the timestamp of that block + `agreementTime` + `chainFallbackTime`. The contract calculates this limit and refuses a later post. The author chose the timestamp itself, so the limit needs neither `p2pTime` nor the previous block.

The next writer has `p2pTime` more. So the author's window never ends after the deadline of the next writer, and when that deadline has passed, a new post of the previous block can no longer move it.

Today the limit comes from the caller, and it can be later than the deadline of the next writer ([`postBlockCalldata`](../../contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol#L179-L183), [`maxTimestamp`](../../src/stateManager/chainFallback/CalldataPostingService.ts#L62-L64)).

A different block posted for the same height does not help the next writer. Only the post of the exact block in the dispute's state proof moves the deadline ([`_doesPreviousPostCount`](../../contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol#L165-L190)).

With a valid timestamp, a post in this window is always in time. The deadline check of the timeout proof and the forced timeout still stay: a writer can post a block with an invalid timestamp, or fill its slot with an unsigned block. The invalid timestamp cannot always be proven, for example when the author of the previous block posted a different block.

## Timeouts

A member signs a timeout only when it is certain that the late writer can no longer refute it. It checks this at the latest block of the chain:

- The timestamp of that block is after the writer's deadline. The deadline includes the extra time from a post of the previous block, if there is one.
- The writer has not posted its block in time.

After that the deadline is fixed ([Posting window](#posting-window)). If the member is not certain, it does not sign the timeout, and today's process runs.

A member makes the same check before it freezes for its own ordinary timeout. So it never freezes for a timeout that the writer can still refute with a post.

After the deadline the contract refuses a block of the writer with a valid timestamp. The writer can still fill its slot with another block, for example one with an invalid timestamp. The chain then refuses the ordinary timeout ([`_disputeRaceConditionCheck`](../../contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L168-L226)). The members then submit the timeout again as a forced timeout, in a revised view that all sign or in their own ordinary disputes. The writer cannot refute it with this post, because the proof accepts only a post up to the deadline ([`_validateTimeoutCalldataPostedProof`](../../contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol#L566-L640)). So a member that froze for a timeout keeps its reason, and no exception from the [freeze](#freeze) is needed.

A block of the writer that all block participants signed also refutes a timeout ([`_handleTimeoutThreshold`](../../contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol#L451-L493)). A signer that is a block participant excludes this itself: it did not sign such a block, and after the freeze it signs none. A pending joiner cannot exclude it ([open item 8](#open-items)).

## Leaves

If a leave is the only reason for the dispute, there is no negotiation and the other members do not co-sign. The leaver submits its forced exit through today's on-chain process. This path must work without the cooperation of the others.

With normal cooperation no dispute is needed: the members finalize the leaver's exit block and continue. The leaver updates the snapshot and processes its exit later.

A dispute can contain a leave and also a reason that lets the other members open a window on their own: a slash, a timeout or a forced join. Such a dispute is negotiated. If the leaver does not upload it, the other members use their own reason in today's process.

## Signing again

A member can sign a revised view later in the same round, for example with a forced timeout after the chain refused the ordinary one. Only the parameters of the dispute change. The member's state proof stays frozen. This is no offense and needs no transaction.

The chain accepts one view per member and round, and the accepted view is canonical. Today's window already enforces this per disputer ([`_hadParticipantPostedEvidence`](../../contracts/V1/StateChannelDiamondProxy/utils/DisputeUtils.sol#L161-L167)).

**Two final disputes can exist.** Example: all members sign a view with a timeout, and later a revised view with a forced timeout. The first one that the chain accepts settles the fork. The other is refused, because the window has expired and holds a surviving commitment. Every signature is an agreement to that outcome. No signed block is lost, because each view contains the latest block that each signer signed, and a signer signs no block after its first signature on a view.

A signed view does not expire. It can no longer change the current state after the chain settles the fork, and it is refused after a deposit or join moves the inbound head. An old view can still be uploaded for a fork whose window a later snapshot cleared, but its result cannot replace the newer snapshot ([`updateStateSnapshotFork`](../../contracts/V1/StateChannelDiamondProxy/StateSnapshotFacet.sol#L9-L52)).

## Races and limits

| Case                                                   | What happens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A member is offline, abstains or signs another view    | Today's process.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Timeout                                                | The late writer is a required member until it is removed. If it does not sign, today's process runs.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| A slashed member does not sign                         | Not needed. Its fraud proof runs first in the same transaction.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| The upload is refused                                  | Handled as a refused upload today ([`interpretUploadRefusal`](../../src/disputeManager/UploadRefusal.ts#L36-L141)).                                                                                                                                                                                                                                                                                                                                                                                                              |
| A slash lands between signing and upload               | If the slash names the disputer, the upload is refused and today's process runs. Otherwise the final dispute is accepted, and the slash applies on the next fork, as today ([disputes.md](../spec/specification/disputes/disputes.md#43-reduction-and-finalization)).                                                                                                                                                                                                                                                            |
| A newer snapshot lands between audit and upload        | The disputer reads the snapshot before it sends. If it is newer than the audited one, it does not send the final dispute and today's process runs. If the snapshot lands after this read, the chain still accepts the final dispute without an audit. This is harmless because of the [freeze](#freeze): a snapshot above the signed view needs the signatures of members that signed no block above it ([`_deriveMilestoneUnionParticipants`](../../contracts/V1/StateChannelDiamondProxy/StateChannelCommon.sol#L1075-L1091)). |
| The signatures are used on another deployment or chain | Possible today for every protocol signature ([`OQ-29-EFY4NF`](../spec/specification/open-questions.md#oq-29-efy4nf)).                                                                                                                                                                                                                                                                                                                                                                                                            |

## Open items

1. **A frozen member and a newer block.** A initiates its dispute at block 10 and is frozen. B has block 11. The merged view ends at block 11, which A cannot add to its own proof.
    - Proposal: A can still sign the merged view after it audits it. The signature does not change A's own proof. If the negotiation fails, A uploads its own dispute at block 10. Without this, a dispute that starts while a block is in flight always falls back.
2. **Who builds the final bytes.** Two members that merge the same views can still get different bytes, for example other signatures on the same block or other proof fields of the same timeout. The disputer is part of the bytes too.
    - Proposal: one member builds the merged view and is its disputer. It is the leaver if there is a leave, otherwise the required member with the lowest address that shared a valid view and has not posted in the window. The others audit its bytes and sign them. If it fails, today's process runs.
3. **Timers.** While the members negotiate, there is no window. A paused next writer can be timed out if the window opens after its deadline ([`RaceConditionDisputeTimeoutWindowCreatedTooEarly`](../../contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L208-L214)). In an open window, a late fallback upload misses the evidence period, which can be fatal today ([`isMissingInWindow`](../../src/disputeManager/DisputeManager.ts#L551-L577)).
    - Proposal: one limit of `agreementTime` for the whole negotiation. It ends earlier when the fallback upload would otherwise miss one of these two deadlines. Measure before the value is fixed.
4. **Messages and bounds.** Proposal: one network RPC service with three messages: a view with its data, a request for missing data, and a signature over the hash of a view. Only required members can use it. The work per sender and round is bounded, and a view that fails the audit is dropped without a penalty, because a member with old data can send it honestly.
    - Results of the audit: a fraud proof against the view itself is not kept, because the view is not on chain. A fraud proof against a block, for example two signed blocks at one height, is kept and used as today.
5. **Auditing data in the final upload.** An ordinary dispute must post its auditing data unless the chain allows the omission ([`isAuditingDataOmissionAllowed`](../../contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol#L717-L719)). The contract does not check this for a final dispute.
    - Proposal: a final dispute omits the data, because every signer completed the audit. A spectator that lacks the state aborts, as today.
6. **Timeout audit without a window.** The audit compares the timeout with the creation time of the window, and throws when there is no window ([`getDisputeWindowCreationTimestamp`](../../src/stateManager/dispute/DisputeTimeoutAudit.ts#L86-L96)).
    - Proposal: without a window, use the timestamp of the latest block. A window cannot be created earlier than that.
7. **A dispute that is already on chain.** The members can also negotiate after a window opened, if the evidence period leaves enough time.
    - Proposal: do this only for the disputes that a member would upload itself. The process on chain does not wait for the negotiation.
8. **A timeout and a pending joiner.** The block participants can hide a block of the writer that they all signed. The joiner's signature is not needed on that block, so the joiner cannot know about it. If the joiner then sends its own ordinary dispute with the timeout, they can kill it and the joiner is slashed.
    - Proposal: the joiner can sign the final dispute, because nobody can kill that. In its own ordinary dispute it uses its pending join as the reason and does not name the timeout.

## Spec references

| Subject               | Requirement                                                                                                                                                                |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Final dispute         | [`REQ-FIN-7-RTZWQZ`](../spec/specification/protocol-model/finality.md#req-fin-7-rtzwqz), [`REQ-DIS-4-6J6YYG`](../spec/specification/disputes/disputes.md#req-dis-4-6j6yyg) |
| Upload                | [`REQ-DIS-2-PKVZ7E`](../spec/specification/disputes/disputes.md#req-dis-2-pkvz7e)                                                                                          |
| Audit                 | [`REQ-DISPUTE-PIPE-5-RZZB48`](../spec/specification/disputes/dispute-processing.md#req-dispute-pipe-5-rzzb48)                                                              |
| Freeze and signatures | [`REQ-DISPUTE-PIPE-8-BVR8XV`](../spec/specification/disputes/dispute-processing.md#req-dispute-pipe-8-bvr8xv)                                                              |
| Chain reads           | [`REQ-CHAINOBS-8-RD871G`](../spec/specification/runtime/chain-observation.md#req-chainobs-8-rd871g)                                                                        |
| Trust model           | [`REQ-TRUST-3-3YWEZR`](../spec/specification/security/trust-model.md#req-trust-3-3ywezr)                                                                                   |
