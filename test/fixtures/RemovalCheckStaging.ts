// @spec-test-coverage-ignore: staging for the removal check of a peer that was away, exercised by explicit declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";

/**
 * The removal check (`LeaveChannelService.dropIfRemovedWhileAway`) of peer 0
 * of a live three-peer channel runs once, queued as the service queues it.
 * The snapshot lists no one and the peer never installed it. `failure`
 * fails its signer-on-chain read once (`failNextSignerOnChainReads`):
 * "chainRead" gets no answer from any RPC provider, "refusal" is a refusal
 * of the chain access, which is no read failure. `guard` first gives the
 * peer an exit, ends its membership, or starts a join. Returns the
 * signer-on-chain answers and the membership drops the check made, and the
 * status after it.
 */
export async function runRemovalCheck(
    h: MathPeerTestHarness,
    options: {
        failure?: "chainRead" | "refusal";
        guard?: "exit" | "left" | "join";
    } = {}
) {
    await h.lifecycle.start(3, 0);
    const peer = h.getPeer(0);
    const stub = h.control(peer).stub;
    await stub.recordMembershipEndChecks().request();
    if (options.failure)
        await stub
            .failNextSignerOnChainReads(1, options.failure === "refusal")
            .request();
    const status = await h.execOnHost(
        peer,
        async (sm, args) => {
            const service = sm.leaveChannelService;
            const emptyBalance = { amount: 0n, data: "0x" };
            const snapshot = {
                forkId: sm.forkId,
                blockHeight: 0n,
                timestamp: 1n,
                snapshotData: {
                    originForkId: sm.forkId,
                    stateMachineStateHash: sm.forkId,
                    participants: [],
                    latestInboundMessageBlockHash: sm.forkId,
                    latestInboundMessageBlockHeight: 0n,
                    latestOutboundMessageBlockHash: sm.forkId,
                    latestOutboundMessageBlockHeight: 0n,
                    totalDeposits: emptyBalance,
                    totalWithdrawals: emptyBalance
                }
            };
            if (args.guard === "exit")
                Reflect.apply(Reflect.get(service, "startExit"), service, []);
            if (args.guard === "left") sm.membershipService.dropMembership();
            if (args.guard === "join")
                sm.storage.forceJoin.startJoin(0, Date.now());
            const dropIfRemovedWhileAway = Reflect.get(
                service,
                "dropIfRemovedWhileAway"
            );
            Reflect.apply(Reflect.get(service, "enqueue"), service, [
                () => Reflect.apply(dropIfRemovedWhileAway, service, [snapshot])
            ]);
            // a failed check ends the queue; its report is the fatal one
            await Reflect.get(service, "checks").catch(() => {});
            return sm.status;
        },
        { guard: options.guard }
    );
    return {
        ...(await stub.getMembershipEndChecks().request()),
        status
    };
}
