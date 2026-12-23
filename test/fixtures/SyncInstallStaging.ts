// @spec-test-coverage-ignore: sync install staging exercised by explicit SpectateService declarations
import { disposeAndRelease } from "./DisposeCutOffStaging";
import { stageSpectatorBehindUnfinalizedTail } from "./SyncReplayBaseStaging";
import type { ForkId } from "@/types/types";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import {
    proofHeights,
    servedPayload,
    syncFromResponder
} from "@test/fixtures/MilestoneSyncStaging";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** What an install changes on `peer`: VM, latest state, head, fork, status. */
async function installState(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId
) {
    const query = h.control(peer).query;
    return {
        vmState: await h.execOnHost(peer, (sm) =>
            sm.diamondStateMachine.getState()
        ),
        stateHash: await query.getLatestStateMachineStateHash(forkId).request(),
        latestHeight: await query.getLatestBlockHeight(forkId).request(),
        forkId: await query.getForkId().request(),
        status: await query.getStatus().request()
    };
}

/**
 * The spectator stands one height below the served base. Its sync passes
 * its dry run, then the install is held at its entry, before the VM write;
 * released, the held install commits and the sync reaches the tip.
 */
export async function assertHeldSyncInstallCommits(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, responder, tip } =
        await stageSpectatorBehindUnfinalizedTail(h, {
            finalBlocksWhileCutOff: 1
        });
    const payload = await servedPayload(h, responder, forkId);
    const baseHeight = proofHeights(payload).at(-1)![0];
    // premise - the requester stands one below the base, so it installs
    expect((await installState(h, spectator, forkId)).latestHeight).to.equal(
        baseHeight - 1
    );
    const control = h.control(spectator);
    await control.stub.holdSyncInstall().request();
    try {
        const sync = syncFromResponder(h, spectator, responder, forkId, tip);
        await waitFor(
            async () =>
                (await control.stub.getSyncInstallEntered().request()) === 1
        );
        await control.stub.releaseSyncInstall().request();
        expect(await sync).to.deep.equal({
            synced: true,
            rejections: [],
            blacklisted: false,
            latestHeight: tip
        });
    } finally {
        await control.stub.releaseSyncInstall().request();
    }
}

/**
 * The spectator's sync is held at its install entry when its runtime is
 * disposed; the install is released after the cut. Nothing the released
 * install does reaches the responder or any other peer, and the disposal is
 * not held by the sync (see `disposeAndRelease`).
 */
export async function assertDisposalDuringSyncInstall(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, responder, tip } =
        await stageSpectatorBehindUnfinalizedTail(h, {
            finalBlocksWhileCutOff: 1
        });
    const stub = h.control(spectator).stub;
    await stub.holdSyncInstall().request();
    // the released install runs on in the disposed runtime; its outcome
    // is nobody's
    await h.execOnHost(
        spectator,
        (sm, args) => {
            void sm.p2pManager.localRpc.spectateService
                .requestSync(
                    args.responder,
                    sm.channelId,
                    args.forkId,
                    args.tip
                )
                .catch(() => undefined);
            return true;
        },
        { responder: responder.address, forkId, tip }
    );
    await waitFor(
        async () => (await stub.getSyncInstallEntered().request()) === 1
    );
    await disposeAndRelease(h, spectator, () =>
        stub.releaseSyncInstall().request()
    );
}

/**
 * A read the spectator's install makes after its VM write fails. The VM is
 * restored to the pre-install state, the fork and the stored state are
 * unchanged, and the sync rejects with that error with no verdict on the
 * responder.
 */
export async function assertInstallReadFailureRestoresVm(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, responder, tip } =
        await stageSpectatorBehindUnfinalizedTail(h, {
            finalBlocksWhileCutOff: 1
        });
    const before = await installState(h, spectator, forkId);
    const failure = "Injected install read failure";
    const { error, vmWrites } = await h.execOnHost(
        spectator,
        async (sm, args) => {
            const application = sm.stateApplicationService;
            const install = application.installLatestState;
            const vm = sm.diamondStateMachine;
            const setState = vm.setState;
            const vmWrites: string[] = [];
            vm.setState = (serializedState) => {
                vmWrites.push(String(serializedState));
                return setState.call(vm, serializedState);
            };
            const getNextToWrite = vm.getNextToWrite;
            application.installLatestState = (forkInstall) => {
                vm.getNextToWrite = () =>
                    Promise.reject(new Error(args.failure));
                return install.call(application, forkInstall);
            };
            try {
                const error = await sm.p2pManager.localRpc.spectateService
                    .requestSync(
                        args.responder,
                        sm.channelId,
                        args.forkId,
                        args.tip
                    )
                    .then(
                        () => null,
                        (thrown: unknown) =>
                            thrown instanceof Error ? thrown.message : "?"
                    );
                return { error, vmWrites };
            } finally {
                application.installLatestState = install;
                vm.getNextToWrite = getNextToWrite;
                vm.setState = setState;
            }
        },
        { responder: responder.address, forkId, tip, failure }
    );
    expect(error).to.equal(failure);
    // premise - the install wrote the synced state before its read failed
    expect(vmWrites).to.have.length(2);
    expect(vmWrites[0]).to.not.equal(before.vmState);
    expect(vmWrites[1]).to.equal(before.vmState);
    expect(await installState(h, spectator, forkId)).to.deep.equal(before);
    expect(
        await h
            .control(spectator)
            .query.isBlacklisted(responder.address)
            .request()
    ).to.equal(false);
}
