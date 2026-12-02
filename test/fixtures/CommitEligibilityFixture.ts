// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import { SourceEligibility } from "@/stateManager/membership/MembershipService";
import { Status } from "@/types";
import { Codec, Type } from "@/utils";
import * as factory from "@test/factory";
import { decodeConfirmation } from "@test/fixtures/ProofOwnerStaging";
import { keepFinalPointThrough } from "@test/fixtures/ProofOwnerStaging";
import { readExecutedBlockPoint } from "@test/fixtures/StateApplicationEligibilityFixture";
import { storedProofView } from "@test/fixtures/StoredProofStaging";
import { MathTestSession } from "@test/harness";
import { expect } from "chai";
import { ethers } from "ethers";

export async function assertCommitCachePreserved() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(2, 1, { maxChannelParticipants: 3 });
    const newcomer = ethers.Wallet.createRandom().address;
    // block zero and the state after it, held until the replay below
    const { block, point } = await readExecutedBlockPoint(h, 0, 0);
    await h.transition.insertParticipantOffChain(newcomer, 0n, {
        waitForPeers: [0, 1],
        waitForFinalization: false
    });
    const result = await h
        .control(h.getPeer(0))
        .validation.probeReplayCommitCache(
            newcomer,
            block.encodedBlockConfirmation,
            point.encodedSnapshot,
            point.encodedState
        )
        .request();
    expect(result.before).to.equal(SourceEligibility.ELIGIBLE);
    expect(result.historicalParticipants).not.to.include(newcomer);
    expect(result.after).to.deep.equal(result.before);
    expect(result.heightAfter).to.equal(result.heightBefore);
    expect(result.committed).to.equal(true);
}

/** Peer 0 commits its head block a second time: it is executed, but the stored proof is already past its height. */
export async function assertRefusedAppendAborts() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(3, 3);
    await h.assert.sync.peersInSyncWait();
    // the head and the block below it stay in the tail
    await keepFinalPointThrough(h, 0, 0);
    const peer = h.getPeer(0);
    const control = h.control(peer);
    const head = (await control.query
        .getLatestBlockBundle(h.activeForkId!)
        .request())!;
    const point = (await control.query
        .getExecutedPoint(head.stateSnapshotHash)
        .request())!;
    const before = await storedProofView(h, 0);
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(0);
    await control.stub.observeAdmission({ holdGossip: true }).request();

    const error = await control.validation
        .commitPreparedSnapshot(
            head.encodedBlockConfirmation,
            point.encodedSnapshot,
            point.encodedState
        )
        .request()
        .then(
            () => undefined,
            (reason) => String(reason)
        );

    expect(error).to.include("does not extend the stored proof");
    const observation = await control.stub.getAdmissionObservation().request();
    expect(observation.broadcasts).to.equal(0);
    expect(await h.execOnHost(peer, (sm) => sm.status)).to.equal(Status.OPENED);
    expect(await storedProofView(h, 0)).to.deep.equal(before);
    await releaseDisposal();
}

/** A peer holds, as an audit's side block, a block at the next height that is not the writer's. */
export async function assertReplayedBlockAtNextHeightKeepsCommit() {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(3, 2);
    await h.assert.sync.peersInSyncWait();
    const forkId = h.activeForkId!;
    const writer = await h.query.getNextPeerToWrite();
    const observer = h.peers.find((peer) => peer.index !== writer.index)!;
    const control = h.control(observer);
    const head = (await control.query.getLatestBlockBundle(forkId).request())!;
    const replayed = decodeConfirmation(
        await factory.buildAndEncodeBlock(observer.signer, {
            header: {
                channelId: h.channelId,
                forkId,
                transactionCnt: head.height + 1,
                participant: observer.address
            },
            previousBlockHash: head.hash
        })
    );
    const replayedHash = await control.spectate
        .storeSideBlock(
            Codec.encode(replayed.signedBlock, Type.SignedBlock) as string
        )
        .request();

    await h.transition.advanceState({
        count: 1,
        waitForPeers: h.peers.map((peer) => peer.index),
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait();

    const committed = (await control.query
        .getLatestBlockBundle(forkId)
        .request())!;
    expect(committed.height).to.equal(head.height + 1);
    expect(committed.hash).to.not.equal(replayedHash);
    expect(committed.hash).to.equal(
        (await h.control(writer).query.getLatestBlockBundle(forkId).request())!
            .hash
    );
    const held = await h.execOnHost(
        observer,
        (sm, args) => ({
            isReplayedHeld:
                sm.storage.blocks.getBlock(args.replayedHash) !== undefined
        }),
        { replayedHash }
    );
    expect(held.isReplayedHeld, "premise: the side block is held").to.equal(
        true
    );
}

export async function assertSpectatorCommit(promote: boolean) {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(2, 1, { maxChannelParticipants: 3 });
    const { peer: spectator } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1],
        minimumBlocks: 2,
        maximumBlocks: 20
    });
    await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
    const restore = await h.rpcStub.dropNetworkConfirmations(spectator.index);
    const control = h.control(spectator);
    await control.stub.observeAdmission({ holdGossip: true }).request();
    try {
        const before = await control.query
            .getLatestBlockBundle(h.activeForkId!)
            .request();
        if (promote)
            await h.transition.insertParticipantOffChain(
                spectator.address,
                0n,
                { waitForPeers: [0, 1], waitForFinalization: false }
            );
        else
            await h.transition.increment(1, {
                waitForPeers: [0, 1],
                waitForFinalization: false
            });
        const source = h.getPeer(0);
        const next = await h
            .control(source)
            .query.getLatestBlockBundle(h.activeForkId!)
            .request();
        const snapshot = await h
            .control(source)
            .query.getStateSnapshotStructByHash(next!.stateSnapshotHash)
            .request();
        const { encodedState } = await h.execOnHost(
            source,
            (sm, args) => {
                const snapshot =
                    sm.storage.stateSnapshots.getStateSnapshotByHash(
                        args.snapshotHash
                    )!;
                return {
                    encodedState: String(
                        sm.storage.stateMachineStates.getStateMachineState(
                            snapshot.stateMachineStateHash
                        )
                    )
                };
            },
            { snapshotHash: next!.stateSnapshotHash }
        );
        const result = await control.validation
            .commitPreparedSnapshot(
                next!.encodedBlockConfirmation,
                snapshot!.encodedSnapshot,
                encodedState
            )
            .request();
        expect(result.height).to.equal(before!.height + 1);
        expect(result.hash).to.equal(next!.hash);
        expect(result.snapshotHash).to.equal(next!.stateSnapshotHash);
        expect(result.encodedState).to.equal(encodedState);
        expect(result.callbackCalled).to.equal(true);
        expect(result.signedBySelf).to.equal(promote);
        expect(result.eligibility).to.equal(
            promote ? SourceEligibility.ELIGIBLE : SourceEligibility.ABSENT
        );
        expect(result.status).to.equal(
            promote ? Status.PARTICIPATING : Status.SYNCED
        );
        const observation = await control.stub
            .getAdmissionObservation()
            .request();
        expect(observation.broadcasts).to.equal(promote ? 1 : 0);
    } finally {
        await restore();
        await control.stub.restoreAdmissionObservation().request();
    }
}
