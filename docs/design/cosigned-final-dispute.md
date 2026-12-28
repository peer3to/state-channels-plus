# Design: Co-signed final dispute

Status: implemented.

The change surface and the test plan are in [cosigned-final-dispute-implementation.md](cosigned-final-dispute-implementation.md). "Today" means the code before this design, and the code links with line numbers point to that version.

## Overview

Today a dispute settles through a window on chain: members upload their disputes, kill invalid ones, wait for the kill period to end and reduce the rest.

With this design the members first negotiate over RPC. They exchange their dispute views and audit them. Each member builds the same merged view with a fixed rule, signs it and sends its signature to the others. If every required member signs, one transaction finalizes the dispute at once. If any part of the negotiation fails, the on-chain dispute process of today runs unchanged.

```mermaid
sequenceDiagram
    participant A as A (disputer of the merged view)
    participant B
    participant C
    participant Chain
    A->>B: view + data
    A->>C: view + data
    B->>A: view + data
    C->>A: view + data
    Note over A,C: each member audits the views and builds the merged view on its own
    A->>B: signature
    A->>C: signature
    B->>A: signature
    C->>A: signature
    alt every required member signed
        A->>Chain: one transaction, final
    else anything failed
        Note over A,Chain: today's on-chain dispute process
    end
```

The diagram shows only the messages to and from A. Every member sends its view and its signature to every other member.

## Terms

| Term             | Meaning                                                                                                                                                                                                                                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| required members | the on-chain threshold set: snapshot participants and pending joiners, without the members slashed on chain ([`_getOnChainThresholdSet`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/StateChannelCommon.sol#L107-L116)) |
| view             | a dispute with the data needed to audit it: its auditing data and the fraud proofs for the slashes it lists                                                                                                                                                                                                    |
| final dispute    | a dispute that carries the signature of every required member                                                                                                                                                                                                                                                  |
| outcome          | the dispute's `outputSnapshotDataHash`, the id of the fork that follows                                                                                                                                                                                                                                        |
| commitment       | a member's signature on a merged view. A member commits to one outcome per fork.                                                                                                                                                                                                                               |
| leave            | a self-removal: the dispute removes the member from the state and pays it out                                                                                                                                                                                                                                  |
| round            | the dispute of one fork, from the first shared view until the chain settles the fork                                                                                                                                                                                                                           |
| frozen proof     | a state proof that takes no more blocks or signatures ([`isFrozen`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/src/stateProof/ProofStore.ts#L186-L192)). See [Freeze](#freeze).                                                                              |
| tip              | the latest block of a view or of a state proof                                                                                                                                                                                                                                                                 |
| next writer      | the member that must produce the block after a tip                                                                                                                                                                                                                                                             |
| deadline         | the last second in which the next writer can still refute a timeout ([`_getTimeoutDeadline`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol#L146-L163))                                         |
| chain point      | the deadline minus `chainFallbackTime`. It is the moment an in-time writer sends its block to the chain today.                                                                                                                                                                                                 |

## What the contract does today

The contract already accepts a final dispute. The client does not collect the signatures of other members: it uploads with an empty list of extra signatures ([`sign`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/src/disputeManager/DisputeBuilder.ts#L171-L185)).

- **What is signed.** Every signature is over the full ABI encoding of the dispute ([`_isDisputeThresholdFinal`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L228-L246), [`signDispute`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/src/utils/SignatureUtils.ts#L101-L108)). The encoding includes `disputer`. So all members must sign the same bytes, with the same disputer.
- **Who uploads.** Only the disputer named in the dispute, and only while it can participate ([`_uploadDispute`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L56-L65)).
- **What a final upload still checks.** The inbound head must be the latest ([`RaceConditionDisputeInboundNotLatest`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L66-L73)). The timeout must pass its race checks, and every listed slash must be on chain ([`_disputeRaceConditionCheck`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L168-L226)). In an existing window, the evidence period must be open or no commitment may survive, and the disputer must not have posted before ([`ErrorDisputeAlreadyPosted`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L113-L126)). It skips only the throttle.
- **What it does.** It ends both periods and commits the dispute's own output as the result ([`_commitToDisputeReducedResult`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L136-L148)). Disputes that are already in the window no longer count. Nobody can kill a final dispute, because its kill period is over ([`applyDisputeFraudProofs`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol#L20-L26)).

So the contract does not audit a final dispute. The audit of each signer is the only protection.

## Flow

1. **Start.** A member has a reason to dispute, as today. If its own leave is the only reason, it uploads first, as today, and negotiates in the window that this opens ([Leaves](#leaves)). If the fork already has a window, it uploads its own view at once and negotiates alongside ([Timers](#timers)). Otherwise it shares its view with all required members before it uploads.
2. **Share.** Each member that receives a view answers with its own view.
3. **Audit and merge.** Each member audits every view it receives and builds the merged view from the valid views with the [merge rule](#audit-and-merge).
4. **Sign.** Each member checks the merged view, freezes its own proof, stores the view's outcome, signs the merged view and sends its signature to all required members.
5. **Finalize.** A member that holds all required signatures holds the final dispute, and [uploads](#upload) it together with the fraud proofs in one transaction. The proofs run first, so a member they slash is no longer a required member.
6. **Fall back.** If a view, an audit, a signature or the upload fails, or `agreementTime` runs out, today's process runs. The member that started the round uploads first, as today. A frozen next writer does not wait past its chain point ([Timers](#timers)).

A member continues on the new fork only after the chain accepts the outcome. Signatures alone never let a member continue.

## Audit and merge

**Every member audits on its own.** This includes every pending joiner. No member relies on another member's audit, or on an honest snapshot participant.

The audit is today's [`audit`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/src/stateManager/dispute/DisputeValidationService.ts#L62-L83). It replays on a detached copy and does not change the member's proof or live state ([`DisputeReplay`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/src/stateManager/dispute/DisputeReplay.ts#L40-L45)). Four things are specific to a view from a peer:

- The audit does not check listed slashes, because the upload refuses a slash that is not on chain. The member therefore checks the fraud proofs that come with the view, with a read-only call at the latest block.
- The audit compares the view only with blocks that the disputer signed ([`tryCreateDisputeNotLatestStateProof`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/src/stateManager/dispute/DisputeLatestStateAudit.ts#L250-L273)). Each signer also checks that the view contains the latest block the signer itself signed.
- The audit checks a timeout against the creation time of the window ([`getDisputeWindowCreationTimestamp`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/src/stateManager/dispute/DisputeTimeoutAudit.ts#L86-L96)). Without a window the timestamp of the latest block takes the place of the creation time: it must be past the deadline that the audit computes from the evidence, and `minTimeStamp` must not be after it. The contract makes the same check for an upload into no window ([`RaceConditionDisputeTimeoutNotMinTimestamp`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L203-L205)).
- The audit throws when required local data is missing. For a peer's view this is not fatal: the audit failed, and the member runs it again ([Sharing data](#sharing-data)). An exhausted chain read stays fatal.

**The merge rule.** Members that hold the same valid views must build the same bytes, so the merge follows one fixed rule:

- The slashes are computed first, from all valid views. The view of a member in this slash list is then left out of the base, the timeout and the leaves, because its signature is not needed and it must not be able to block the others. A valid dispute that this member already has in the window still counts, because every member sees the same bytes.
- The base is the most advanced valid view by the ranking that reduction uses ([`_reduceLatestBlock`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/DisputeVerificationFacet.sol#L169-L222)). Among several views at the winning block, the base is the view of the author with the lowest address. Apart from the fields below, its bytes are copied unchanged.
- The inbound head is the newest one of the valid views, because a join can reach the chain after the author of the base shared its view.
- The slashes are the sorted union of the proven slashes of all valid views. The merged view lists only slashed members that are participants of the base view's latest state.
- The leaves are the sorted union of the leaves of all valid views, without the members in the slash list. A view may list no leave or only its own author; any other list makes the view invalid. Leaves play no part in choosing the base or the disputer.
- The timeout is the one that reduction applies to the same views: the lowest one among the histories that extend the winning final block. A dispute can state a timeout only at its own tip + 1. If the timeout that reduction applies is lower and no listed slash takes effect, no dispute can state the result: the members merge nothing, and today's process runs. If a listed slash takes effect, there is no timeout, because a slash cancels it. The merged view always states its timeout as forced ([Timeouts](#timeouts)).
- The merged view needs no open window (`requireExistingDisputeWindow` is false), also when the base view needs one. It posts no auditing data and keeps the auditing data hash of the base view, which nobody checks in a final dispute. A merged view above the size cap of the contract is not signed.
- The disputer is the author of the base view. Fields derived from these, such as the output hash, are computed again.

Example for the timeout: Alice sends her block 11 only to Charlie. Bob never gets it and times out Alice at 11; Charlie times out Bob at 12. Reduction applies the lower timeout, so Alice is removed and Bob stays. A merged view at block 11 could state only the timeout of Bob. So the members sign nothing, and the window removes Alice. Without this rule a writer could hide its block from the next writer and have it removed.

A member merges as soon as it holds a valid view of every required member that is not in the slash list. Until then it merges and signs nothing. With a slash it also waits until every standing dispute of the window has passed its audit or is killed, because such a dispute of a slashed member can be the base. When a slash, a join or a newer snapshot reaches the chain during the round, the members read the required members again. They continue without a slashed member, and a new member gets their views.

A member signs only bytes it built itself, and the final dispute needs every required signature. So a member that does not follow the merge rule only forces today's process. The process on chain then applies the slashes and the timeout as today.

**Adopting a final dispute.** A node does not audit a final dispute. A newcomer that is seated only off chain, or a member that was disconnected, can lack its last blocks. Such a member replays the state proof of the dispute itself ([`DisputeReplay`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/src/stateManager/dispute/DisputeReplay.ts#L40-L45)) before it installs the new fork. The replay starts from a state the member holds. A participant that holds no such state fails as today, because the final dispute carries no state. The reduction uses the same replay for a dispute that it selected and that this member did not audit; every other missing state stays fatal. A spectator that cannot follow aborts as today.

**What is signed.** Each member signs the full bytes of the merged view, as it signs its own dispute today. A signature over a digest of the result is not used: nodes build the new genesis from the uploaded dispute without checking it against the output hash ([`prepareFinalDisputeGenesis`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/src/eventHandlers/EventHandler.ts#L791-L862)), so bytes with the right hash and junk evidence would leave honest nodes on a wrong state.

**Newer blocks.** A member can verify and replay a newer block from another member's view and use it in its own state proof while that proof is open. Replaying a view does not freeze the proof. The proof freezes as described in [Freeze](#freeze). After that no block can be added to it.

Example: Alice has block 11 and Bob has only block 10. Bob replays block 11 from Alice's view and adds it to his proof. Both now have the same latest block.

A member whose proof is already frozen can still sign a merged view that ends above its frozen tip, after it audits that view. Its own proof stays frozen. Example: Bob froze at block 10 when he started his dispute, and Alice's view ends at block 11. Bob audits the merged view at 11 and signs it. If the negotiation fails, Bob uploads his own dispute at block 10, and reduction on chain still picks block 11. This upload does not contradict his signature: an ordinary dispute is evidence for the window, and reduction joins it with the others. Bob signed no block 11, so no proof can kill it. A dispute often starts while a block is in flight, so without this most disputes would take today's process. Dropping block 11 instead would let a member undo its last loss by disputing quickly.

**One audit per view.** A member audits a view once and keeps the verdict for the round. When another view arrives, it builds the merged view again from the audited ones. The chain facts that can change meanwhile are read again before the signature and before the upload.

## Sharing data

A member needs the data behind a view to audit it. The signatures in the state proof show who has it:

- The signers of the first block of the state proof and of the last milestone already have the corresponding data.
- The required members that are missing from those signatures need the data over RPC. A pending joiner is the usual case.

Every view carries its full auditing data, also when the upload would omit it. RPC costs no fees on chain.

A view that fails the audit does not count. The member audits it again every second for `agreementTime`, because its node can be behind the node of the author: a join, a slash or the end of a deadline can be missing there. The member does not merge the other views without it. Such a merge could have other bytes than the merge of the others, and the member can sign only one outcome. This gives a faulty member no new power, because the final dispute needs its signature anyway. If the view does not pass in time, there is no final dispute. This protects a joiner that lacks data: it keeps all protections of today's process, where in the worst case the data is posted on chain.

**Messages.** One network RPC service carries two messages: a view with its full auditing data, and a signature. Only required members can send them. A message from any other sender is ignored, and nothing of it is kept. A sender that the node does not know as a participant or joiner causes no chain read. A member reads the required members once per fork, and again when a slash, a join or a snapshot reaches its node. The view of a joiner can come before the event of its join and is then ignored. The member sends its own view only to members its node knows: a joiner gets it after the event of its join, if the member shared one, and a member answers every new view with its own, also when it sent that view before. So a view is usually sent twice between two members. If no other member shares a view, the round of the joiner ends without a final dispute and today's process runs. Before the audit, a member drops a view that is larger than the size limit of a sync answer, that holds a block above the block size limit, or whose data does not match its `disputeAuditingDataHash`. A view names its fork. A member that has not installed that fork yet keeps the latest view of each member it knows and audits it after the install. A member sends one view and at most one replacement per fork: when the merged view lacks a block it signed, or when its own view gained a reason. A replacement that comes after another member has signed can no longer change the outcome of that member. The round then fails and today's process runs. This can happen when a leave opens a window in an active channel. The members do not stop signing blocks after they share a view. Without a window any member could then pause the channel for `agreementTime` with one message and without a reason. With an open window a pause would be safe, but it would only make the settlement faster, and today's process gives the same result. A view that fails the audit has no penalty, because a member with old data can send it honestly. Views carry no signature of their own, and no member is blacklisted for a bad view. A fraud proof that the audit finds against a block, for example two signed blocks at one height, is kept and used as today.

## Freeze

A member freezes its state proof of the fork as soon as it initiates its own dispute, submits its view to an open window or signs a dispute, also the dispute of another member. From then on it signs no more blocks on that fork and does not advance its state there. Sharing or replaying a view does not freeze the proof, because the member has not agreed to an outcome yet.

Once the member has signed a dispute of the fork, its own or a merged view, the freeze is permanent for that fork. It stays when an upload is refused, because the signature is already public and the other members can still complete that dispute into a final one. The member follows the dispute process until the fork is settled.

A member that has signed nothing releases the freeze when its attempt finds no reason to dispute and the fork has no window. Example: the block of the late writer arrives just before the freeze. A view is not signed, so a member can drop its dispute after it shared one. A timeout check that comes due while such a freeze can still end is repeated each second, so it is not lost.

A member that only an off-chain insertion seats, and that the chain does not list yet, signs no dispute of its own. The chain would refuse it, so the member releases the freeze and goes on with the fork. It sends any fraud proof it holds alone.

The freeze and the stored outcome are written before the signature is sent. They must survive a restart of the node. Today all storage of a node is in memory, so a restart loses them, as it loses the state proof. They become durable with the persistence of the other dispute data. The signed views with their tips and the collected signatures belong to that data too, and after a restart the chain point is computed from every tip the member committed to. Until then this protection does not cover a restart.

This makes a signature safe. Without the freeze, the members could sign a dispute at block 10 and then sign blocks 11 to 30. An upload of the old dispute would then finalize block 10 at once, and nobody could kill it.

With its first signature on a view the member also stores the view's outcome, before it sends the signature. On that fork it signs only views with this outcome ([One outcome per fork](#one-outcome-per-fork)).

A member signs a merged view only if it can settle the fork alone: the view holds a reason the member can upload itself, or the fork has a window.

The last check of the view, the freeze and the signature run under the validation mutex, after the admitted block work ended. Otherwise a block that is already in work could be signed between the audit of the view and its signature. The own upload has the same barrier today ([`upload`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/src/disputeManager/DisputeManager.ts#L593-L618)).

A frozen member starts no new timeout on that fork ([`tryTimeoutParticipant`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/src/stateManager/chainFallback/ParticipantTimeoutService.ts#L81-L302)). A writer that really disappears during the round is timed out by a member that is not frozen, or on the next fork. A frozen member may still rebuild a timeout it already committed to, for the same writer and height, as a plain or a forced one ([Timeouts](#timeouts)). That is the same timeout, not a new one.

If the members that signed do not observe finality in time, each submits its own ordinary dispute from its frozen proof and waits for the challenge period.

## Timers

**The negotiation** is bounded by `agreementTime` alone. The time starts when a member with a reason shares its own view, and it covers the views, the audits and the signatures. An early message from another member does not start it. A silent member can therefore delay the fallback by `agreementTime` at most. When it ends without a final dispute, today's process runs.

**In an open window** the negotiation never delays an upload that the chain already waits for. Each member whose view adds evidence uploads it, as today, and negotiates alongside. A member whose view adds nothing uploads nothing and still signs the merged view. A final dispute, if the members reach one, ends the window early. It must be on chain within the evidence period, and a negotiation of `agreementTime` fits. Its disputer has usually posted in the window already, so this relies on the [upload](#upload) rule for a final dispute.

**The paused writer.** On chain a writer is safe at its deadline if it posted its block, or if the fork has a window by then: a window created at or before the deadline refuses a timeout ([`RaceConditionDisputeTimeoutWindowCreatedTooEarly`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L206-L214)) or lets it be killed ([`TimeoutTooEarly`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol#L534-L553)). The freeze takes away the first defence, so a frozen writer must use the second in time:

- A frozen member that is the next writer at a tip it committed to, and holds no block at the next height, checks the chain at its chain point, or at once if it freezes after that point. A tip it committed to is its frozen tip or the tip of a view it signed.
- If the fork has no window and is not settled, it uploads: the final dispute if it holds every signature, otherwise its own ordinary dispute from its frozen proof.

The dispute takes the place of the block on the writer's own clock, and `chainFallbackTime` is the budget to get it included. This needs no contract change.

Some chain contact before the deadline cannot be avoided here. Nothing made off chain can date the pause on chain, because a late writer can make the same evidence after its deadline. The rule keeps this to one transaction, by the one member whose clock runs, and only if nothing settled.

An ordinary upload sets the sender's throttle for `evidenceTime`. If a final dispute settles the fork right after the paused writer's upload, and a new round starts at once with the same writer next, the throttle can delay its next upload. At least 20 seconds of its budget remain with the default times, and at block one the first-block grace covers it. This is accepted: it needs a new valid reason right after the settlement, such as a fraud the fraudster pays for, or a deposit that arrives during the round.

## Upload

The disputer named in the final dispute uploads it at once. Any other member that holds all signatures uploads the same bytes only if the chain shows no final `DisputeCommitted` event for the fork two blocks after the member got the full set. An ordinary `DisputeCommitted` does not stop it: a complete final dispute is uploaded also when the window already holds ordinary disputes, and it overrides them.

The final upload does not wait for the member's own upload; whichever is second is refused or overridden.

The wait of two blocks costs nothing when the disputer uploads, and about two to four seconds when it does not. That is small next to `evidenceTime` and the writer's turn. In an open window the negotiation, the wait and the inclusion must fit into `evidenceTime`. With 5 seconds of `agreementTime` and 30 seconds of `evidenceTime` this holds for block times up to 8 seconds. A slower chain needs a longer `evidenceTime`; if the wait does not fit, the window settles as today. Without the wait every member would upload: a duplicate is included in a block and reverts, and costs about half of a real upload, so a dispute would cost 1.5 times the gas at 2 seats and 5.3 times at 9.

**Contract change.** A threshold-final upload may come from any member that can participate in disputes. The check that the sender is the disputer and the check that the disputer has not posted in the window stay for ordinary disputes only ([`_uploadDispute`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L56-L126)). So a disputer that withholds the final dispute after all members froze cannot block it, a final dispute can follow its members' own uploads in an open window, and a final dispute whose named disputer was slashed can still be uploaded by another member.

A dispute lists its leaves: `bool selfRemoval` becomes `address[] selfRemovals`. An ordinary upload is refused unless the list is empty or holds only the disputer. A final dispute is not checked, because the chain reads only its output hash.

**Client change.** Once a member has seen the final dispute on chain, any refusal of a dispute of this fork that it still sends, final or ordinary, means the fork is settled. It can be refused with `RaceConditionDisputeEvidencePeriodExpired`, or earlier with a timeout check. Today the first of these can end fatally ([`interpretUploadRefusal`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/src/disputeManager/UploadRefusal.ts#L127-L130)).

**Snapshot.** The chain pays the leavers and forgets the removed members only when it takes the snapshot of the new fork. After a final dispute the first participant of the new fork posts this snapshot. This order only saves gas: the post of any member stays valid. Any other member posts it two blocks later if the chain still holds the old fork. When no member remains, each leaver posts its own exit.

**Running audits.** A final dispute moves the creation time of its window back, so an audit of an ordinary dispute that still runs can judge an honest timeout as too early. A failed audit is ignored once the result of the window is final.

**Auditing data.** A final dispute omits its auditing data. An ordinary dispute must post it unless the chain allows the omission ([`isAuditingDataOmissionAllowed`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol#L717-L719)), and the contract does not check this for a final dispute. Every signer audited the data off chain, and nobody can challenge a final dispute, so posting the data buys nothing. Spectators are out of scope of this design: they abort on any dispute today, whether its data is on chain or not, and that is tracked separately.

## Posting window

An author can post its block on chain only until the timestamp of that block + `agreementTime` + `chainFallbackTime`. The contract calculates this limit and refuses a later post. The author chose the timestamp itself, so the limit needs neither `p2pTime` nor the previous block.

The next writer has `p2pTime` more. So the author's window never ends after the deadline of the next writer, and when that deadline has passed, a new post of the previous block can no longer move it.

Today the limit comes from the caller, and it can be later than the deadline of the next writer ([`postBlockCalldata`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol#L184-L188), [`maxTimestamp`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/src/stateManager/chainFallback/CalldataPostingService.ts#L62-L64)).

A different block posted for the same height does not help the next writer. Only the post of the exact block in the dispute's state proof moves the deadline ([`_doesPreviousPostCount`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol#L165-L190)).

With a valid timestamp, a post in this window is always in time. The deadline check of the timeout proof and the forced timeout still stay: a writer can post a block with an invalid timestamp, or fill its slot with an unsigned block. The invalid timestamp cannot always be proven, for example when the author of the previous block posted a different block.

## Timeouts

A member signs a timeout only when it is certain that the late writer can no longer refute it. It checks this at the latest block of the chain:

- The timestamp of that block is after the writer's deadline. The deadline includes the extra time from a post of the previous block, if there is one.
- The writer has not posted its block in time.

After that the deadline is fixed ([Posting window](#posting-window)). If the member is not certain, it does not sign the timeout, and today's process runs.

A member makes the same check before it freezes for its own ordinary timeout. So it never freezes for a timeout that the writer can still refute with a post.

After the deadline the contract refuses a block of the writer with a valid timestamp. The writer can still fill its slot with another block, for example one with an invalid timestamp. The chain then refuses the ordinary timeout ([`_disputeRaceConditionCheck`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol#L168-L226)). A merged dispute therefore always states its timeout as forced: every signer has checked that no post came in time, nobody can kill a final dispute, and a later post in the writer's slot cannot refuse it. When that slot holds a post at the moment of signing, the member audits the post first. A first post of the previous block after the signatures can still refuse the final dispute; today's process then runs. The members' own disputes take the timeout as a plain one, and a member submits it again as a forced timeout after such a refusal. The writer cannot refute it with this post, because the proof accepts only a post up to the deadline ([`_validateTimeoutCalldataPostedProof`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol#L566-L640)). So a member that froze for a timeout keeps its reason, and no exception from the [freeze](#freeze) is needed. A frozen member does not judge that block, so its writer is removed by the timeout and is slashed only if a member that is not frozen proves the fault. This is accepted: the block came after the deadline, is in no dispute and gains the writer nothing over staying silent.

A frozen member may also rebuild a timeout it committed to, for the same writer and height, when the chain refuses it because a post at the previous height changed. If the member reads the posts again and they are as the refused timeout states, its node is behind the chain, and it sends the same upload again after one second. If the chain refuses a timeout as too early and no window is open, the whole dispute waits the remaining seconds. An opening window ends the wait.

A block of the writer that all block participants signed also refutes a timeout ([`_handleTimeoutThreshold`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol#L451-L493)). A signer that is a block participant excludes this itself: it did not sign such a block, and after the freeze it signs none.

A pending joiner cannot exclude it. Its signature is not needed on that block, so the block participants can hide the block from it. A pending joiner may therefore sign a final dispute with the timeout, because nobody can kill a final dispute. In its own ordinary dispute it names its pending join (a forced inbound inclusion) as the reason and never the timeout, so a hidden block cannot get it slashed. The trust model needs one honest member, and here that member is the joiner. No contract change is needed.

## Leaves

A leave removes its author and pays it out. A final dispute lists every leaver, and each leaver signs it as a required member. An ordinary dispute can list only its own disputer.

With normal cooperation no dispute is needed: the members finalize the leaver's exit block and continue. The leaver updates the snapshot and processes its exit later.

If a leave is the only reason, the leaver uploads its own dispute first, as today. This must work without the others, and before the upload the others hold no reason of their own, so they do not freeze. The negotiation then runs in the open window, and a final dispute ends it early. Without one, the window settles as today.

A dispute with a leave and another reason is negotiated like any dispute. Leaves do not change the base or the disputer, so a leave gives no role and never forces today's process.

## One outcome per fork

A member's signature on a merged view commits it to that view's outcome. On that fork it never signs a view with another outcome. The commitment does not expire.

It can sign other bytes with the same outcome, such as the same merge with another base author. Two final disputes can then exist. They create the same fork, the first one the chain accepts settles it, and the other is refused.

A member's own ordinary dispute is not a commitment. It is built from the frozen proof and is evidence for the window. The chain accepts one per member and window ([`_hadParticipantPostedEvidence`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/utils/DisputeUtils.sol#L161-L167)), so a member cannot replace it. In the merge, a dispute in the window counts only for a slashed member, whose shared view does not.

The contract has no rule against a member that signs a final dispute and uploads a contradicting ordinary dispute. It needs none: any holder uploads the final dispute into that window, and it overrides every dispute there. A signature on a view that never becomes final has no effect on chain.

A signed view does not expire. It can no longer change the current state after the chain settles the fork, and it is refused after a deposit or join moves the inbound head. The member then signs no second outcome, and today's process runs. An old view can still be uploaded for a fork whose window a later snapshot cleared, but its result cannot replace the newer snapshot ([`updateStateSnapshotFork`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/StateSnapshotFacet.sol#L9-L52)).

## Rejected alternatives

Two directions for this design were considered and dropped on purpose:

- **An earlier signature kills a contradicting dispute.** This needs a new proof type on chain. With all signatures it adds nothing, because the final dispute already overrides every dispute in the window. With an incomplete set it is unsafe: the chain cannot see whether the signature or the upload came first, and an honest member that signed and then falls back would be slashed.
- **A member uploads the signed merged view as its own dispute when the negotiation fails.** Each member uploads its own view from its frozen proof instead, and reduction joins these views. The merged view can hold blocks and leaves of others that the member would have to defend alone, and the contract accepts only the disputer's own leave in an ordinary dispute.

## Races and limits

| Case                                                                                 | What happens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A member is offline, holds no valid view of a member or signs another outcome        | No final dispute, today's process.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| A member does not follow the merge rule                                              | Its signature does not match, so there is no final dispute and today's process runs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Timeout                                                                              | The late writer is a required member until it is removed. If it does not sign, today's process runs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| A frozen next writer holds no block                                                  | It uploads at its chain point unless the fork has a window or is settled ([Timers](#timers)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| A member signs the final dispute and uploads a contradicting ordinary dispute        | A holder uploads the final dispute into the window within the evidence period, and it settles the fork.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Two members leave at once                                                            | Both are in the final dispute.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| A member states a leave and does not sign                                            | Today's process. Its leave counts only if it uploads it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| A slashed member does not sign                                                       | Not needed. Its fraud proof runs first in the same transaction.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| The disputer does not upload the final dispute                                       | Another member that holds all signatures uploads it two blocks later ([Upload](#upload)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Two members upload the same final dispute                                            | The second upload is refused, and its sender treats the fork as settled.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| The upload is refused                                                                | Handled as a refused upload today ([`interpretUploadRefusal`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/src/disputeManager/UploadRefusal.ts#L36-L141)).                                                                                                                                                                                                                                                                                                                                                                                                              |
| A slash reaches the chain between signing and upload                                 | If the slash names the sender, its upload is refused, and another member can upload. Otherwise the final dispute is accepted, also when the slash names its disputer or a leaver, and the slash applies on the next fork, as today. A slashed leaver still exits with its balance, the same gap a cooperative exit has today ([disputes.md](../spec/specification/disputes/disputes.md#43-reduction-and-finalization)).                                                                                                                                                                                                 |
| A newer snapshot reaches the chain before the upload                                 | The sender reads the snapshot before it sends. If it is newer than the audited one, it does not send the final dispute and today's process runs. If the snapshot arrives after this read, the chain still accepts the final dispute without an audit. This is harmless because of the [freeze](#freeze): a snapshot above the signed view needs the signatures of members that signed no block above it ([`_deriveMilestoneUnionParticipants`](https://github.com/peer3to/state-channels-plus/blob/4cbf74da72396e6627e9d4496d5cd8a831f6cb76/contracts/V1/StateChannelDiamondProxy/StateChannelCommon.sol#L1103-L1119)). |
| A dispute becomes final after a slash that it does not list                          | It keeps the slashed member for one more fork. The chain keeps the slash, and the members remove the member with the next dispute.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| A final dispute is included before the kill of an invalid dispute in the same window | The kill has no effect and the disputer of the invalid dispute is not slashed. This is accepted, because the invalid dispute then has no effect either.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| The signatures are used on another deployment or chain                               | Possible today for every protocol signature ([`OQ-29-EFY4NF`](../spec/specification/open-questions.md#oq-29-efy4nf)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## Spec references

| Subject               | Requirement                                                                                                                                                                |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Final dispute         | [`REQ-FIN-7-RTZWQZ`](../spec/specification/protocol-model/finality.md#req-fin-7-rtzwqz), [`REQ-DIS-4-6J6YYG`](../spec/specification/disputes/disputes.md#req-dis-4-6j6yyg) |
| Upload                | [`REQ-DIS-2-PKVZ7E`](../spec/specification/disputes/disputes.md#req-dis-2-pkvz7e)                                                                                          |
| Audit                 | [`REQ-DISPUTE-PIPE-5-RZZB48`](../spec/specification/disputes/dispute-processing.md#req-dispute-pipe-5-rzzb48)                                                              |
| Freeze and signatures | [`REQ-DISPUTE-PIPE-8-BVR8XV`](../spec/specification/disputes/dispute-processing.md#req-dispute-pipe-8-bvr8xv)                                                              |
| Chain reads           | [`REQ-CHAINOBS-8-RD871G`](../spec/specification/runtime/chain-observation.md#req-chainobs-8-rd871g)                                                                        |
| Trust model           | [`REQ-TRUST-3-3YWEZR`](../spec/specification/security/trust-model.md#req-trust-3-3ywezr)                                                                                   |
