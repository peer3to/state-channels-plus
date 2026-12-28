import { Status } from "@/types";
import type {
    ChainTimeAtOpeningDeadline,
    DeadlineObservationFailingRead,
    OpeningDepositFailure
} from "@test/fixtures/customRpc/p2pManagerProbe/P2PManagerProbeService";
import { P2PManagerFixture } from "@test/fixtures/P2PManagerFixture";
import { MathTestSession as TestSession } from "@test/harness";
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
            matchingOpenEventRetainedChannelId: true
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
                isAttemptCurrent: true,
                error: "targeted receipt failed while unopened"
            }
        ]);
        expect(result.unopenedReceiptPeerBlacklisted).to.equal(false);
        expect(result.unopenedReceiptTargetRetained).to.equal(true);
    });

    it("a mined ordinary opening failure closes the peer at once, keeps the attempt until the opening deadline, then retries, and leaves no detached rejection", async function () {
        const result = await probeTargetedNegotiationRaces();

        // The sent terms can land until their deadline: matching again before
        // it could leave this node in a channel it does not follow.
        expect(result.ordinaryReceiptAttemptRetained).to.equal(true);
        expect(result.ordinaryReceiptTransportClosed).to.equal(true);
        expect(result.ordinaryReceiptOutcome).to.equal("retry");
        // A reverted opening retries; a detached rejection would end the
        // runtime instead.
        expect(result.ordinaryReceiptError).to.equal("");
        expect(result.ordinaryReceiptWarnings).to.deep.equal([
            {
                peerAddress: result.ordinaryReceiptPeerAddress,
                mode: "ordinary",
                isAttemptCurrent: true,
                error: "ordinary receipt failure"
            }
        ]);
        // The receipt may have failed on our own chain provider, so the peer
        // keeps its standing: no verdict and no strike.
        expect(result.ordinaryReceiptPeerBlacklisted).to.equal(false);
        expect(result.ordinaryReceiptStrikes).to.equal(0);
        expect(result.ordinaryReceiptChannelCleared).to.equal(true);
    });

    it("a receipt wait that fails without proof is left to the fatal handling and ends or penalizes nothing", async function () {
        const result = await probeTargetedNegotiationRaces();

        expect(result.unprovenError).to.contain("no node answered");
        expect(result.unprovenWarnings).to.deep.equal([]);
        expect(result.unprovenAttemptRetained).to.equal(true);
        expect(result.unprovenPeerBlacklisted).to.equal(false);
        expect(result.unprovenStrikes).to.equal(0);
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
                isAttemptCurrent: false,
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
                isAttemptCurrent: true,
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

    it("a simulation reporting the channel already open sends nothing and keeps an ordinary attempt with its peer connected", async function () {
        const result = await probeTargetedNegotiationRaces();

        expect(result.simulatedOpenSent).to.equal(0);
        expect(result.simulatedOpenPeerBlacklisted).to.equal(false);
        expect(result.simulatedOpenTransportClosed).to.equal(false);
        expect(result.simulatedOpenAttemptRetained).to.equal(true);
    });

    it("a simulation that fails without an answer of the chain is reported as fatal, sends nothing and blames no peer", async function () {
        const result = await probeTargetedNegotiationRaces();

        expect(result.transientRejection).to.equal(
            "simulation transport failure"
        );
        expect(result.transientFatals).to.deep.equal([
            "simulation transport failure"
        ]);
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

    describe("an opening that fails on a participant's deposit", function () {
        const failOpening = (failure: OpeningDepositFailure) =>
            fixture
                .control()
                .p2pManagerProbe.probeOpeningDepositFailure(failure)
                .request();
        const REJECTED = {
            sent: 0,
            standing: "suspended",
            transportClosed: true,
            detachedErrors: 0
        };
        const BLACKLISTED = {
            sent: 1,
            standing: "blacklisted",
            transportClosed: true,
            detachedErrors: 0
        };
        const NOT_BLAMED = {
            standing: "clean",
            transportClosed: true,
            detachedErrors: 0
        };

        it("the simulation names the peer's deposit → nothing is sent and the peer is rejected for the session, with no verdict", async function () {
            expect(
                await failOpening({
                    mode: "ordinary",
                    step: "simulated",
                    named: "peer"
                })
            ).to.deep.equal({ ...REJECTED, outcome: "retry" });
        });

        it("the attempt ends during the simulation, which names the peer's deposit → nothing is sent and the peer is still rejected for the session", async function () {
            expect(
                await failOpening({
                    mode: "ordinary",
                    step: "simulated",
                    named: "peer",
                    attemptEnds: "duringSimulation"
                })
            ).to.deep.equal({ ...REJECTED, outcome: "retry" });
        });

        it("a targeted opening whose simulation names the peer's deposit → the peer is rejected for the session", async function () {
            expect(
                await failOpening({
                    mode: "targeted",
                    step: "simulated",
                    named: "peer"
                })
            ).to.deep.equal({ ...REJECTED, outcome: "targeted-failed" });
        });

        it("a targeted opening whose simulation finds the channel already open → nothing is sent, the attempt hands off to the open channel and the peer stays connected", async function () {
            expect(
                await failOpening({
                    mode: "targeted",
                    step: "simulated",
                    named: "alreadyOpen"
                })
            ).to.deep.equal({
                ...NOT_BLAMED,
                transportClosed: false,
                sent: 0,
                outcome: "observed-target-open"
            });
        });

        it("the mined opening fails and the chain names the peer's deposit → the peer is blacklisted and the attempt goes on", async function () {
            expect(
                await failOpening({
                    mode: "ordinary",
                    step: "mined",
                    named: "peer"
                })
            ).to.deep.equal({
                ...BLACKLISTED,
                outcome: "pending",
                outcomeAtDeadline: "retry"
            });
        });

        it("a targeted mined opening fails and the chain names the peer's deposit → the peer is blacklisted", async function () {
            expect(
                await failOpening({
                    mode: "targeted",
                    step: "mined",
                    named: "peer"
                })
            ).to.deep.equal({ ...BLACKLISTED, outcome: "targeted-failed" });
        });

        it("the receipt fails on the peer's deposit after the attempt ended → the peer is still blacklisted", async function () {
            expect(
                await failOpening({
                    mode: "ordinary",
                    step: "mined",
                    named: "peer",
                    attemptEnds: "afterSend"
                })
            ).to.deep.equal({ ...BLACKLISTED, outcome: "retry" });
        });

        it("the attempt ends while its opening is being sent, and the opening then fails on the peer's deposit → the peer is still blacklisted", async function () {
            expect(
                await failOpening({
                    mode: "ordinary",
                    step: "mined",
                    named: "peer",
                    attemptEnds: "duringSend"
                })
            ).to.deep.equal({ ...BLACKLISTED, outcome: "retry" });
        });

        it("the simulation names this node's own deposit → the peer is not blamed and the attempt goes on", async function () {
            expect(
                await failOpening({
                    mode: "ordinary",
                    step: "simulated",
                    named: "own"
                })
            ).to.deep.equal({
                ...NOT_BLAMED,
                sent: 0,
                outcome: "pending",
                outcomeAtDeadline: "retry"
            });
        });

        it("the mined opening fails on this node's own deposit → the peer is not blamed and the attempt goes on", async function () {
            expect(
                await failOpening({
                    mode: "ordinary",
                    step: "mined",
                    named: "own"
                })
            ).to.deep.equal({
                ...NOT_BLAMED,
                sent: 1,
                outcome: "pending",
                outcomeAtDeadline: "retry"
            });
        });

        it("the mined opening fails but would pass at the latest block → no reason is known, the peer is not blamed and the attempt goes on", async function () {
            expect(
                await failOpening({
                    mode: "ordinary",
                    step: "mined",
                    named: "none"
                })
            ).to.deep.equal({
                ...NOT_BLAMED,
                sent: 1,
                outcome: "pending",
                outcomeAtDeadline: "retry"
            });
        });

        it("the mined opening fails because another account landed the same opening first → the attempt goes on and the peer stays connected", async function () {
            expect(
                await failOpening({
                    mode: "ordinary",
                    step: "mined",
                    named: "alreadyOpen"
                })
            ).to.deep.equal({
                ...NOT_BLAMED,
                transportClosed: false,
                sent: 1,
                outcome: "pending",
                outcomeAtDeadline: "retry"
            });
        });
    });

    it("terms that finish late behind a repeat of them keep the deadline read armed", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeOverlappingNegotiationMessages("same")
            .request();

        expect(result.deadlineReadStaysArmed).to.equal(true);
    });

    it("a proposal repeated while the first one is still checked sends one opening", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeOverlappingNegotiationMessages("same")
            .request();

        expect(result.openingsSent).to.equal(1);
        expect(result.peerBlacklisted).to.equal(false);
    });

    it("a conflicting proposal that arrives while the first one is still checked blacklists the peer and sends one opening", async function () {
        const result = await fixture
            .control()
            .p2pManagerProbe.probeOverlappingNegotiationMessages("conflicting")
            .request();

        expect(result.openingsSent).to.equal(1);
        expect(result.peerBlacklisted).to.equal(true);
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

    describe("an unopened channel against the chain's time", function () {
        const observeDeadline = (chainTime: ChainTimeAtOpeningDeadline) =>
            fixture
                .control()
                .p2pManagerProbe.probeOpeningDeadlineAgainstChainTime(chainTime)
                .request();

        it("the latest chain block is before the opening deadline → the attempt stays and the opening is read again", async function () {
            expect(await observeDeadline("before")).to.deep.equal({
                attemptRetained: true,
                isReadAgain: true
            });
        });

        it("the latest chain block is exactly at the opening deadline → an opening can still land there: the attempt stays and the opening is read again", async function () {
            expect(await observeDeadline("at")).to.deep.equal({
                attemptRetained: true,
                isReadAgain: true
            });
        });

        it("the latest chain block is one second past the opening deadline → the attempt ends at once, with no further read", async function () {
            expect(await observeDeadline("after")).to.deep.equal({
                attemptRetained: false,
                isReadAgain: false
            });
        });
    });

    describe("opening payload expiry observation chain reads", function () {
        const observeWithFailingRead = (
            read: DeadlineObservationFailingRead,
            isLocalFailure: boolean
        ) =>
            fixture
                .control()
                .p2pManagerProbe.probeDeadlineObservationReadFailure(
                    read,
                    isLocalFailure
                )
                .request();

        it("an isChannelOpen read that no RPC provider answers → fatal through the runtime's error funnel: the scheduled task does not swallow it", async function () {
            const result = await observeWithFailingRead("isChannelOpen", false);

            expect(result).to.deep.equal({
                failedReads: 1,
                attemptRetained: true
            });
            await TestSession.expectFirstDetachedError({
                includes: "stubbed chain read failure: isChannelOpen",
                timeoutMs: fixture.getHarness().event.protocolEventTimeoutMs()
            });
        });

        it("classifying an observed opening: a getParticipants read that no RPC provider answers → fatal through the runtime's error funnel", async function () {
            const result = await observeWithFailingRead(
                "getParticipants",
                false
            );

            expect(result).to.deep.equal({
                failedReads: 1,
                attemptRetained: true
            });
            await TestSession.expectFirstDetachedError({
                includes: "stubbed chain read failure: getParticipants",
                timeoutMs: fixture.getHarness().event.protocolEventTimeoutMs()
            });
        });

        it("classifying an observed opening: an internal getParticipants failure → fatal through the runtime's error funnel, the attempt is kept", async function () {
            const result = await observeWithFailingRead(
                "getParticipants",
                true
            );

            expect(result).to.deep.equal({
                failedReads: 1,
                attemptRetained: true
            });
            await TestSession.expectFirstDetachedError({
                includes: "stubbed local read failure: getParticipants",
                timeoutMs: fixture.getHarness().event.protocolEventTimeoutMs()
            });
        });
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
