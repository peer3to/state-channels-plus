import {
    abstain,
    reject,
    suspect,
    type SyncResult,
    SyncVerdict
} from "./syncVerdict";
import { isRevert } from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import { StateSnapshot } from "@/models";
import type P2PManager from "@/P2PManager";
import { getSurvivingCommitments } from "@/stateManager/eventSync/EventSyncService";
import { DisputeWindowReduction, SyncPayload } from "@/types";
import type { KillPeriod } from "@/types/disputes";
import { ChannelId, ForkId } from "@/types/types";
import { Codec, convertEthersValue, hash, Logger, Type } from "@/utils";
import { errorMessage } from "@/utils/errorMessage";
import type { DisputeWindowStructOutput } from "@typechain-types/contracts/V1/StateChannelManagerInterface";
import { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { type BytesLike, ZeroHash } from "ethers";

/** What the chain's reduction of a served window found at the call's block. */
enum ReduceSimulation {
    /** the call committed the reduction: the chain validated the input */
    Committed = "committed",
    /** already reduced to the claimed fork */
    Final = "final",
    /** no such window */
    Missing = "missing"
}

/** The chain's view of one served window's fork. */
type ServedWindowView = {
    /** the chain's window (an empty one when absent) */
    window: DisputeWindowStructOutput;
    /** whether its reduction is final on chain */
    isFinal: boolean;
    /** its kill period: an ended one's committed disputes are past their audit */
    killPeriod: KillPeriod;
};

/**
 * What a sync is judged against, read in one call at the chain head: the
 * channel's snapshot and, for each served window and the payload's latest
 * fork, the dispute window. A snapshot post between two reads cannot clear
 * a window the other read found.
 */
export type SyncChainView = {
    /** from a plain value: its struct crosses the runtime bridge */
    onChainSnapshot: StateSnapshot;
    /**
     * the kill period of the payload genesis's origin window: a successor
     * fork's genesis timestamp is its end, final once the chain says expired
     */
    originKillPeriod: KillPeriod;
    /** each served window's fork, in served order */
    served: ServedWindowView[];
    /** the chain's window of the payload's latest fork (an empty one when absent) */
    latestWindow: DisputeWindowStructOutput;
    /** the kill period of that window: its end is the genesis time of the fork it reduces to */
    latestKillPeriod: KillPeriod;
};

/** Where the served dispute windows lead from the on-chain fork. */
type WindowLineage = {
    /** the fork the last served window reduces to, else the on-chain fork */
    forkId: ForkId;
    /** the served windows the chain already adopted: a prefix that ends at the on-chain fork */
    adoptedWindowCount: number;
    /** the unresolved windows whose reduce input this sync's own reduction checked */
    selfReducedForkIds: Set<ForkId>;
    /**
     * the served windows whose reduction is final on chain (adopted, or
     * followed by the chain's result): their reduced forks reached the
     * cleanup boundary
     */
    finalForkIds: Set<ForkId>;
};

/** A verified lineage carries its windows. */
type WindowLineageResult = SyncResult & { lineage?: WindowLineage };

/**
 * Follows a sync payload's dispute windows on chain, from the on-chain
 * fork to the payload's latest fork. A window final on chain is followed
 * by its chain result; an unresolved window by a simulated reduction of
 * its served reduce input. A dispute window on the lineage is history:
 * every role follows it the same way (the latest fork's own dispute is the
 * verifier's).
 */
export default class SyncWindowLineage {
    constructor(
        private readonly p2pManager: P2PManager,
        private readonly logger: Logger
    ) {}

    /**
     * The chain view `syncPayload` of `channelId` is judged against, read
     * at the chain head in one call (`SyncChainView`).
     */
    public async readChainView(
        channelId: ChannelId,
        syncPayload: SyncPayload
    ): Promise<SyncChainView> {
        const stateManager = this.p2pManager.stateManager;
        const contract = stateManager.stateChannelManagerContract;
        const forkIds = syncPayload.disputeWindows.map(
            (disputeWindow) => disputeWindow.forkId as ForkId
        );
        const latestForkId = syncPayload.latestForkGenesisSnapshot
            .forkId as ForkId;
        const originForkId = syncPayload.latestForkGenesisSnapshot.snapshotData
            .originForkId as ForkId;
        const encodeKillPeriod = (forkId: ForkId) =>
            contract.interface.encodeFunctionData("isKillPeriodExpired", [
                channelId,
                forkId
            ]);
        const decodeKillPeriod = (result: BytesLike): KillPeriod => {
            const [windowExists, isExpired, killPeriodEnd] =
                contract.interface.decodeFunctionResult(
                    "isKillPeriodExpired",
                    result
                );
            return { windowExists, isExpired, killPeriodEnd };
        };
        const [
            snapshotResult,
            windowsResult,
            originResult,
            latestResult,
            ...servedResults
        ] = await contract.multicall.staticCall([
            contract.interface.encodeFunctionData("getStateSnapshot", [
                channelId
            ]),
            contract.interface.encodeFunctionData("getDisputeWindows", [
                channelId,
                [...forkIds, latestForkId]
            ]),
            encodeKillPeriod(originForkId),
            encodeKillPeriod(latestForkId),
            ...forkIds.flatMap((forkId) => [
                contract.interface.encodeFunctionData(
                    "isReduceChallengePeriodExpired",
                    [channelId, forkId]
                ),
                encodeKillPeriod(forkId)
            ])
        ]);
        const [snapshot] = contract.interface.decodeFunctionResult(
            "getStateSnapshot",
            snapshotResult
        );
        // one window per requested fork, in request order
        const [windows] = contract.interface.decodeFunctionResult(
            "getDisputeWindows",
            windowsResult
        );
        return {
            onChainSnapshot: StateSnapshot.from(convertEthersValue(snapshot)),
            originKillPeriod: decodeKillPeriod(originResult),
            served: forkIds.map((_, index) => {
                const [isFinal] = contract.interface.decodeFunctionResult(
                    "isReduceChallengePeriodExpired",
                    servedResults[2 * index]
                );
                return {
                    window: windows[index],
                    isFinal,
                    killPeriod: decodeKillPeriod(servedResults[2 * index + 1])
                };
            }),
            latestWindow: windows[forkIds.length],
            latestKillPeriod: decodeKillPeriod(latestResult)
        };
    }

    /**
     * Follows the windows of `syncPayload` from `peerAddress`, starting at
     * the on-chain fork of `chainView`.
     * - `Verified`: the lineage, for the genesis and outbound checks.
     * - `Rejected`: the responder's fault, also a served dispute the window
     *   does not commit (a killed dispute is committed: it is only left out
     *   of the reduction's input).
     * - `Abstained`: a window the chain has not reduced yet.
     * A throw is an internal failure, no verdict on the peer.
     */
    public async follow(
        peerAddress: string,
        channelId: ChannelId,
        syncPayload: SyncPayload,
        chainView: SyncChainView
    ): Promise<WindowLineageResult> {
        const { served } = chainView;
        const stateManager = this.p2pManager.stateManager;
        let currentForkId = chainView.onChainSnapshot.forkID;

        // A responder whose local snapshot lags the chain serves windows the chain
        // already adopted. Skip that obsolete prefix only while it leads,
        // window by window, to the on-chain fork: each window final on chain
        // with the served result, or cleared (a snapshot post on a later fork
        // deletes every window it passed). A cleared window authenticates
        // nothing: its fork reached its cleanup boundary only when this node
        // holds it (a fork this node left), never on the peer's word
        let adoptedWindowCount = 0;
        const prefixFinalForkIds: ForkId[] = [];
        for (const [index, dw] of syncPayload.disputeWindows.entries()) {
            const { window: onChainWindow, isFinal } = served[index];
            const isCleared = onChainWindow.evidence.creationTimestamp == 0n;
            const isFinalOnChain =
                isCleared ||
                (isFinal &&
                    onChainWindow.reducedResult.forkId === dw.reducedForkId);
            const linksToPrevious =
                index === 0 ||
                dw.forkId ===
                    syncPayload.disputeWindows[index - 1].reducedForkId;
            if (
                dw.forkId === currentForkId ||
                !isFinalOnChain ||
                !linksToPrevious
            )
                break;
            const forkId = String(dw.forkId) as ForkId;
            if (!isCleared || stateManager.stateProof.holdsFork(forkId))
                prefixFinalForkIds.push(forkId);
            if (dw.reducedForkId === currentForkId) {
                adoptedWindowCount = index + 1;
                break;
            }
        }

        let notReducedCount = 0;
        const selfReducedForkIds = new Set<ForkId>();
        const finalForkIds = new Set<ForkId>(
            adoptedWindowCount > 0 ? prefixFinalForkIds : []
        );
        for (
            let index = adoptedWindowCount;
            index < syncPayload.disputeWindows.length;
            index++
        ) {
            const dw = syncPayload.disputeWindows[index];
            // each window must reduce the fork reached so far, starting at the on-chain fork
            if (dw.forkId !== currentForkId)
                return reject("dispute window not linked");
            // 2.2) the window must exist on chain
            const {
                window: onChainDw,
                isFinal,
                killPeriod: { isExpired: isKillPeriodEnded }
            } = served[index];
            if (onChainDw.evidence.creationTimestamp == 0n)
                return reject("dispute window not on chain");
            // a window carries zero or one reduce input
            if (dw.reduction.length > 1)
                return reject("more than one reduce input in a window");
            const [reduction] = dw.reduction;

            // 2.5) a reduction final on chain is authoritative: follow its
            // result, no reduce input is needed; every served dispute must
            // still be one the window commits
            if (isFinal) {
                if (onChainDw.reducedResult.forkId != dw.reducedForkId)
                    return reject("reduced fork mismatch");
                if (
                    reduction &&
                    !this.findReducedDisputes(reduction, onChainDw)
                )
                    return reject("served dispute not committed on chain");
                finalForkIds.add(String(dw.forkId) as ForkId);
                currentForkId = dw.reducedForkId;
                continue;
            }
            // 2.3) an unresolved window carries its reduce input: run the
            // chain's reduction on it. Every served dispute must be one the
            // window commits, a killed one included: nothing uncommitted is
            // decoded, audited or simulated
            if (!reduction)
                return reject("unresolved window without its reduce input");
            const reducedDisputes = this.findReducedDisputes(
                reduction,
                onChainDw
            );
            if (!reducedDisputes)
                return reject("served dispute not committed on chain");
            // a reduction needs at least one dispute
            if (reduction.disputeConfirmations.length === 0)
                return reject("reduce input without disputes");
            // with no surviving served dispute the chain's reduction of
            // this input reverts
            if (reducedDisputes.length === 0)
                return this.judgeRevertedReduction(isKillPeriodEnded);
            // the served window's disputes and reduce input are the
            // peer's: undecodable bytes or a reverting reduction reject it
            let disputes: DisputeStruct[];
            try {
                disputes = reducedDisputes.map((encodedDispute) =>
                    Codec.decode(encodedDispute, Type.Dispute)
                );
            } catch {
                return reject("dispute undecodable");
            }
            // the chain's reduce picks its window from the disputes, not from dw
            if (
                !disputes.every(
                    (dispute) =>
                        dispute.input.channelId === channelId &&
                        dispute.input.forkId === dw.forkId
                )
            )
                return reject("dispute window mismatch");
            // a genesis-case window: every committed dispute signed the full
            // genesis hash, timestamp included; trusted once the chain's kill
            // period ended (a local clock ahead of the chain is no proof)
            const windowSnapshot = StateSnapshot.from(
                reduction.latestStateSnapshot
            );
            if (windowSnapshot.isGenesis) {
                if (!isKillPeriodEnded) return abstain();
                if (
                    !disputes.every(
                        (dispute) =>
                            dispute.input.latestStateSnapshotHash ===
                            windowSnapshot.hash
                    )
                )
                    return reject("window genesis timestamp mismatch");
            }
            // the reduced latest block commits the window's snapshot (block zero: its genesis, with
            // its timestamp), which the reduction checks
            let simulation: ReduceSimulation;
            try {
                simulation = await this.simulateReduceAndFinalize(
                    disputes,
                    dw.reducedForkId,
                    reduction
                );
            } catch (e) {
                // only the chain's revert judges the served reduction;
                // any other failure is this node's, no verdict on the peer
                if (!isRevert(e)) throw e;
                this.logger.debug("served reduction reverts", {
                    peerAddress,
                    error: errorMessage(e)
                });
                return this.judgeRevertedReduction(isKillPeriodEnded);
            }
            // the window went away since the chain view was read: no link
            if (simulation === ReduceSimulation.Missing) return abstain();
            // 2.4) at most one unresolved window (one final at the call's
            // block is not unresolved)
            if (simulation !== ReduceSimulation.Final && ++notReducedCount > 1)
                return reject("more than one unreduced window");
            // on a window reduced at the call's block the call checks only
            // the claimed fork: its reduce input stays unchecked; a
            // reduction that became final meanwhile is followed as final
            if (simulation === ReduceSimulation.Committed)
                selfReducedForkIds.add(String(dw.forkId) as ForkId);
            if (simulation === ReduceSimulation.Final)
                finalForkIds.add(String(dw.forkId) as ForkId);
            currentForkId = dw.reducedForkId;
        }
        return {
            verdict: SyncVerdict.Verified,
            lineage: {
                forkId: currentForkId,
                adoptedWindowCount,
                selfReducedForkIds,
                finalForkIds
            }
        };
    }

    // ====================================
    // PRIVATE
    // ====================================

    /**
     * The served disputes of `reduction` the window's reduction takes (its
     * surviving commitments: a killed one is ignored), in served order;
     * undefined at the first served dispute `window` does not commit (a
     * killed one is committed). Each dispute is hashed once.
     */
    private findReducedDisputes(
        reduction: DisputeWindowReduction,
        window: DisputeWindowStructOutput
    ): BytesLike[] | undefined {
        const { disputeCommitments } = window.evidence;
        const surviving = getSurvivingCommitments(window);
        const reducedDisputes: BytesLike[] = [];
        for (const { signedDispute } of reduction.disputeConfirmations) {
            const commitment = hash(signedDispute.encodedDispute);
            if (!disputeCommitments.includes(commitment)) return undefined;
            if (surviving.includes(commitment))
                reducedDisputes.push(signedDispute.encodedDispute);
        }
        return reducedDisputes;
    }

    /**
     * The verdict on a served reduction the chain reverts. The chain does
     * not commit an unreduced window while its kill period is open: no
     * verdict, the chain's reduction judges the claim. Past the kill period
     * the served input may be bad: the peer is suspected.
     */
    private judgeRevertedReduction(isKillPeriodEnded: boolean): SyncResult {
        return isKillPeriodEnded
            ? suspect("served reduction reverts")
            : abstain();
    }

    /**
     * Run the chain's `reduceAndFinalize` on a window's reduce input as an
     * `eth_call`, expecting `reducedForkId`, with the window read
     * at the same block before it. `Committed` only when the
     * call commits the window's reduction: the window exists, is not
     * reduced, and the call does not revert, so the chain validated the
     * inputs. A window already reduced to the expected fork is `Final` (a
     * reduction is final in its own block; the call checks only the claim);
     * a window that does not exist is `Missing`. A revert throws the chain's error.
     * The window is the one `disputes[0]` names, so a caller must check
     * that the disputes name the window it means to reduce.
     */
    private async simulateReduceAndFinalize(
        disputes: DisputeStruct[],
        reducedForkId: ForkId,
        reduction: DisputeWindowReduction
    ): Promise<ReduceSimulation> {
        const stateManager = this.p2pManager.stateManager;
        const contract = stateManager.stateChannelManagerContract;
        const { channelId, forkId } = disputes[0].input;
        // one call: the window read and the reduction see the
        // same block, and read the window the reduction picks
        const [encodedWindows] = await contract.multicall.staticCall([
            contract.interface.encodeFunctionData("getDisputeWindows", [
                channelId,
                [forkId]
            ]),
            stateManager.reductionManager.buildReduceAndFinalizeCalldata(
                disputes,
                reduction.latestStateSnapshot,
                reduction.latestEncodedStateMachineState,
                reduction.inboundMessageBlocksAppliedInReduce,
                reducedForkId
            )
        ]);
        const [[windowBefore]] = contract.interface.decodeFunctionResult(
            "getDisputeWindows",
            encodedWindows
        );
        if (windowBefore.evidence.creationTimestamp == 0n)
            return ReduceSimulation.Missing;
        return windowBefore.reducedResult.forkId === ZeroHash
            ? ReduceSimulation.Committed
            : ReduceSimulation.Final;
    }
}
