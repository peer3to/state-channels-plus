// @spec-test-coverage-ignore: staging of audits and kills around the end of a kill period, exercised by the DisputeManager and EventHandlerEvidence declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import {
    holdReductions,
    waitPastKillPeriod
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import { killStoredDispute } from "@test/fixtures/StoredDisputeKillStaging";
import { expect } from "chai";

/**
 * An unkilled spam dispute whose kill period is over, on a peer that knows
 * nothing of it any more: its confirmation, its counter and the reduction
 * timer of its fork are dropped. The peer then handles the real
 * DisputeCommitted event. Reductions are held; the peer's lone kills and
 * uploads are recorded. Returns what it sent, stored and scheduled.
 */
export async function handleDisputeEventAfterKillPeriod(
    h: MathPeerTestHarness
) {
    const { killer, forkId } = await h.scenario.stageUnkilledSpamDispute({
        timeConfig: { evidenceTime: 6 },
        beforeDispute: () => holdReductions(h)
    });
    await h.event.settleContractEvents(killer.index);
    const loneKills = await h.rpcStub.recordDisputeFraudProofApplies(
        killer.index
    );
    const uploads = await h.rpcStub.recordDisputeSubmissions(killer.index, {
        forward: true
    });
    const period = await waitPastKillPeriod(h, forkId, killer.index);
    expect(period.isExpired, "premise - the kill period is over").to.equal(
        true
    );
    const observed = await h.execOnHost(
        killer,
        async (sm, args) => {
            const { disputeFraudProofs, disputes } = sm.storage;
            const contract = sm.stateChannelManagerContract;
            const [log] = await contract.queryFilter(
                contract.filters.DisputeCommitted(sm.channelId)
            );
            const [{ dispute }] = disputeFraudProofs.getDisputeFraudProofs();
            disputeFraudProofs.deleteFraudProof(dispute);
            disputes.deleteFork(args.forkId);
            sm.reductionManager["timeouts"].clear();
            await sm.eventHandler.onDisputeCommitted(
                sm.channelId,
                log.args.disputeConfirmation,
                Number(log.args.disputeCreationTimestamp),
                log.args.isFinal,
                Number(log.args.windowCreationTimestamp),
                { blockNumber: log.blockNumber, logIndex: log.index }
            );
            return {
                isFoundInvalid:
                    disputeFraudProofs.getDisputeFraudProofForDispute(
                        dispute
                    ) !== undefined,
                isKept: disputes.hasDispute(args.forkId),
                isReductionScheduled: sm.reductionManager["timeouts"].has(
                    args.forkId
                )
            };
        },
        { forkId },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
    return {
        ...observed,
        loneKills: await loneKills.applies(),
        uploads: await uploads.submissions(),
        slashed: await h.query.onChainSlashedParticipants()
    };
}

/**
 * A spam dispute the chain killed, with its disputer slashed. The killer
 * then kills it again while the window is open. With `hintsMissingSlash`, its
 * stored proof also hints that address, which the chain has not slashed.
 * Returns the kills recorded for the second attempt.
 */
export async function killAgainInsideKillPeriod(
    h: MathPeerTestHarness,
    options: { hintsMissingSlash: boolean }
) {
    const { killer, spammer, forkId } =
        await h.scenario.stageUnkilledSpamDispute({
            beforeDispute: () => holdReductions(h)
        });
    const kill = () =>
        killStoredDispute(h, killer.index, { isOwnDisputeAccepted: true });
    expect((await kill()).rejected).to.equal("");
    const [window] = await h.channelManager.getDisputeWindows(h.channelId, [
        forkId
    ]);
    expect([...window.evidence.isKilled], "premise - killed").to.deep.equal([
        true
    ]);
    if (options.hintsMissingSlash)
        await h.execOnHost(
            killer,
            (sm, args) => {
                const proofs = sm.storage.disputeFraudProofs;
                const [proof] = proofs.getDisputeFraudProofs();
                proofs.deleteFraudProof(proof.dispute);
                proofs.storeFraudProof({
                    ...proof,
                    slashes: [...proof.slashes, args.unslashed]
                });
                return true;
            },
            { unslashed: h.getPeer(2).address }
        );
    const applies = await h.rpcStub.recordDisputeFraudProofApplies(
        killer.index
    );
    const { rejected } = await kill();
    const period = await h.query.killPeriod(forkId, killer.index);
    expect(period.isExpired, "premise - the window is open").to.equal(false);
    return {
        rejected,
        applies: await applies.applies(),
        spammer,
        slashed: await h.query.onChainSlashedParticipants()
    };
}
