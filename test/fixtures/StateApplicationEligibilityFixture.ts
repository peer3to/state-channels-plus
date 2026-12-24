import { buildAndEncodeBlock } from "../factory";
import { SourceEligibility } from "@/stateManager/membership/MembershipService";
import { BlockOrigin } from "@/storage/QueueStorage";
// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { MathTestSession } from "@test/harness";
import type { BlockWorkHold } from "@test/harness/actions/rpcStubActions";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

export async function assertStateApplicationCache(
    mode: "success" | "failed-read" | "failed-chain-read"
) {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(2, 1, { maxChannelParticipants: 3 });
    const observer =
        mode === "failed-chain-read"
            ? (
                  await h.join.addSpectatorAuthoring({
                      authoringPeerIndices: [0, 1],
                      minimumBlocks: 2,
                      maximumBlocks: 20
                  })
              ).peer
            : h.getPeer(0);
    const newcomer =
        mode === "failed-chain-read"
            ? observer.address
            : ethers.Wallet.createRandom().address;
    await holdTipPoint(h, observer.index);
    await h.transition.insertParticipantOffChain(newcomer, 0n, {
        waitForPeers: [...new Set([0, 1, observer.index])],
        // a real newcomer signs its block: a signature that merges between
        // the two observations below would move the final point. A random
        // one never signs, so the block never becomes final
        waitForFinalization: mode === "failed-chain-read"
    });
    const result = await h.execOnHost(
        h.getPeer(observer.index),
        async (sm, args) =>
            sm.withMutex(
                async () => {
                    const {
                        block: historical,
                        model,
                        encodedState
                    } = Reflect.get(sm, "heldTipPoint");
                    Reflect.deleteProperty(sm, "heldTipPoint");
                    const machine = sm.diamondStateMachine;
                    const forkId = sm.forkId;
                    const observe = async () => ({
                        encodedState: String(await machine.getState()),
                        eligibility:
                            sm.membershipService.getCachedSourceEligibility(
                                args.newcomer
                            ),
                        status: sm.status,
                        forkId: sm.forkId,
                        finalHash:
                            sm.stateProof.getFinalPoint(forkId)!.block.hash,
                        heldBlocks: sm.stateProof
                            .getSignedBlocks(forkId)
                            .map((block) => block.hash)
                    });
                    const before = await observe();
                    const read = machine.getNextToWrite.bind(machine);
                    const readChain = sm.membershipService.isSignerOnChain.bind(
                        sm.membershipService
                    );
                    let chainReads = 0;
                    sm.membershipService.isSignerOnChain = async () => {
                        chainReads++;
                        if (args.mode === "failed-chain-read")
                            throw new Error(
                                "Injected chain membership read failure"
                            );
                        return readChain();
                    };
                    let failed = false;
                    machine.getNextToWrite = async () => {
                        const result = await read();
                        if (args.mode === "failed-read")
                            throw new Error(
                                "Injected post-state inspection failure"
                            );
                        return result;
                    };
                    try {
                        // a later point installs as a synced start at its block
                        await sm.stateApplicationService.installLatestState(
                            model.isGenesis
                                ? { genesis: model, finalState: encodedState }
                                : {
                                      genesis:
                                          sm.stateProof.getGenesis(forkId)!,
                                      finalState: encodedState,
                                      synced: {
                                          point: model,
                                          block: historical
                                      }
                                  }
                        );
                    } catch {
                        failed = true;
                    } finally {
                        machine.getNextToWrite = read;
                        sm.membershipService.isSignerOnChain = readChain;
                    }
                    return {
                        before,
                        after: await observe(),
                        failed,
                        chainReads
                    };
                },
                { taskName: "StateApplicationEligibilityFixture" }
            ),
        { newcomer, mode }
    );
    expect(result.before.eligibility).to.equal(SourceEligibility.ELIGIBLE);
    if (mode === "success") {
        expect(result.failed).to.equal(false);
        expect(result.after.eligibility).to.equal(SourceEligibility.ABSENT);
        expect(result.after.encodedState).not.to.equal(
            result.before.encodedState
        );
    } else {
        expect(result.after).to.deep.equal(result.before);
        expect(result.failed).to.equal(true);
        if (mode === "failed-chain-read") expect(result.chainReads).to.equal(1);
    }
}

export async function assertCacheDuringSnapshotPreparation() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(2, 0, { maxChannelParticipants: 4 });
    const retained = ethers.Wallet.createRandom().address;
    const removed = ethers.Wallet.createRandom().address;
    await h.transition.insertParticipantOffChain(retained, 0n, {
        waitForPeers: [0, 1],
        waitForFinalization: false
    });
    // the first produced block: it holds `retained`, not `removed`
    await holdTipPoint(h, 0);
    await h.transition.insertParticipantOffChain(removed, 0n, {
        waitForPeers: [0, 1],
        waitForFinalization: false
    });
    const observer = h.getPeer(0),
        control = h.control(observer);
    await control.stub.observeAdmission().request();
    // intake reads its source's eligibility outside the state mutex; its
    // queue steps take it. The copy is parked at that read, then the
    // preparation takes the mutex, then the read runs during it
    await holdIntakeEligibility(h, observer, retained);
    const encodedBlockConfirmation = await buildAndEncodeBlock(
        observer.signer,
        {
            header: {
                channelId: h.channelId,
                forkId: h.activeForkId!,
                transactionCnt: 50
            }
        }
    );
    const intake = control.transition
        .ingestBlockConfirmation(encodedBlockConfirmation, {
            origin: BlockOrigin.NETWORK,
            senderAddress: retained
        })
        .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
    let hold: BlockWorkHold | undefined;
    let application: Promise<void> | undefined;
    try {
        await waitFor(
            async () => (await readIntakeEligibility(h, observer)).entered
        );
        hold = await h.rpcStub.holdBlockWork(
            observer.index,
            "stateApplicationInspection"
        );
        application = h.execOnHost(observer, (sm) =>
            sm.withMutex(
                async () => {
                    const { block, model, encodedState } = Reflect.get(
                        sm,
                        "heldTipPoint"
                    );
                    Reflect.deleteProperty(sm, "heldTipPoint");
                    // a later point installs as a synced start at its block
                    await sm.stateApplicationService.installLatestState({
                        genesis: sm.stateProof.getGenesis(sm.forkId)!,
                        finalState: encodedState,
                        synced: { point: model, block }
                    });
                },
                { taskName: "heldSnapshotPreparation" }
            )
        );
        await hold.waitUntilEntered();
        expect(
            (await control.query.getSourceEligibility(retained).request()) ===
                SourceEligibility.ELIGIBLE
        ).to.equal(true);
        expect(
            (await control.query.getSourceEligibility(removed).request()) ===
                SourceEligibility.ELIGIBLE
        ).to.equal(true);
        await releaseIntakeEligibility(h, observer);
        let read: IntakeEligibilityRead | undefined;
        await waitFor(async () => {
            read = await readIntakeEligibility(h, observer);
            return read.resolved !== undefined;
        });
        expect(read!.resolved === SourceEligibility.ELIGIBLE).to.equal(true);
        expect(
            (await control.stub.getAdmissionObservation().request()).chainReads
        ).to.equal(0);
        expect(
            (await control.stub.getAdmissionObservation().request())
                .syncRequests
        ).to.equal(0);
        await hold.release();
        await application;
        expect(await intake).to.equal(true);
        expect(
            (await control.query.getSourceEligibility(retained).request()) ===
                SourceEligibility.ELIGIBLE
        ).to.equal(true);
        expect(
            (await control.query.getSourceEligibility(removed).request()) ===
                SourceEligibility.ELIGIBLE
        ).to.equal(false);
    } finally {
        await releaseIntakeEligibility(h, observer);
        await hold?.release();
        await application;
        await intake.catch(() => undefined);
        await h.execOnHost(observer, (sm) =>
            sm.storage.queues.clearFork(sm.forkId)
        );
        await control.stub.restoreAdmissionObservation().request();
    }
}

type HarnessPeer = ReturnType<MathPeerTestHarness["getPeer"]>;

/**
 * Parks the peer's next eligibility read of `source` (the intake's read,
 * outside the state mutex) until `releaseIntakeEligibility`, and records
 * that it was entered and what it resolved.
 */
async function holdIntakeEligibility(
    h: MathPeerTestHarness,
    peer: HarnessPeer,
    source: string
): Promise<void> {
    await h.execOnHost(
        peer,
        (sm, args) => {
            const membership = sm.membershipService;
            const resolve =
                membership.resolveSourceEligibility.bind(membership);
            const gate: {
                entered: boolean;
                resolved?: number;
                release: () => void;
            } = { entered: false, release: () => undefined };
            const released = new Promise<void>((done) => {
                gate.release = done;
            });
            Reflect.set(sm, "heldIntakeEligibility", gate);
            membership.resolveSourceEligibility = async (address) => {
                if (address !== args.source) return resolve(address);
                Reflect.deleteProperty(membership, "resolveSourceEligibility");
                gate.entered = true;
                await released;
                const eligibility = await resolve(address);
                gate.resolved = eligibility;
                return eligibility;
            };
        },
        { source }
    );
}

/** Whether the held intake check started, and what it resolved to. */
type IntakeEligibilityRead = { entered: boolean; resolved?: SourceEligibility };

function readIntakeEligibility(
    h: MathPeerTestHarness,
    peer: HarnessPeer
): Promise<IntakeEligibilityRead> {
    return h.execOnHost(peer, (sm) => {
        const gate = Reflect.get(sm, "heldIntakeEligibility");
        return { entered: gate.entered, resolved: gate.resolved };
    });
}

function releaseIntakeEligibility(
    h: MathPeerTestHarness,
    peer: HarnessPeer
): Promise<void> {
    return h.execOnHost(peer, (sm) => {
        Reflect.get(sm, "heldIntakeEligibility")?.release();
    });
}

export async function assertReductionCache() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(2, 1, { maxChannelParticipants: 3 });
    const newcomer = ethers.Wallet.createRandom().address;
    // the first produced block, before the newcomer
    await holdTipPoint(h, 0);
    await h.transition.insertParticipantOffChain(newcomer, 0n, {
        waitForPeers: [0, 1],
        waitForFinalization: false
    });
    const result = await h.execOnHost(
        h.getPeer(0),
        (sm, args) =>
            sm.withMutex(
                async () => {
                    const { model: snapshot, encodedState } = Reflect.get(
                        sm,
                        "heldTipPoint"
                    );
                    Reflect.deleteProperty(sm, "heldTipPoint");
                    const before =
                        sm.membershipService.getCachedSourceEligibility(
                            args.newcomer
                        );
                    const forkBefore = sm.forkId;
                    await sm.stateApplicationService.installReductionGenesis({
                        genesis: snapshot.constructor.from({
                            ...snapshot.toStruct(),
                            forkId: snapshot.snapshotDataHash,
                            blockHeight: 0
                        }),
                        finalState: encodedState
                    });
                    return {
                        before,
                        after: sm.membershipService.getCachedSourceEligibility(
                            args.newcomer
                        ),
                        forkBefore,
                        forkAfter: sm.forkId,
                        published: !!sm.stateProof.getGenesis(
                            snapshot.snapshotDataHash
                        )
                    };
                },
                { taskName: "reductionCache" }
            ),
        { newcomer }
    );
    expect(result.before).to.equal(SourceEligibility.ELIGIBLE);
    expect(result.after).to.equal(SourceEligibility.ABSENT);
    expect(result.forkAfter).not.to.equal(result.forkBefore);
    expect(result.published).to.equal(true);
}

/**
 * Keeps `peerIndex`'s tip block, its snapshot and its full state on its host
 * (read back as `heldTipPoint`): the peer prunes them once a later block is
 * final.
 */
async function holdTipPoint(
    h: ReturnType<typeof MathTestSession.getHarness>,
    peerIndex: number
): Promise<void> {
    await h.execOnHost(h.getPeer(peerIndex), async (sm) => {
        const {
            block,
            snapshot: model,
            state: encodedState
        } = sm.stateProof.getTip(sm.forkId)!;
        Reflect.set(sm, "heldTipPoint", { block, model, encodedState });
        return true;
    });
}
