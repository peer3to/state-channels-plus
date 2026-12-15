import { Status } from "@/types";
import { P2PManagerFixture } from "@test/fixtures/P2PManagerFixture";
import { slotAccountIndex } from "@test/harness/core/slotAccounts";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

describe("OpenChannelNegotiationService", function () {
    let fixture: P2PManagerFixture;

    const probeTargetedNegotiationRaces = () =>
        fixture
            .control()
            .p2pManagerProbe.probeTargetedNegotiationRaces()
            .request({ timeoutMs: 20_000 });

    beforeEach(async function () {
        fixture = new P2PManagerFixture();
        await fixture.setup();
    });

    afterEach(async function () {
        await fixture.cleanup();
    });

    it("characterizes selector commitment admission", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeCommitmentComparison(
                fixture.address(1),
                "selector"
            )
            .request();
        expect(result.admitted).to.equal(false);
        expect(result.active).to.equal(true);
        expect(result.threw).to.equal(false);
    });

    it("characterizes advertiser commitment admission", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeCommitmentComparison(
                fixture.address(1),
                "advertiser"
            )
            .request();
        expect(result.admitted).to.equal(false);
        expect(result.active).to.equal(true);
        expect(result.threw).to.equal(false);
    });

    it("characterizes absent commitment admission", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeCommitmentComparison(
                fixture.address(1),
                "absent"
            )
            .request();
        expect(result.admitted).to.equal(false);
        expect(result.active).to.equal(false);
        expect(result.threw).to.equal(false);
    });

    it("characterizes malformed commitment admission", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeCommitmentComparison(
                fixture.address(1),
                "malformed"
            )
            .request();
        expect(result.admitted).to.equal(false);
        expect(result.active).to.equal(false);
        expect(result.threw).to.equal(true);
    });

    it("rejects zero local opening balance before installing an attempt", async function () {
        const h = fixture.getHarness();
        const result = await h.execOnHost(
            h.getPeer(0),
            async (sm, match) => {
                const service =
                    sm.p2pManager.localRpc.openChannelNegotiationService;
                let message = "";
                try {
                    await service.initMatchedNegotiation(match, {
                        balance: { amount: 0n, data: "0x1234" }
                    });
                } catch (error) {
                    message =
                        error instanceof Error ? error.message : String(error);
                }
                return { message, active: !!service.state.attempt };
            },
            {
                peerAddress: fixture.address(1),
                selectorAddress: fixture.address(0),
                advertiserAddress: fixture.address(1),
                attemptNonce: ethers.id("zero-local-attempt"),
                selectorChallenge: ethers.id("zero-local-selector"),
                advertiserChallenge: ethers.id("zero-local-advertiser")
            }
        );
        expect(result.message).to.equal(
            "local opening balance must be greater than zero"
        );
        expect(result.active).to.equal(false);
    });

    it("blacklists zero remote opening balance and clears its unsigned attempt", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeInvalidNegotiationAmount(true)
            .request();
        expect(result.error).to.equal("Invalid opening balance");
        expect(result.peerBlacklisted).to.equal(true);
        expect(result.channelId).to.equal(ethers.ZeroHash);
        expect(result.status).to.equal(Status.DISCOVERING);
    });

    it("a terms request whose attempt is cleared during the balance check selects no channel and keeps the reset status", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeAttemptClearedDuringTerms("balance")
            .request();
        expect(result.error).to.equal("");
        expect(result.channelId).to.equal(ethers.ZeroHash);
        expect(result.status).to.equal(Status.DISCOVERING);
        expect(result.subscriptionCounts).to.include(0);
        expect(result.subscriptionCounts.every((count) => !count)).to.equal(
            true
        );
    });

    it("a terms request whose attempt is cleared during the channel selection keeps the reset status and subscribes nothing", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeAttemptClearedDuringTerms("selection")
            .request();
        expect(result.error).to.equal("");
        expect(result.status).to.equal(Status.DISCOVERING);
        expect(result.channelId).to.equal(ethers.ZeroHash);
        expect(result.subscriptionCounts).to.include(0);
        expect(result.subscriptionCounts.every((count) => !count)).to.equal(
            true
        );
    });

    it("the lower address selects no channel while its terms request is pending", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeLowerSelectionDuringTerms()
            .request();
        expect(result.channelId).to.equal(ethers.ZeroHash);
        expect(result.subscriptionCounts).to.include(0);
        expect(result.subscriptionCounts.every((count) => !count)).to.equal(
            true
        );
    });

    it("replays an early committed request and clears an unsigned abandoned attempt", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeMatchedNegotiationAdmission()
            .request();

        expect(result.responseBeforeInitialization).to.equal(false);
        expect(result.responseAfterInitialization).to.equal(true);
        expect(result.selectedChannelId).not.to.equal(ethers.ZeroHash);
        expect(result.channelIdAfterLoss).to.equal(ethers.ZeroHash);
        expect(result.statusAfterLoss).to.equal(Status.DISCOVERING);
    });

    it("strikes a lost committed peer instead of blacklisting it", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeMatchedNegotiationAdmission()
            .request();
        expect(result.peerBlacklistedAfterLoss).to.equal(false);
        expect(result.peerStrikesAfterLoss).to.equal(1);
    });

    it("treats an unsigned remote abort as a lifecycle exit with no verdict and no strike", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeNegotiationAbort("unsigned")
            .request();

        expect(result.attemptCleared).to.equal(true);
        expect(result.outcomeStatus).to.equal("retry");
        expect(result.peerBlacklisted).to.equal(false);
        expect(result.strikes).to.equal(0);
        expect(result.transportClosed).to.equal(true);
    });

    it("keeps a locally signed attempt observed after a remote abort", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeNegotiationAbort("signed")
            .request();

        expect(result.attemptCleared).to.equal(false);
        expect(result.peerBlacklisted).to.equal(false);
        expect(result.strikes).to.equal(0);
        expect(result.transportClosed).to.equal(true);
    });

    it("ends a targeted attempt on a remote abort without penalizing the peer", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeNegotiationAbort("targeted")
            .request();

        expect(result.attemptCleared).to.equal(true);
        expect(result.outcomeStatus).to.equal("targeted-failed");
        expect(result.peerBlacklisted).to.equal(false);
        expect(result.strikes).to.equal(0);
    });

    it("rejects a duplicate abort for an attempt that already ended", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeNegotiationAbort("duplicate")
            .request();

        expect(result.attemptCleared).to.equal(true);
        expect(result.duplicateRejected).to.equal(true);
        expect(result.peerBlacklisted).to.equal(false);
        expect(result.strikes).to.equal(0);
    });

    it("rejects a non-finite opening amount and clears the attempt", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeInvalidNegotiationAmount()
            .request();

        expect(result.error).to.equal("Invalid opening balance");
        expect(result.peerBlacklisted).to.equal(true);
        expect(result.channelId).to.equal(ethers.ZeroHash);
        expect(result.status).to.equal(Status.DISCOVERING);
        expect(result.rendezvousTopic).to.equal(`0x${"24".repeat(32)}`);
        expect(result.matching).to.equal(true);
        expect(result.oldLobbyTransportClosed).to.equal(true);
    });

    it("strikes a silent lower-address initiator and clears the attempt", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeNegotiationFailure("initiator-timeout")
            .request();

        // Silence is not proven misbehaviour: one strike, no verdict.
        expect(result).to.deep.equal({
            channelIdAfterHigherInit: ethers.ZeroHash,
            initiatorTimeoutBlacklisted: false,
            initiatorTimeoutStrikes: 1,
            initiatorTimeoutCleared: true
        });
    });

    it("blacklists a wrong peer without changing the selected attempt", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeNegotiationFailure("wrong-peer")
            .request();

        expect(result).to.deep.equal({
            wrongPeerBlacklisted: true,
            wrongPeerLeftAttemptActive: true
        });
    });

    it("blacklists the selected peer for a wrong attempt and clears it", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeNegotiationFailure("wrong-attempt")
            .request();

        expect(result).to.deep.equal({
            wrongAttemptBlacklistedSelectedPeer: true,
            wrongAttemptCleared: true
        });
    });

    it("accepts duplicate terms but punishes conflicting terms", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeNegotiationFailure("terms")
            .request();

        expect(result).to.deep.equal({
            duplicateTermsIdempotent: true,
            conflictingTermsBlacklisted: true
        });
    });

    it("blacklists and clears a malformed opening proposal", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeNegotiationFailure("malformed-proposal")
            .request();

        expect(result).to.deep.equal({
            malformedProposalBlacklisted: true,
            malformedProposalCleared: true
        });
    });

    it("ordinary derived-ID already-open is failure with no raw-topic fallback", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeNegotiationFailure("already-open")
            .request();

        // A stale view of the chain is not a fault, so the peer keeps its
        // standing: no verdict and no strike.
        expect(result).to.deep.equal({
            alreadyOpenRejected: true,
            alreadyOpenBlacklisted: false,
            alreadyOpenKeptZeroId: true,
            alreadyOpenStrikes: 0
        });
    });

    it("retains signed attempts and observes chain open through the internal event bus", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeSignedAttemptObservation()
            .request({
                timeoutMs: fixture
                    .getHarness()
                    .event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
            });

        expect(result).to.deep.equal({
            submissionFailureThrew: true,
            higherSubmittedExactPayload: true,
            higherSubmittedBothSignatures: true,
            signedAttemptRetainedAfterSubmissionFailure: true,
            submissionFailureDidNotReportOpen: true,
            higherDidNotBlacklistLowerAfterSubmissionFailure: true,
            higherDidNotBlacklistLowerAfterExpiry: true,
            lowerDidNotBlacklistHigherBeforeExpiry: true,
            // A burned opening window is one strike, never a fault ban.
            lowerBlacklistedHigherAfterExpiry: false,
            expiredWindowStrikes: 1,
            signedPeerBlacklistedOnFinalLoss: false,
            signedAttemptRetainedAfterFinalLoss: true,
            signedAttemptClearedAfterExpiry: true,
            signedAttemptIdClearedAfterExpiry: true,
            wrongOpenEventIgnored: true,
            submissionStayedPendingUntilObservation: true,
            matchingOpenEventClearedAttempt: true,
            matchingOpenEventRetainedChannelId: false
        });
    });

    it("targeted open during local signature wait skips transaction submission", async function () {
        const result = await probeTargetedNegotiationRaces();

        expect(result.signatureOutcome).to.equal("observed-target-open");
        expect(result.signatureSubmitCalls).to.equal(0);
        expect(result.signaturePeerBlacklisted).to.equal(false);
        expect(result.signatureAttemptCleared).to.equal(true);
    });

    it("target-open classification blocks submission until participant lookup completes", async function () {
        const result = await probeTargetedNegotiationRaces();

        expect(result.signatureLookupBlockedBeforeRelease).to.equal(true);
        expect(result.signatureSubmitCalls).to.equal(0);
        expect(result.signatureOutcome).to.equal("observed-target-open");
        expect(result.signaturePeerBlacklisted).to.equal(false);
    });

    it("targeted authoritative open returns the selected-channel handoff outcome", async function () {
        const result = await probeTargetedNegotiationRaces();

        expect(result.signatureOutcome).to.equal("observed-target-open");
        expect(result.signatureTargetRetained).to.equal(true);
        expect(result.signaturePeerBlacklisted).to.equal(false);
        expect(result.signatureAttemptCleared).to.equal(true);
    });

    it("negotiation probe settles at the observed-open handoff boundary", async function () {
        const result = await probeTargetedNegotiationRaces();

        expect(result.signatureOutcome).to.equal("observed-target-open");
        expect(result.signatureAttemptCleared).to.equal(true);
        expect(result.signatureTargetRetained).to.equal(true);
    });

    it("tx wait rejection becomes observed-open handoff when the targeted channel opened", async function () {
        const result = await probeTargetedNegotiationRaces();

        expect(result.receiptOutcome).to.equal("observed-target-open");
        expect(result.receiptSubmitCalls).to.equal(1);
        expect(result.receiptPeerBlacklisted).to.equal(false);
        expect(result.receiptAttemptCleared).to.equal(true);
        expect(result.receiptTargetRetained).to.equal(true);
        expect(result.detachedErrors).to.equal(0);
    });

    it("tx wait rejection ends a targeted attempt as targeted-failed carrying the error while the target is unopened, with no detached rejection", async function () {
        const result = await probeTargetedNegotiationRaces();

        expect(result.unopenedReceiptOutcome).to.equal("targeted-failed");
        // The original error goes to the attempt's owner, which rethrows it
        // from the connect call; a detached rejection would have no owner and
        // end the runtime.
        expect(result.unopenedReceiptOutcomeError).to.contain(
            "targeted receipt failed while unopened"
        );
        expect(result.unopenedReceiptError).to.equal("");
        expect(result.unopenedReceiptWarnings).to.deep.equal([
            {
                peerAddress: result.unopenedReceiptPeerAddress,
                mode: "targeted",
                attemptCurrent: true,
                error: "targeted receipt failed while unopened"
            }
        ]);
        expect(result.unopenedReceiptPeerBlacklisted).to.equal(false);
        expect(result.unopenedReceiptTargetRetained).to.equal(true);
    });

    it("ordinary derived-ID receipt rejection does not become an observed-open handoff, retries, and leaves no detached rejection", async function () {
        const result = await probeTargetedNegotiationRaces();

        expect(result.ordinaryReceiptOutcome).to.equal("retry");
        // A reverted opening retries; a detached rejection would end the
        // runtime instead.
        expect(result.ordinaryReceiptError).to.equal("");
        expect(result.ordinaryReceiptWarnings).to.deep.equal([
            {
                peerAddress: result.ordinaryReceiptPeerAddress,
                mode: "ordinary",
                attemptCurrent: true,
                error: "ordinary receipt failure"
            }
        ]);
        // The receipt may have failed on our own chain provider, so the peer
        // keeps its standing: no verdict and no strike.
        expect(result.ordinaryReceiptPeerBlacklisted).to.equal(false);
        expect(result.ordinaryReceiptStrikes).to.equal(0);
        expect(result.ordinaryReceiptChannelCleared).to.equal(true);
    });

    it("a receipt read that fails without proof keeps the signed attempt observing until ChannelOpened or its payload expiry", async function () {
        const result = await probeTargetedNegotiationRaces();

        // No mined failed receipt and no decoded revert: the opening may
        // still land, so nothing ends and no one is struck.
        expect(result.unprovenError).to.equal("");
        expect(result.unprovenFailureWarnings).to.deep.equal([]);
        expect(result.unprovenUnknownWarnings).to.deep.equal([
            {
                peerAddress: result.unprovenPeerAddress,
                mode: "ordinary",
                attemptCurrent: true,
                error: "chain read failed: no node answered"
            }
        ]);
        expect(result.unprovenAttemptRetained).to.equal(true);
        expect(result.unprovenChannelRetained).to.equal(true);
        expect(result.unprovenTransportClosed).to.equal(false);
        expect(result.unprovenPeerBlacklisted).to.equal(false);
        expect(result.unprovenStrikes).to.equal(0);
        // The retained attempt completes when its channel opens, or ends at
        // its payload expiry when it never does.
        expect(result.unprovenOpenedOutcome).to.equal("opened");
        expect(result.unprovenUnopenedRetained).to.equal(true);
        expect(result.unprovenUnopenedOutcome).to.equal("retry");
    });

    it("a participants read with no answer on a channel seen open checks again, and a lagging unopened read before the payload expiry ends nothing", async function () {
        const result = await probeTargetedNegotiationRaces();

        expect(result.seenOpenRetainedAfterNoAnswer).to.equal(true);
        expect(result.seenOpenRecheckWarnings).to.equal(1);
        expect(result.seenOpenRetainedAfterLaggingRead).to.equal(true);
        expect(result.seenOpenTransportClosed).to.equal(false);
        expect(result.seenOpenStrikes).to.equal(0);
        expect(result.seenOpenOutcome).to.equal("opened");
    });

    it("a participants read with no answer before the local signature arms no observation and keeps the attempt", async function () {
        const result = await probeTargetedNegotiationRaces();

        expect(result.unsignedObservationArmed).to.equal(false);
        expect(result.unsignedRetained).to.equal(true);
    });

    it("an opening expiry check whose read gets no answer keeps the attempt and checks again", async function () {
        const result = await probeTargetedNegotiationRaces();

        expect(result.unprovenExpiryUnansweredRetained).to.equal(true);
        expect(result.unprovenExpiryRechecked).to.equal(true);
        // The answered recheck finds the channel unopened and ends it.
        expect(result.unprovenUnopenedOutcome).to.equal("retry");
    });

    it("a receipt that fails after its attempt ended is logged as not current and leaves no detached rejection", async function () {
        const result = await probeTargetedNegotiationRaces();

        // The payload expiry ended the attempt first; the late failure
        // changes nothing but is still logged.
        expect(result.staleReceiptExpiryOutcome).to.equal("retry");
        expect(result.staleReceiptAttemptCleared).to.equal(true);
        expect(result.staleReceiptError).to.equal("");
        expect(result.staleReceiptWarnings).to.deep.equal([
            {
                peerAddress: result.staleReceiptPeerAddress,
                mode: "ordinary",
                attemptCurrent: false,
                error: "stale receipt failure"
            }
        ]);
    });

    it("an opening whose simulation reverts is never sent, closes with no strike, and retries", async function () {
        const result = await probeTargetedNegotiationRaces();

        // A counterparty that cannot fund costs this node no reverted open
        // transaction.
        expect(result.unfundedOpeningsSent).to.equal(0);
        expect(result.unfundedOutcome).to.equal("retry");
        expect(result.unfundedError).to.equal("");
        expect(result.unfundedWarnings).to.deep.equal([
            {
                peerAddress: result.unfundedPeerAddress,
                mode: "ordinary",
                attemptCurrent: true,
                error: "simulated deposit failure"
            }
        ]);
        expect(result.unfundedPeerBlacklisted).to.equal(false);
        expect(result.unfundedStrikes).to.equal(0);
        expect(result.unfundedTransportClosed).to.equal(true);
    });

    it("a targeted opening whose simulation reverts while the target is unopened is never sent and carries the revert", async function () {
        const result = await probeTargetedNegotiationRaces();

        expect(result.targetedUnfundedSent).to.equal(0);
        expect(result.targetedUnfundedOutcome).to.equal("targeted-failed");
        expect(result.targetedUnfundedOutcomeError).to.contain(
            "simulated targeted deposit failure"
        );
        expect(result.targetedUnfundedError).to.equal("");
        expect(result.targetedUnfundedPeerBlacklisted).to.equal(false);
        expect(result.targetedUnfundedStrikes).to.equal(0);
    });

    it("a simulation reporting the channel already open takes the already-open race branch unsent", async function () {
        const result = await probeTargetedNegotiationRaces();

        expect(result.simulatedOpenSent).to.equal(0);
        // As a send rejected as already open: an ordinary peer is excluded and
        // the signed attempt keeps observing the chain.
        expect(result.simulatedOpenPeerBlacklisted).to.equal(true);
        expect(result.simulatedOpenAttemptRetained).to.equal(true);
    });

    it("a simulation that fails without a revert is a local submission failure: nothing is sent and the signed attempt keeps observing", async function () {
        const result = await probeTargetedNegotiationRaces();

        expect(result.transientRejection).to.equal(
            "simulation transport failure"
        );
        expect(result.transientSent).to.equal(0);
        expect(result.transientAttemptRetained).to.equal(true);
        expect(result.transientTransportClosed).to.equal(false);
        expect(result.transientPeerBlacklisted).to.equal(false);
        expect(result.transientStrikes).to.equal(0);
    });

    it("an attempt that ends while its simulation is in flight sends nothing", async function () {
        const result = await probeTargetedNegotiationRaces();

        expect(result.inFlightOutcome).to.equal("retry");
        expect(result.inFlightSent).to.equal(0);
    });

    it("clears the selected ID after an unsigned ordinary failure and resumes matching", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeMatchedNegotiationAdmission()
            .request();

        expect(result.channelIdAfterLoss).to.equal(ethers.ZeroHash);
        expect(result.statusAfterLoss).to.equal(Status.DISCOVERING);
    });

    it("matched negotiation ignores expired matchmaking timeout", async function () {
        // The probe waits for the opening to be observed on-chain, which
        // outlasts the default control RPC budget on a loaded farm.
        const result = await fixture
            .control()
            .p2pManagerProbe.probeSignedAttemptObservation()
            .request({
                timeoutMs: fixture
                    .getHarness()
                    .event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
            });

        expect(result.submissionStayedPendingUntilObservation).to.equal(true);
        expect(result.matchingOpenEventClearedAttempt).to.equal(true);
    });

    it("submitted opening transaction ignores expired matchmaking timeout", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeSignedAttemptObservation()
            .request({
                timeoutMs: fixture
                    .getHarness()
                    .event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
            });

        expect(result.higherSubmittedBothSignatures).to.equal(true);
        expect(result.submissionStayedPendingUntilObservation).to.equal(true);
    });

    it("ordinary joinLobby forwards supplied and default balances with an internal deadline", async function () {
        const h = fixture.getHarness();
        for (let index = h.peers.length; index < 4; index += 1) {
            await h.createPeer(index, h.signerFor(slotAccountIndex(index)));
        }
        const suppliedTopic = ethers.id("ordinary-supplied-balance");
        const defaultTopic = ethers.id("ordinary-default-balance");
        const [supplied, defaults] = await Promise.all([
            Promise.all(
                h.peers.slice(0, 2).map((peer) =>
                    peer.p2pInstance.p2pSigner.joinLobby(suppliedTopic, {
                        balance: { amount: 321n, data: "0x1234" }
                    })
                )
            ),
            Promise.all(
                h.peers
                    .slice(2, 4)
                    .map((peer) =>
                        peer.p2pInstance.p2pSigner.joinLobby(defaultTopic)
                    )
            )
        ]);
        expect(supplied.every((match) => match !== undefined)).to.equal(true);
        expect(defaults.every((match) => match !== undefined)).to.equal(true);
        if (!supplied[0] || !defaults[0]) {
            throw new Error("Expected both ordinary openings");
        }
        const channelIds = [supplied[0].channelId, defaults[0].channelId];
        await waitFor(
            async () =>
                (
                    await Promise.all(
                        channelIds.map((channelId) =>
                            h
                                .control(h.getPeer(0))
                                .query.isChannelOpen(channelId)
                                .request()
                        )
                    )
                ).every(Boolean),
            h.event.protocolEventTimeoutMs({ withFirstBlockGrace: true })
        );
    });

    it("targeted auto-open forwards supplied and default balances with an internal deadline", async function () {
        const h = fixture.getHarness();
        for (let index = h.peers.length; index < 4; index += 1) {
            await h.createPeer(index, h.signerFor(slotAccountIndex(index)));
        }
        const suppliedTarget = ethers.id("targeted-supplied-balance");
        const defaultTarget = ethers.id("targeted-default-balance");
        const [supplied, defaults] = await Promise.all([
            Promise.all(
                h.peers.slice(0, 2).map((peer) =>
                    peer.p2pInstance.p2pSigner.connectToChannel(
                        suppliedTarget,
                        {
                            autoOpen: true,
                            shouldJoin: true,
                            balance: { amount: 321n, data: "0x1234" }
                        }
                    )
                )
            ),
            Promise.all(
                h.peers.slice(2, 4).map((peer) =>
                    peer.p2pInstance.p2pSigner.connectToChannel(defaultTarget, {
                        autoOpen: true,
                        shouldJoin: true
                    })
                )
            )
        ]);
        expect(supplied).to.deep.equal([true, true]);
        expect(defaults).to.deep.equal([true, true]);
    });
});
