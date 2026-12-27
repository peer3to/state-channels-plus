// @spec-test-coverage-ignore: pinned sync staging exercised by explicit component and E2E declarations
import { Block } from "@/models";
import StateSnapshot from "@/models/StateSnapshot";
import type { P2pRuntimeHostRoot } from "@/rpc/internal/roots/P2pRuntimeHostRoot";
import {
    type SyncResult,
    SyncVerdict
} from "@/rpc/network/services/spectate/syncVerdict";
import { BlockOrigin } from "@/storage/QueueStorage";
import { type SyncPayload } from "@/types";
import { BlockConfirmationEthersType } from "@/types/ethers";
import type { ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import * as factory from "@test/factory";
import type { HarnessControlRpc } from "@test/fixtures/customRpc/harnessControl/HarnessControlRpc";
import { INITIAL_SYNC_DEADLINE_TASK } from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import { postWindowClearingSnapshot } from "@test/fixtures/DisputeWindowGateStaging";
import { holdWindowJudgement } from "@test/fixtures/DisputeWindowInboundSyncStaging";
import {
    committedDisputeLogs,
    killedDisputeLogs
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { killStoredDisputeOnHost } from "@test/fixtures/ReplayGasLimitStaging";
import { servedSyncPayload } from "@test/fixtures/SpectateResponseFixture";
import type { TestPeer } from "@test/harness/core/types";
import { waitFor } from "@test/utils/waitFor";
import type { MathStateMachine } from "@typechain-types";
import type { DisputeConfirmationStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { expect } from "chai";
import { ZeroHash } from "ethers";

/**
 * `source` serves the successor of its disputed fork to `observer`.
 *
 * - `"held"`: `source`'s own reduction install is held at its genesis
 *   `setState`; `observer` asks for the old fork. The answer needs nothing
 *   of that install: it is computed from the disputed fork's window while
 *   the install is held.
 * - `"computed"`: `source` has not started its reduction; `observer` asks
 *   for the successor, which `source` serves from the window it computes,
 *   its genesis never installed.
 *
 * Either way `observer` syncs onto the successor and neither side
 * blacklists the other.
 */
export async function assertComputedSuccessorSync(
    h: MathPeerTestHarness,
    mode: "held" | "computed"
): Promise<void> {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork();
    const source = h.getPeer(0);
    const observer = h.getPeer(2);
    const isSuccessorInstalled = async (successor: ForkId) =>
        await h.execOnHost(
            source,
            async (sm, { forkId }) => !!sm.stateProof.getGenesis(forkId),
            { forkId: successor }
        );
    const requestSync = (forkId: ForkId) =>
        h.execOnHost(
            observer,
            async (sm, args) =>
                sm.p2pManager.localRpc.spectateService.requestSync(
                    args.source,
                    sm.channelId,
                    args.forkId
                ),
            { source: source.address, forkId }
        );
    const expectSyncedWithoutBlacklist = async (successor: ForkId) => {
        expect(await h.control(observer).query.getForkId().request()).to.equal(
            successor
        );
        expect(
            await h
                .control(observer)
                .query.isBlacklisted(source.address)
                .request()
        ).to.equal(false);
        expect(
            await h
                .control(source)
                .query.isBlacklisted(observer.address)
                .request()
        ).to.equal(false);
    };

    if (mode === "computed") {
        const successor = await computeSuccessor(h, source, sourceForkId);
        expect(
            await isSuccessorInstalled(successor),
            "premise - the successor's genesis is not installed"
        ).to.equal(false);
        expect(await requestSync(successor)).to.deep.equal({
            verdict: SyncVerdict.Verified,
            provenForkId: successor
        });
        expect(
            await isSuccessorInstalled(successor),
            "served from the computed window, not installed"
        ).to.equal(false);
        await expectSyncedWithoutBlacklist(successor);
        return;
    }

    const hold = await h.rpcStub.holdReductionGenesisApplication(0, {
        outcome: "hold",
        at: "setState"
    });
    try {
        const successor = await holdComputedSuccessor(
            h,
            source,
            sourceForkId,
            hold
        );
        expect(await requestSync(sourceForkId)).to.deep.equal({
            verdict: SyncVerdict.Verified,
            provenForkId: successor
        });
        expect(
            await isSuccessorInstalled(successor),
            "the answer came while the source's install was held"
        ).to.equal(false);
        await expectSyncedWithoutBlacklist(successor);
    } finally {
        await hold.release();
    }
}

/** The successor fork `source` computes for its disputed fork `forkId`. */
async function computeSuccessor(
    h: MathPeerTestHarness,
    source: ReturnType<MathPeerTestHarness["getPeer"]>,
    forkId: ForkId
): Promise<ForkId> {
    return await h.execOnHost(
        source,
        async (sm, args) => {
            const disputes = await sm.agreementManager.getForkDisputes(
                (await sm.eventSyncService.loadSynchronizedWindow(
                    sm.channelId,
                    args.forkId
                ))!.commitments
            );
            return (await sm.reductionManager.computeReduction(
                args.forkId,
                disputes
            ))!.reducedForkId;
        },
        { forkId }
    );
}

/**
 * Start `source`'s reduction of `forkId` with its genesis application held
 * at `setState`, and return the successor fork it computes. The held
 * install keeps the validation mutex until released.
 */
export async function holdComputedSuccessor(
    h: MathPeerTestHarness,
    source: ReturnType<MathPeerTestHarness["getPeer"]>,
    forkId: ForkId,
    hold: { entered: () => Promise<number> }
): Promise<ForkId> {
    const successor = await computeSuccessor(h, source, forkId);
    await h.control(source).stub.startTryReduce(forkId).request();
    await waitFor(async () => (await hold.entered()) === 1);
    return successor;
}

/**
 * The observer syncs onto a successor fork and a read of its install fails
 * after the VM write: the sync throws, and the node is as if the payload
 * had not been received. None of its history is stored, the VM keeps its
 * state, and the fork, its proof and the status stay.
 */
export async function assertFailedSyncInstallPersistsNothing(
    h: MathPeerTestHarness
): Promise<void> {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork();
    const source = h.getPeer(0);
    const observer = h.getPeer(2);
    // the source has not started its reduction: it serves the successor
    // from the window it computes
    const successor = await computeSuccessor(h, source, sourceForkId);
    const outcome = await h.execOnHost(
        observer,
        async (sm, args) => {
            const application = sm.stateApplicationService;
            const machine = sm.diamondStateMachine;
            const install = application.installLatestState;
            const read = machine.getNextToWrite;
            let installing = false;
            application.installLatestState = async (...parameters) => {
                installing = true;
                try {
                    return await install.apply(application, parameters);
                } finally {
                    installing = false;
                }
            };
            machine.getNextToWrite = async () => {
                if (installing)
                    throw new Error("Injected install read failure");
                return await read.call(machine);
            };
            const readHeld = () => ({
                forkId: sm.forkId,
                status: sm.status,
                isFrozen: sm.stateProof.isFrozen(args.forkId),
                tip: sm.stateProof.getTip(args.forkId)?.block.hash,
                isSuccessorHeld: sm.stateProof.hasProof(args.successor)
            });
            const heldBefore = readHeld();
            const stateBefore = String(await machine.getState());
            let threw = "";
            try {
                await sm.p2pManager.localRpc.spectateService.requestSync(
                    args.source,
                    sm.channelId,
                    args.forkId
                );
            } catch (error) {
                threw = String(error);
            } finally {
                application.installLatestState = install;
                machine.getNextToWrite = read;
            }
            return {
                threw,
                isHeldUnchanged:
                    JSON.stringify(readHeld()) === JSON.stringify(heldBefore),
                forkId: sm.forkId,
                vmRestored: String(await machine.getState()) === stateBefore,
                successorGenesisStored:
                    sm.stateProof.getGenesis(args.successor) !== undefined
            };
        },
        {
            source: source.address,
            forkId: sourceForkId,
            successor
        }
    );
    expect(outcome).to.deep.equal({
        threw: "Error: Injected install read failure",
        isHeldUnchanged: true,
        forkId: sourceForkId,
        vmRestored: true,
        successorGenesisStored: false
    });
    expect(
        await h.control(observer).query.isBlacklisted(source.address).request()
    ).to.equal(false);
}

/**
 * The observer, still on the disputed source fork, holds a queued block of
 * the successor, authored after the source served its payload (the block's
 * fork is unknown to the observer), with every arm of the block's queue
 * timeout held. Its fork recovery and both followers' reduction races are
 * held too; `release` lets them go without running them. With
 * `holdWriterCalldataPost`, the writer's calldata post of the block is held
 * as well: a posted block carries an on-chain timestamp, and the observer,
 * next to write, would then not counter-sign it after its sync.
 */
async function queueUnknownSuccessorBlock(
    h: MathPeerTestHarness,
    options: { holdWriterCalldataPost?: boolean } = {}
) {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork();
    const source = h.getPeer(0);
    const followers = [h.getPeer(2), h.getPeer(3)];
    const races = await Promise.all(
        followers.map((peer) => h.rpcStub.holdReductionRace(peer.index))
    );
    const reduce = async (peer: typeof source) => {
        await h.control(peer).stub.startTryReduce(sourceForkId).request();
        await waitFor(
            async () =>
                (await h.control(peer).query.getForkId().request()) !==
                sourceForkId
        );
    };
    await reduce(source);
    const successor = await h.control(source).query.getForkId().request();
    const writerAddress = await h
        .control(source)
        .query.getNextToWrite()
        .request();
    const writer = [source, ...followers].find(
        (peer) => peer.address === writerAddress
    );
    // premise: an honest peer writes the successor's first block
    expect(writer, "successor writer").to.not.be.undefined;
    if (writer !== source) await reduce(writer!);
    // the observer stays on the source fork until its sync
    const observer = followers.find((peer) => peer !== writer)!;
    const recovery = await h.rpcStub.holdScheduledTasks(
        observer.index,
        "BlockQueueManager.runForkRecovery"
    );
    const timeouts = await h.rpcStub.holdScheduledTasks(
        observer.index,
        "BlockQueueManager.queueTimeout"
    );
    const calldataPost = options.holdWriterCalldataPost
        ? await h.rpcStub.holdScheduledTasks(
              writer!.index,
              "maybePostBlockOnChain"
          )
        : undefined;
    const release = async () => {
        await timeouts.release(false);
        await recovery.release(false);
        await calldataPost?.release(false);
        for (const race of races)
            await race.release({ replayEvents: false, keepTasksHeld: true });
    };
    try {
        // served before the block exists: the payload ends at the
        // successor's genesis
        const payload = await fetchServedSyncPayload(
            h,
            observer,
            source,
            sourceForkId
        );
        await h.transition.submit(writer!, (contract) => contract.add(1), {
            waitForTurn: true,
            waitForSync: false
        });
        let blockHash: string | null = null;
        await waitFor(async () => {
            blockHash = await h
                .control(writer!)
                // the successor's first produced block, on its genesis block zero
                .query.getBlockHashAt(successor, 1)
                .request();
            return (
                blockHash !== null &&
                (await h
                    .control(observer)
                    .query.isBlockQueued(blockHash)
                    .request())
            );
        });
        // each copy of the block re-arms its timeout: every arm is held
        await waitFor(async () => (await timeouts.heldCount()) > 0);
        return {
            source,
            writer: writer!,
            observer,
            sourceForkId,
            successor,
            payload,
            blockHash: blockHash!,
            timeouts,
            release
        };
    } catch (error) {
        await release();
        throw error;
    }
}

/** One sync request a source probe made, and its result (null while it runs). */
type SourceProbeRequest = {
    peer: string;
    forkId: string | null;
    height: number | null;
    result: SyncResult | null;
};

/** What the source probes of a queued successor block left at the observer. */
export type ProvenSuccessorBlock = {
    observerForkId: string;
    successor: string;
    blacklisted: string[];
    strikes: number;
    /** each source's request, settled: the block's exact fork and height */
    requests: SourceProbeRequest[];
    sources: string[];
};

/**
 * The observer, still on the disputed source fork, runs the queue timeout of
 * a queued successor block: the block's fork was unknown to it when the
 * block arrived. The timeout asks the block's senders to prove that fork;
 * each serves the successor itself as the latest fork, at the block's
 * height or above. Answers once the block is stored.
 */
export async function proveQueuedSuccessorBlockBySources(
    h: MathPeerTestHarness
): Promise<ProvenSuccessorBlock> {
    const {
        source,
        writer,
        observer,
        successor,
        blockHash,
        timeouts,
        release
    } = await queueUnknownSuccessorBlock(h, { holdWriterCalldataPost: true });
    const query = h.control(observer).query;
    const peers = [source, writer];
    // record-only: every probe request with its result
    await h.execOnHost(observer, (sm) => {
        const spectate = sm.p2pManager.localRpc
            .spectateService as typeof sm.p2pManager.localRpc.spectateService & {
            sourceProbes?: SourceProbeRequest[];
        };
        const requests: SourceProbeRequest[] = [];
        spectate.sourceProbes = requests;
        const requestSync = spectate.requestSync.bind(spectate);
        spectate.requestSync = async (...args) => {
            const request: SourceProbeRequest = {
                peer: String(args[0]),
                forkId: args[2] === undefined ? null : String(args[2]),
                height: args[3] ?? null,
                result: null
            };
            requests.push(request);
            request.result = await requestSync(...args);
            return request.result;
        };
        return true;
    });
    const readProbes = () =>
        h.execOnHost(observer, (sm) => {
            const { sourceProbes } = sm.p2pManager.localRpc
                .spectateService as typeof sm.p2pManager.localRpc.spectateService & {
                sourceProbes?: SourceProbeRequest[];
            };
            return (sourceProbes ?? []).map((request) => ({ ...request }));
        });
    try {
        // the block is queued on the first copy: both senders' copies must be
        // on the entry before its timeout runs
        await waitFor(async () => {
            const retention = await query
                .getQueuedRetention(blockHash)
                .request();
            const senders = new Set(
                retention?.perSource.map(({ source }) =>
                    String(source).toLowerCase()
                ) ?? []
            );
            return peers.every((peer) =>
                senders.has(peer.address.toLowerCase())
            );
        }, h.event.protocolEventTimeoutMs());
        await timeouts.release(true);
        await waitFor(
            async () =>
                (await query.getBlockByHash(blockHash).request()) !== null &&
                (await readProbes()).filter(({ result }) => result !== null)
                    .length === peers.length,
            h.event.protocolEventTimeoutMs()
        );
        const requests = await readProbes();
        const blacklisted: string[] = [];
        let strikes = 0;
        for (const peer of peers) {
            if (await query.isBlacklisted(peer.address).request())
                blacklisted.push(peer.address);
            strikes += await query.getStrikes(peer.address).request();
        }
        const byPeer = (a: { peer: string }, b: { peer: string }) =>
            a.peer < b.peer ? -1 : a.peer > b.peer ? 1 : 0;
        return {
            observerForkId: await query.getForkId().request(),
            successor,
            blacklisted,
            strikes,
            requests: requests.sort(byPeer),
            sources: peers.map((peer) => peer.address).sort()
        };
    } finally {
        await h.execOnHost(observer, (sm) => {
            const spectate = sm.p2pManager.localRpc
                .spectateService as typeof sm.p2pManager.localRpc.spectateService & {
                sourceProbes?: SourceProbeRequest[];
            };
            Reflect.deleteProperty(spectate, "requestSync");
            spectate.sourceProbes = undefined;
            return true;
        });
        await release();
    }
}

/**
 * The observer, still on the disputed source fork, queues a successor block
 * authored after the source served its payload (the block's fork is
 * unknown to it). The observer's sync of that payload is held at its
 * install entry when the block's queue timeout runs. No successor history
 * is visible before the fork swap (the successor is not known stale). After
 * the install the successor is the observer's fork and the block is stored
 * on it; no peer is blacklisted.
 */
export async function assertQueuedSuccessorBlockSurvivesSyncInstall(
    h: MathPeerTestHarness
): Promise<void> {
    const {
        source,
        writer,
        observer,
        sourceForkId,
        successor,
        payload,
        blockHash,
        timeouts,
        release
    } = await queueUnknownSuccessorBlock(h);
    const stub = h.control(observer).stub;
    try {
        await stub.holdSyncInstall().request();
        const sync = applyServedSyncPayload(
            h,
            observer,
            source,
            sourceForkId,
            payload
        );
        await waitFor(
            async () => (await stub.getSyncInstallEntered().request()) === 1
        );
        await timeouts.release(true);
        expect(
            await h.execOnHost(
                observer,
                (sm, args) => ({
                    forkId: sm.forkId,
                    isKnownStale: sm.validationService.isKnownStaleForkLocally(
                        args.successor
                    ),
                    isGenesisHeld:
                        sm.stateProof.getGenesis(args.successor) !== undefined
                }),
                { successor }
            ),
            "no successor history is visible before the fork swap"
        ).to.deep.equal({
            forkId: sourceForkId,
            isKnownStale: false,
            isGenesisHeld: false
        });

        await stub.releaseSyncInstall().request();
        expect((await sync).accepted).to.equal(true);
        await waitFor(
            async () =>
                (await h
                    .control(observer)
                    .query.getBlockByHash(blockHash)
                    .request()) !== null,
            h.event.protocolEventTimeoutMs()
        );
        expect(await h.control(observer).query.getForkId().request()).to.equal(
            successor
        );
        for (const peer of [source, writer])
            expect(
                await h
                    .control(observer)
                    .query.isBlacklisted(peer.address)
                    .request()
            ).to.equal(false);
    } finally {
        await stub.releaseSyncInstall().request();
        await release();
    }
}

/** Height above the source fork's tip at the observer: a block nobody holds. */
const HEIGHT_ABOVE_SOURCE_TIP = 5;

/**
 * The observer, still on the disputed source fork, syncs the successor:
 * the install is held at its entry when the source's block on the source
 * fork reaches the observer's intake (the source fork still its current
 * fork). The install then commits the successor. The block arrived before
 * the observer's fork change, so its sender gets no verdict: the source is
 * neither blacklisted nor struck, and the left fork's queue does not keep
 * the block.
 */
export async function assertSourceForkBlockArrivingDuringSuccessorInstallDroppedSilently(
    h: MathPeerTestHarness
): Promise<void> {
    const { source, observer, sourceForkId, successor, payload, release } =
        await queueUnknownSuccessorBlock(h);
    const control = h.control(observer);
    const tip = await control.query
        .getLatestBlockHeight(sourceForkId)
        .request();
    const encodedBlockConfirmation = await factory.buildAndEncodeBlock(
        source.signer,
        {
            header: {
                channelId: h.channelId,
                forkId: sourceForkId,
                transactionCnt: tip! + HEIGHT_ABOVE_SOURCE_TIP,
                participant: source.address
            }
        }
    );
    const blockHash = Block.fromBlockConfirmation(
        Codec.decode(encodedBlockConfirmation, Type.BlockConfirmation)
    ).hash;
    try {
        await control.stub.holdSyncInstall().request();
        const sync = applyServedSyncPayload(
            h,
            observer,
            source,
            sourceForkId,
            payload
        );
        await waitFor(
            async () =>
                (await control.stub.getSyncInstallEntered().request()) === 1
        );
        // the block reaches the intake while the install is held
        const intake = await h.execOnHost(
            observer,
            async (sm, args, { ethers }) => {
                const block = ethers.AbiCoder.defaultAbiCoder().decode(
                    [args.blockType],
                    args.encodedBlockConfirmation
                )[0];
                const arrivalForkId = sm.forkId;
                const intake = sm.blockQueueManager.ingestBlockConfirmation(
                    block,
                    { origin: args.origin, senderAddress: args.source }
                );
                sm.p2pManager.localRpc.stub.releaseSyncInstall();
                return { arrivalForkId, keepConnection: await intake };
            },
            {
                blockType: BlockConfirmationEthersType,
                encodedBlockConfirmation,
                origin: BlockOrigin.NETWORK as const,
                source: source.address
            }
        );
        expect(
            intake.arrivalForkId,
            "premise - the block arrived before the fork change"
        ).to.equal(sourceForkId);
        expect((await sync).accepted).to.equal(true);
        expect(
            await control.query.getForkId().request(),
            "premise - the install committed the successor"
        ).to.equal(successor);
        expect({
            keepConnection: intake.keepConnection,
            isSourceBlacklisted: await control.query
                .isBlacklisted(source.address)
                .request(),
            sourceStrikes: await control.query
                .getStrikes(source.address)
                .request(),
            isQueued: await control.query.isBlockQueued(blockHash).request()
        }).to.deep.equal({
            keepConnection: true,
            isSourceBlacklisted: false,
            sourceStrikes: 0,
            isQueued: false
        });
    } finally {
        await control.stub.releaseSyncInstall().request();
        await release();
    }
}

/**
 * The source answers a sync of its disputed fork: its finality read finds
 * the window not reduced, and the answer is held before it computes the
 * window. Another participant then reduces the window; the chain holds it
 * final at once, so the source installs the result and its cleanup deletes
 * the fork's proof and audit results, the window's reduce inputs. Released,
 * the answer follows the final result instead of failing on the deleted
 * inputs: the observer syncs onto the successor and neither side
 * blacklists the other.
 */
export async function assertServedWindowTurnedFinalDuringComputation(
    h: MathPeerTestHarness
): Promise<void> {
    const { sourceForkId, maliciousPeerIndex } =
        await h.scenario.stageReducibleDisputedFork();
    const source = h.getPeer(0);
    const observer = h.getPeer(2);
    const reducer = h.peers.find(
        (peer) => ![0, 2, maliciousPeerIndex].includes(peer.index)
    )!;
    const stub = h.control(source).stub;
    const isLeftForkDeleted = () =>
        h.execOnHost(
            source,
            async (sm, args) =>
                sm.reductionManager.isDeletedReducedFork(args.forkId),
            { forkId: sourceForkId }
        );
    await stub.holdServedWindowComputation().request();
    try {
        const sync = h.execOnHost(
            observer,
            async (sm, args) =>
                sm.p2pManager.localRpc.spectateService.requestSync(
                    args.source,
                    sm.channelId,
                    args.forkId,
                    undefined,
                    args.requestTimeoutMs
                ),
            // the hold spans the reduction and the successor's install: the
            // request waits for the held answer as long as the host call
            // does, or its own timeout strikes the source mid-hold
            {
                source: source.address,
                forkId: sourceForkId,
                requestTimeoutMs: h.event.hostExecTimeoutMs()
            },
            { timeoutMs: h.event.hostExecTimeoutMs() }
        );
        await waitFor(
            async () =>
                (await stub.getServedWindowComputationEntered().request()) === 1
        );
        expect(
            await isLeftForkDeleted(),
            "premise - the window's inputs are held when the answer reads its finality"
        ).to.equal(false);
        await h.control(reducer).stub.startTryReduce(sourceForkId).request();
        await waitFor(isLeftForkDeleted, h.event.protocolEventTimeoutMs());
        const successor = await h.control(source).query.getForkId().request();
        expect(
            successor,
            "premise - the source installed the result"
        ).to.not.equal(sourceForkId);

        await stub.releaseServedWindowComputation().request();
        expect((await sync).verdict).to.equal(SyncVerdict.Verified);
        expect(await h.control(observer).query.getForkId().request()).to.equal(
            successor
        );
        expect(
            await h
                .control(observer)
                .query.isBlacklisted(source.address)
                .request()
        ).to.equal(false);
        expect(
            await h
                .control(source)
                .query.isBlacklisted(observer.address)
                .request()
        ).to.equal(false);
    } finally {
        await stub.releaseServedWindowComputation().request();
    }
}

/**
 * `reducer` reduces the disputed fork's window, the chain adopts the
 * successor, and the honest peers post a same-fork snapshot on it, which
 * clears every dispute window of the channel. Returns the successor.
 */
async function clearWindowThroughAdoption(
    h: MathPeerTestHarness,
    staged: {
        sourceForkId: ForkId;
        source: TestPeer;
        reducer: TestPeer;
        honestIndices: number[];
    }
): Promise<string> {
    const { sourceForkId, source, reducer, honestIndices } = staged;
    await h.control(reducer).stub.startTryReduce(sourceForkId).request();
    let successor = sourceForkId as string;
    await waitFor(async () => {
        successor = await h.control(source).query.getForkId().request();
        return successor !== sourceForkId;
    }, h.event.protocolEventTimeoutMs());
    // the chain refuses a same-fork post before it adopted the successor
    await waitFor(
        async () =>
            String(
                (await h.channelManager.getStateSnapshot(h.channelId)).forkId
            ) === successor,
        h.event.protocolEventTimeoutMs()
    );
    await postWindowClearingSnapshot(h, sourceForkId, successor, honestIndices);
    return successor;
}

/**
 * Peer 2 asks peer 0 for the disputed fork while its window is not reduced
 * yet: the answer reads the fork as disputed and is held before its window
 * computation reads the window's commitments. Meanwhile another participant
 * reduces the window, the chain adopts the successor and the honest peers
 * post a same-fork snapshot on it, which clears every dispute window of the
 * channel. Released, the answer finds no commitment for the window and
 * reads the fork's dispute state again. Returns the premises, the sync's
 * result, peer 2's fork, peer 0's fork, and each side's strikes on and
 * blacklist state of the other.
 */
export async function syncAcrossServedWindowClearedDuringComputation(
    h: MathPeerTestHarness
) {
    const { sourceForkId, maliciousPeerIndex } =
        await h.scenario.stageReducibleDisputedFork();
    const source = h.getPeer(0);
    const observer = h.getPeer(2);
    const reducer = h.peers.find(
        (peer) => ![0, 2, maliciousPeerIndex].includes(peer.index)
    )!;
    const honestIndices = h.peers
        .map((peer) => peer.index)
        .filter((index) => index !== maliciousPeerIndex);
    const stub = h.control(source).stub;
    const isWindowOnChain = async () =>
        (await h.query.killPeriod(sourceForkId, source.index)).windowExists;
    await stub.holdServedWindowComputation().request();
    try {
        const sync = h.execOnHost(
            observer,
            async (sm, args) =>
                // open-ended: a request pinned to a fork the chain left
                // meanwhile is answered as one sent after it left
                sm.p2pManager.localRpc.spectateService.requestSync(
                    args.source,
                    sm.channelId,
                    undefined,
                    undefined,
                    args.requestTimeoutMs
                ),
            // the hold spans three chain transactions (the reduction, the
            // successor's adoption, the clearing post): the request waits
            // for the held answer as long as the host call does, or its
            // own two-agreement-window timeout strikes the source mid-hold
            {
                source: source.address,
                requestTimeoutMs: h.event.hostExecTimeoutMs()
            },
            { timeoutMs: h.event.hostExecTimeoutMs() }
        );
        await waitFor(
            async () =>
                (await stub.getServedWindowComputationEntered().request()) === 1
        );
        const isWindowOnChainAtHold = await isWindowOnChain();
        const successor = await clearWindowThroughAdoption(h, {
            sourceForkId,
            source,
            reducer,
            honestIndices
        });
        const isForkDisputedAfterPost = await h.channelManager.isForkDisputed(
            h.channelId,
            sourceForkId
        );

        await stub.releaseServedWindowComputation().request();
        const result = await sync;
        const observerQuery = h.control(observer).query;
        const sourceQuery = h.control(source).query;
        return {
            isWindowOnChainAtHold,
            isWindowOnChainAfterPost: await isWindowOnChain(),
            isForkDisputedAfterPost,
            successor,
            result,
            observerForkId: await observerQuery.getForkId().request(),
            observerStrikesOnSource: await observerQuery
                .getStrikes(source.address)
                .request(),
            isSourceBlacklisted: await observerQuery
                .isBlacklisted(source.address)
                .request(),
            isObserverBlacklisted: await sourceQuery
                .isBlacklisted(observer.address)
                .request()
        };
    } finally {
        await stub.releaseServedWindowComputation().request();
    }
}

/**
 * Peer 2 syncs the disputed fork from peer 0, which serves its unreduced
 * window. Peer 2 read that window on chain and is held before it judges it.
 * Meanwhile the window is reduced, adopted and cleared
 * (`clearWindowThroughAdoption`), so the judgement's own chain call finds no
 * window. Returns the premises, the sync's result, its rejection reasons,
 * and peer 2's strikes on and blacklist state of peer 0.
 */
export async function syncAcrossWindowClearedDuringJudgement(
    h: MathPeerTestHarness
) {
    const { sourceForkId, maliciousPeerIndex } =
        await h.scenario.stageReducibleDisputedFork();
    const source = h.getPeer(0);
    const requester = h.getPeer(2);
    const honestIndices = h.peers
        .map((peer) => peer.index)
        .filter((index) => index !== maliciousPeerIndex);
    const reducer = h.peers.find(
        ({ index }) => ![0, 2, maliciousPeerIndex].includes(index)
    )!;
    const isWindowOnChain = async () =>
        (await h.query.killPeriod(sourceForkId, source.index)).windowExists;
    const { stub, query } = h.control(requester);
    await stub.recordSyncRejections().request();
    const judgement = await holdWindowJudgement(h, requester);
    try {
        const sync = h.execOnHost(
            requester,
            async (sm, args) =>
                sm.p2pManager.localRpc.spectateService.requestSync(
                    args.source,
                    sm.channelId
                ),
            { source: source.address },
            { timeoutMs: h.event.hostExecTimeoutMs() }
        );
        await waitFor(judgement.isEntered, h.event.protocolEventTimeoutMs());
        const isWindowOnChainAtHold = await isWindowOnChain();
        await clearWindowThroughAdoption(h, {
            sourceForkId,
            source,
            reducer,
            honestIndices
        });
        const isWindowOnChainAtRelease = await isWindowOnChain();
        await judgement.release();
        return {
            isWindowOnChainAtHold,
            isWindowOnChainAtRelease,
            result: await sync,
            rejections: await stub.restoreRecordedSyncRejections().request(),
            strikesOnSource: await query.getStrikes(source.address).request(),
            isSourceBlacklisted: await query
                .isBlacklisted(source.address)
                .request()
        };
    } finally {
        await judgement.release();
    }
}

/**
 * A spam dispute on the active fork is killed by its killer, peer 0: the
 * chain keeps the fork's window with its one commitment marked killed, so
 * the fork stays disputed with no surviving dispute. Peer 0 then answers an
 * open-ended sync. Its window reads are recorded, and a read past
 * `windowReadCap` throws so a restarting answer ends. Returns the premises,
 * the answer's rejection and its window reads.
 */
export async function answerSyncOnAllKilledWindow(h: MathPeerTestHarness) {
    const { forkId, killer } = await h.scenario.stageUnkilledSpamDispute();
    await killStoredDisputeOnHost(h, killer.index);
    const [window] = await h.channelManager.getDisputeWindows(h.channelId, [
        forkId
    ]);
    const isForkDisputed = await h.channelManager.isForkDisputed(
        h.channelId,
        forkId
    );
    const answer = await h.execOnHost(
        killer,
        async (sm, args) => {
            const eventSync = sm.eventSyncService;
            const loadWindow = eventSync.loadSynchronizedWindow.bind(eventSync);
            let windowReads = 0;
            eventSync.loadSynchronizedWindow = (channelId, windowForkId) => {
                windowReads++;
                if (windowReads > args.windowReadCap)
                    throw new Error("window read cap reached");
                return loadWindow(channelId, windowForkId);
            };
            let threw = "";
            try {
                await sm.p2pManager.localRpc.spectateService.generateSyncPayload(
                    {
                        channelId: sm.channelId
                    }
                );
            } catch (error) {
                threw = error instanceof Error ? error.message : String(error);
            } finally {
                eventSync.loadSynchronizedWindow = loadWindow;
            }
            return { threw, windowReads };
        },
        { windowReadCap: 3 },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
    return {
        isWindowRetained: window.evidence.creationTimestamp !== 0n,
        isEveryCommitmentKilled:
            window.evidence.isKilled.length > 0 &&
            window.evidence.isKilled.every(Boolean),
        isForkDisputed,
        forkId,
        ...answer
    };
}

/**
 * Peer 2 syncs the active fork from peer 0 before that fork is disputed:
 * the answer passes its checks and its dry run, and the sync is held
 * before its merge. The fork is then disputed and,
 * once another participant reduces it, its reduction is final on chain:
 * peer 2 installs the successor and deletes the disputed fork at its
 * cleanup boundary. Released, the older verified answer is not installed:
 * the sync abstains (no rejection, neither side blacklisted), peer 2 stays on the successor and holds nothing of the
 * deleted fork.
 */
export async function assertDelayedAnswerForDeletedForkNotReinstalled(
    h: MathPeerTestHarness
): Promise<void> {
    let sync: Promise<SyncResult> | undefined;
    let disputedForkId: ForkId | undefined;
    // the peers exist once the staging set the session up
    const source = () => h.getPeer(0);
    const requester = () => h.getPeer(2);
    const control = () => h.control(requester());
    try {
        const { sourceForkId, maliciousPeerIndex } =
            await h.scenario.stageReducibleDisputedFork({
                beforeDispute: async () => {
                    disputedForkId = h.activeForkId!;
                    await control().stub.recordSyncRejections().request();
                    await control().stub.holdSyncAtomicEntry().request();
                    sync = h.execOnHost(
                        requester(),
                        async (sm, args) =>
                            sm.p2pManager.localRpc.spectateService.requestSync(
                                args.source,
                                sm.channelId,
                                args.forkId
                            ),
                        { source: source().address, forkId: disputedForkId },
                        { timeoutMs: h.event.hostExecTimeoutMs() }
                    );
                    await waitFor(
                        async () =>
                            (await control()
                                .stub.getSyncAtomicEntryEntered()
                                .request()) === 1,
                        h.event.protocolEventTimeoutMs()
                    );
                }
            });
        expect(sourceForkId).to.equal(disputedForkId);
        const reducer = h.peers.find(
            (peer) => ![0, 2, maliciousPeerIndex].includes(peer.index)
        )!;
        const isDeletedAtRequester = () =>
            h.execOnHost(
                requester(),
                async (sm, args) =>
                    sm.reductionManager.isDeletedReducedFork(args.forkId),
                { forkId: sourceForkId }
            );
        await h.control(reducer).stub.startTryReduce(sourceForkId).request();
        await waitFor(isDeletedAtRequester, h.event.protocolEventTimeoutMs());
        const successor = await control().query.getForkId().request();
        expect(
            successor,
            "premise - the requester installed the successor"
        ).to.not.equal(sourceForkId);
        expect(
            await control().stub.getSyncPersistenceRecords().request(),
            "premise - the verified answer is still held before its merge"
        ).to.deep.equal([]);

        await control().stub.releaseSyncAtomicEntry().request();
        expect(await sync).to.deep.equal({
            verdict: SyncVerdict.Abstained,
            provenForkId: sourceForkId
        });
        expect(
            await control().stub.getSyncPersistenceRecords().request(),
            "the deleted fork is not installed again"
        ).to.deep.equal([SyncVerdict.Abstained]);
        expect(
            await control().stub.restoreRecordedSyncRejections().request(),
            "no verdict on the responder"
        ).to.deep.equal([]);
        expect(
            await h.execOnHost(
                requester(),
                async (sm, args) => ({
                    forkId: sm.forkId,
                    isHeld: sm.stateProof.holdsFork(args.forkId),
                    hasGenesis:
                        sm.stateProof.getGenesis(args.forkId) !== undefined
                }),
                { forkId: sourceForkId }
            )
        ).to.deep.equal({
            forkId: successor,
            isHeld: false,
            hasGenesis: false
        });
        expect(
            await control().query.isBlacklisted(source().address).request()
        ).to.equal(false);
        expect(
            await h
                .control(source())
                .query.isBlacklisted(requester().address)
                .request()
        ).to.equal(false);
    } finally {
        // the hold exists once the staging reached its dispute
        if (disputedForkId !== undefined) {
            await control().stub.restoreSyncAtomicEntryHold().request();
            await control().stub.restoreRecordedSyncRejections().request();
            await sync?.catch(() => undefined);
        }
    }
}

export async function assertPinnedHeight(
    h: MathPeerTestHarness,
    offset: number
): Promise<void> {
    await h.lifecycle.start(3, 0);
    await h.transition.advanceState({
        count: 3,
        waitForPeers: [0, 1, 2],
        waitForFinalization: true
    });
    const source = h.getPeer(0),
        requester = h.getPeer(2);
    const height = await h.execOnHost(
        source,
        async (sm) => sm.stateProof.getNextBlockHeight(sm.forkId) - 1
    );
    if (offset <= 0) {
        const provedHeight = await h.execOnHost(
            source,
            async (sm, { minimum }) => {
                const payload =
                    await sm.p2pManager.localRpc.spectateService.generateSyncPayload(
                        {
                            channelId: sm.channelId,
                            forkId: sm.forkId,
                            blockHeight: minimum
                        }
                    );
                if (!payload || "isResponderSyncing" in payload)
                    throw new Error("Missing valid pinned proof");
                const latest = sm.agreementManager.getLatestBlockFromStateProof(
                    payload.stateProof
                );
                if (!latest) throw new Error("Missing pinned proof block");
                return Number(latest.height);
            },
            { minimum: height + offset }
        );
        expect(provedHeight).to.equal(height);
    }
    const { verdict } = await h.execOnHost(
        requester,
        async (sm, args) =>
            sm.p2pManager.localRpc.spectateService.requestSync(
                args.source,
                sm.channelId,
                sm.forkId,
                args.height
            ),
        { source: source.address, height: height + offset }
    );
    expect(verdict === SyncVerdict.Verified).to.equal(offset <= 0);
    // The refused request is one strike on the requester's side, not a
    // verdict; the responder still blacklists a requester it cannot serve.
    expect(
        await h.control(requester).query.isBlacklisted(source.address).request()
    ).to.equal(false);
    expect(
        await h.control(requester).query.getStrikes(source.address).request()
    ).to.equal(offset > 0 ? 1 : 0);
    expect(
        await h.control(source).query.isBlacklisted(requester.address).request()
    ).to.equal(offset > 0);
}

// A pinned request sets a minimum; an ahead responder serves its latest proof.
export async function expectSyncPayloadAboveRequestedHeightWhileAhead(
    h: MathPeerTestHarness,
    requestedHeight: number
) {
    await h.lifecycle.start(2, 0, {
        timeConfig: {
            p2pTime: 5,
            agreementTime: 10,
            chainFallbackTime: 2,
            evidenceTime: 10
        }
    });

    // Advance so the responder is finalized well beyond the target.
    await h.transition.advanceState({
        count: 3,
        waitForFinalization: true
    });

    const responder = h.getPeer(0);
    const forkId = h.activeForkId!;

    // The responder is locally ahead of the requested target.
    const responderLatest = await h
        .control(responder)
        .query.getLatestBlockBundle(forkId)
        .request();
    expect(responderLatest).to.not.equal(null);
    expect(responderLatest!.height).to.be.greaterThan(requestedHeight);

    const syncResult = await h
        .control(responder)
        .spectate.generateSyncPayload(h.channelId!, forkId, requestedHeight)
        .request();
    expect(syncResult).to.not.equal(null);
    const syncPayload = Codec.decode(
        syncResult!.encodedSyncPayload,
        Type.SyncPayload
    );

    const latestFinalizedSnapshot =
        syncPayload.milestoneSnapshots.at(-1) ??
        syncPayload.latestForkGenesisSnapshot;
    expect(Number(latestFinalizedSnapshot.blockHeight)).to.equal(
        responderLatest!.height,
        "sync payload must prove the responder's latest height"
    );
}

export async function assertBatchedSyncFinality(h: MathPeerTestHarness) {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork();
    const observer = h.getPeer(2);
    const source = h.getPeer(0);
    const stub = h.control(observer).stub;
    await stub.recordSyncFinalityReads().request();
    try {
        const payload = await fetchServedSyncPayload(
            h,
            observer,
            source,
            sourceForkId
        );
        // Repeat a real proved window to exercise responder-sized input before rejection;
        // the repeat does not continue from the first window's reduced fork.
        payload.disputeWindows.push(payload.disputeWindows[0]);
        const { accepted, rejections } = await applyServedSyncPayload(
            h,
            observer,
            source,
            sourceForkId,
            payload
        );
        expect(accepted).to.equal(false);
        expect(rejections).to.deep.equal(["dispute window not linked"]);
        // both windows in the chain view's one call
        expect(await stub.getSyncFinalityReadWidths().request()).to.deep.equal([
            2
        ]);
    } finally {
        await stub.restoreSyncFinalityReads().request();
    }
}

/**
 * Peer 0 sends peer 1 two sync requests at once, pinned to peer 1's tip
 * height (`same`), or to that height and the one below (`lower`). Both
 * reach peer 1 before it answers either. Each gets its own answer and both
 * succeed. With `failure` peer 1 refuses both: both fail, and the one
 * connection they ran over is struck once. With `lost` peer 1 answers
 * neither and closes that connection: the same outcome.
 */
export async function assertConcurrentPinnedRequests(
    h: MathPeerTestHarness,
    mode: "same" | "lower" | "failure" | "lost"
): Promise<void> {
    await h.lifecycle.start(2, 2);
    const observer = h.getPeer(0);
    const source = h.getPeer(1);
    const block = await h
        .control(source)
        .query.getLatestBlockBundle(h.activeForkId!)
        .request();
    if (!block) throw new Error("Expected a proven block");
    const isFailing = mode === "failure" || mode === "lost";
    const restoreCounter = await h.rpcStub.stubCountSpectateRequests(
        source.index
    );
    await h
        .control(source)
        .stub.holdSpectateResponses(mode === "failure")
        .request();
    const pending = h.execOnHost(
        observer,
        (sm, args) =>
            Promise.all([
                sm.p2pManager.localRpc.spectateService.requestSync(
                    args.source,
                    sm.channelId,
                    sm.forkId,
                    args.first
                ),
                sm.p2pManager.localRpc.spectateService.requestSync(
                    args.source,
                    sm.channelId,
                    sm.forkId,
                    args.second
                )
            ]),
        {
            source: source.address,
            first: block.height,
            second: mode === "lower" ? block.height - 1 : block.height
        }
    );
    try {
        await waitFor(
            async () =>
                (await h
                    .control(source)
                    .stub.getHeldSpectateResponseCount()
                    .request()) === 2
        );
        if (mode === "lost")
            await h
                .control(source)
                .network.blacklistAndDisconnectPeerByAddress(observer.address)
                .request();
        else await h.control(source).stub.releaseSpectateResponses().request();
        expect((await pending).map(({ verdict }) => verdict)).to.deep.equal(
            isFailing
                ? [SyncVerdict.Suspected, SyncVerdict.Suspected]
                : [SyncVerdict.Verified, SyncVerdict.Verified]
        );
        expect(await h.rpcStub.getSpectateRequestCount(source.index)).to.equal(
            2
        );
        expect(
            await h
                .control(observer)
                .query.isBlacklisted(source.address)
                .request()
        ).to.equal(false);
        expect(
            await h.control(observer).query.getStrikes(source.address).request()
        ).to.equal(isFailing ? 1 : 0);
    } finally {
        await h.control(source).stub.releaseSpectateResponses().request();
        await pending;
        await restoreCounter();
    }
}

/**
 * Peer 0's payload for a disputed source fork, altered by `mutate` and applied
 * by peer 2. The on-chain snapshot stays on the source fork. Returns the
 * verdict and the recorded rejection reasons.
 */
export async function applyDisputedSyncPayload(
    h: MathPeerTestHarness,
    mutate: (payload: SyncPayload, sourceForkId: ForkId) => void
) {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork();
    expect(
        StateSnapshot.from(await h.channelManager.getStateSnapshot(h.channelId))
            .forkID
    ).to.equal(sourceForkId);
    return applySyncPayload(h, {
        forkId: sourceForkId,
        mutate: (payload) => {
            expect(payload.disputeWindows.length).to.equal(1);
            expect(payload.disputeWindows[0].forkId).to.equal(sourceForkId);
            mutate(payload, sourceForkId);
        }
    });
}

/** `responder`'s real answer, over the wire, to `requester`'s latest-state request for `forkId`. */
export async function fetchServedSyncPayload(
    h: MathPeerTestHarness,
    requester: TestPeer<
        P2pRuntimeHostRoot<HarnessControlRpc>,
        MathStateMachine
    >,
    responder: TestPeer<
        P2pRuntimeHostRoot<HarnessControlRpc>,
        MathStateMachine
    >,
    forkId: ForkId | undefined
): Promise<SyncPayload> {
    const response = await h.execOnHost(
        requester,
        async (sm, args) =>
            sm.p2pManager.remoteRpc.spectateService
                .onSpectateRequest({
                    channelId: sm.channelId,
                    forkId: args.forkId
                })
                .request(args.source),
        { source: responder.address, forkId }
    );
    return Codec.decode(servedSyncPayload(response), Type.SyncPayload);
}

/** `requester` applies `payload` as `responder`'s answer to that request; returns whether it synced, the whole result and the recorded rejection reasons. */
export async function applyServedSyncPayload(
    h: MathPeerTestHarness,
    requester: TestPeer<
        P2pRuntimeHostRoot<HarnessControlRpc>,
        MathStateMachine
    >,
    responder: TestPeer<
        P2pRuntimeHostRoot<HarnessControlRpc>,
        MathStateMachine
    >,
    forkId: ForkId | undefined,
    payload: SyncPayload
) {
    const stub = h.control(requester).stub;
    await stub.recordSyncRejections().request();
    try {
        const result = await h.execOnHost(
            requester,
            async (sm, args) =>
                sm.p2pManager.localRpc.spectate
                    .spectateAnsweredWith(args.encodedSyncPayload)
                    .requestSync(args.source, sm.channelId, args.forkId),
            {
                source: responder.address,
                forkId,
                encodedSyncPayload: Codec.encode(
                    payload,
                    Type.SyncPayload
                ) as string
            }
        );
        return {
            accepted: result.verdict === SyncVerdict.Verified,
            result,
            rejections: await stub.restoreRecordedSyncRejections().request()
        };
    } finally {
        await stub.restoreRecordedSyncRejections().request();
    }
}

/**
 * Peer 0 serves a payload for the disputed source fork while the chain is
 * still on it; the reduction and its fork adoption then land, and peer 2
 * applies the (optionally altered) payload against the adopted fork.
 */
export async function applySyncPayloadServedBeforeAdoption(
    h: MathPeerTestHarness,
    mutate: (payload: SyncPayload) => void
): Promise<{
    accepted: boolean;
    rejections: string[];
    responderBlacklisted: boolean;
}> {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork();
    let successorForkId: ForkId | undefined;
    return applySyncPayload(h, {
        mutate: (served) => {
            expect(
                served.disputeWindows.map((window) => window.forkId)
            ).to.deep.equal([sourceForkId]);
            successorForkId = served.disputeWindows[0].reducedForkId;
            mutate(served);
        },
        afterServe: async () => {
            await h
                .control(h.getPeer(0))
                .stub.startTryReduce(sourceForkId)
                .request();
            await waitFor(
                async () =>
                    StateSnapshot.from(
                        await h.channelManager.getStateSnapshot(h.channelId)
                    ).forkID === successorForkId,
                h.event.protocolEventTimeoutMs()
            );
        }
    });
}

/**
 * A follower stays on the disputed source fork while the source peer serves
 * the successor. The follower's sync onto the successor is held at its
 * install entry, and a timeout check for the follower's next source-fork
 * height fires in that window: it waits for the install on the state mutex.
 * After the install the source fork is no longer active, so the check
 * stores no timeout and submits nothing.
 */
export async function assertTimeoutCheckWaitsForSyncInstall(
    h: MathPeerTestHarness
): Promise<void> {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork();
    const source = h.getPeer(0);
    const followers = [h.getPeer(2), h.getPeer(3)];
    const races = await Promise.all(
        followers.map((peer) => h.rpcStub.holdReductionRace(peer.index))
    );
    await h.control(source).stub.startTryReduce(sourceForkId).request();
    await waitFor(
        async () =>
            (await h.control(source).query.getForkId().request()) !==
            sourceForkId
    );
    const { height, writer } = await h.execOnHost(followers[0], async (sm) => ({
        height: sm.stateProof.getNextBlockHeight(sm.forkId),
        writer: await sm.diamondStateMachine.getNextToWrite()
    }));
    // the check judges another participant
    const observer = followers.find((peer) => peer.address !== writer)!;
    const recorder = await h.rpcStub.recordDisputeSubmissions(observer.index);
    const stub = h.control(observer).stub;
    try {
        await stub.holdSyncInstall().request();
        const sync = h.execOnHost(
            observer,
            async (sm, args) =>
                sm.p2pManager.localRpc.spectateService.requestSync(
                    args.source,
                    sm.channelId,
                    args.forkId
                ),
            { source: source.address, forkId: sourceForkId }
        );
        await waitFor(
            async () => (await stub.getSyncInstallEntered().request()) === 1
        );
        const waiting = await stub.getStateMutexWaiterCount().request();
        const check = h.execOnHost(
            observer,
            (sm, args) =>
                sm.participantTimeoutService["tryTimeoutParticipant"](
                    args.forkId,
                    args.height,
                    args.writer
                ),
            { forkId: sourceForkId, height, writer },
            { timeoutMs: h.event.hostExecTimeoutMs() }
        );
        // the check waits for the held install on the state mutex
        await waitFor(
            async () =>
                (await stub.getStateMutexWaiterCount().request()) > waiting
        );
        await stub.releaseSyncInstall().request();
        expect((await sync).verdict).to.equal(SyncVerdict.Verified);
        await check;
        expect(
            await h.control(observer).query.getForkId().request()
        ).to.not.equal(sourceForkId);
        expect(await recorder.submissions()).to.deep.equal([]);
        expect(
            await h.control(observer).query.getTimeout(sourceForkId).request()
        ).to.equal(null);
    } finally {
        await stub.releaseSyncInstall().request();
        await recorder.restore();
        for (const race of races)
            await race.release({ replayEvents: false, keepTasksHeld: true });
    }
}

/** Peer 1 opens a valid self-removal dispute on the latest fork; returns once `committedBy` (default peers 0 and 2) committed it. */
export async function openSelfRemovalDispute(
    h: MathPeerTestHarness,
    committedBy = [0, 2]
) {
    await h.control(h.getPeer(1)).dispute.setForceExit(true).request();
    await h.tamper.postTamperedDispute(1, () => {}, { markMalicious: false });
    await h.assert.dispute.committedWait({
        expectedCount: 1,
        peersIndices: committedBy
    });
}

/**
 * Peer 0 serves peer 2 a payload (latest state, or pinned to `forkId`),
 * optionally altered by `mutate`; `afterServe` runs, then peer 2 applies the
 * payload. Returns the served payload, whether it synced, the result, the
 * recorded rejections and whether peer 2 blacklisted peer 0.
 */
export async function applySyncPayload(
    h: MathPeerTestHarness,
    options: {
        forkId?: ForkId;
        mutate?: (payload: SyncPayload) => void;
        afterServe?: () => Promise<void>;
    }
) {
    const observer = h.getPeer(2);
    const source = h.getPeer(0);
    const payload = await fetchServedSyncPayload(
        h,
        observer,
        source,
        options.forkId
    );
    options.mutate?.(payload);
    await options.afterServe?.();
    const verdict = await applyServedSyncPayload(
        h,
        observer,
        source,
        options.forkId,
        payload
    );
    return {
        payload,
        ...verdict,
        responderBlacklisted: await h
            .control(observer)
            .query.isBlacklisted(source.address)
            .request()
    };
}

/**
 * Peers 0-3 hold their own reductions and count incoming sync requests;
 * peer 1 opens a valid self-removal dispute; a fresh joiner starts its
 * initial sync inside the kill period, or after it when
 * `connectAfterKillPeriod`. The window stays unreduced on chain. The
 * joiner's initial-sync deadline never runs, and its disposal is held until
 * `releaseDisposal`, so it is still read after an abort.
 */
export async function connectJoinerOnUnreducedWindow(
    h: MathPeerTestHarness,
    options: { connectAfterKillPeriod: boolean }
) {
    const forkId = h.activeForkId!;
    const participants = h.peers.slice(0, 4);
    const joiner = await h.join.createSpectatorPeer();
    for (const peer of participants) {
        await h.rpcStub.holdReductionRace(peer.index);
        await h.control(peer).stub.stubCountSpectateRequests().request();
    }
    await openSelfRemovalDispute(h);
    if (options.connectAfterKillPeriod)
        await waitFor(
            async () => (await h.query.killPeriod(forkId)).isExpired,
            h.event.protocolEventTimeoutMs() * 2
        );
    await h.rpcStub.recordScheduledTasks(joiner.index, {
        suppressPrefix: INITIAL_SYNC_DEADLINE_TASK
    });
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(joiner.index);
    await h.join.connectSpectator(joiner);
    return {
        joiner,
        releaseDisposal,
        requestCounts: () =>
            Promise.all(
                participants.map((peer) =>
                    h.control(peer).stub.getSpectateRequestCount().request()
                )
            ),
        aborts: () => joiner.eventSpies.onAbort?.callCount ?? 0,
        blacklistedByJoiner: () =>
            Promise.all(
                participants.map((peer) =>
                    h
                        .control(joiner)
                        .query.isBlacklisted(peer.address)
                        .request()
                )
            )
    };
}

/**
 * Peer `reducerIndex` reduces `forkId`'s window on chain, retried until the
 * chain records it: the peer's clock can trail the chain's kill-period end.
 */
export async function reduceWindowOnChain(
    h: MathPeerTestHarness,
    reducerIndex: number,
    forkId: ForkId
) {
    await waitFor(
        async () => {
            if ((await h.query.reducedForkOnChain(forkId)) !== ZeroHash)
                return true;
            await h
                .control(h.getPeer(reducerIndex))
                .stub.startTryReduce(forkId)
                .request();
            return false;
        },
        h.event.protocolEventTimeoutMs(),
        1000
    );
}

/**
 * Four peers; while peer 1's valid self-removal dispute stands, peer 3
 * uploads a dispute without a state proof, which another peer kills. No
 * peer reduces the window. Returns once its kill period is over, with the
 * killed dispute as the chain holds it.
 */
export async function stageWindowWithKilledDispute(
    h: MathPeerTestHarness
): Promise<{
    forkId: ForkId;
    killed: { confirmation: DisputeConfirmationStruct; commitment: string };
}> {
    await h.scenario.preDisputeSetup({ peerCount: 4 });
    const forkId = h.activeForkId!;
    for (const peer of h.peers) {
        await h.rpcStub.holdReductionRace(peer.index);
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    }
    const submitter = h.getPeer(3);
    await h.dispute.suppressDisputeInitiation([submitter.index]);
    await openSelfRemovalDispute(h);
    await h.tamper.postTamperedDispute(submitter.index, (dispute) => {
        dispute.input.stateProof.milestones = [];
    });
    const findKill = async () =>
        (await killedDisputeLogs(h)).find(
            ({ disputer }) => disputer === submitter.address
        );
    await waitFor(
        async () => (await findKill()) !== undefined,
        h.event.protocolEventTimeoutMs()
    );
    const commitment = (await findKill())!.disputeHash;
    // from the chain: a peer reports a dispute's event only once its handler
    // ended, which can be after the kill
    const { confirmation } = (await committedDisputeLogs(h)).find(
        (log) => log.commitment === commitment
    )!;
    await waitFor(
        async () => (await h.query.killPeriod(forkId, 2)).isExpired,
        h.event.protocolEventTimeoutMs() * 2
    );
    return { forkId, killed: { confirmation, commitment } };
}
