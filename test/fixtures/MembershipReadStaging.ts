// @spec-test-coverage-ignore: staging for the chain membership read and join deadlines, exercised by explicit declarations
import type { MembershipRead } from "./customRpc/harnessControl/services/chainReads/ChainReadsService";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import Clock from "@/Clock";

/**
 * Peer 0 reads its channel's chain membership while `fault` fails
 * that read of the provider or the contract once. Returns the error it rejected with, or null.
 */
export async function readMembershipOutcome(
    h: MathPeerTestHarness,
    options: { fault?: MembershipRead } = {}
) {
    const peer = h.getPeer(0);
    const control = h.control(peer);
    if (options.fault)
        await control.chainReads
            .failMembershipReads(options.fault, 1)
            .request();
    try {
        return await h.execOnHost(peer, async (sm) => {
            try {
                await sm.eventSyncService.readChainMembership(sm.channelId);
                return null;
            } catch (error) {
                return error instanceof Error
                    ? {
                          name: error.name,
                          message: error.message,
                          code: Reflect.get(error, "code") as unknown,
                          hasRevertData:
                              typeof Reflect.get(error, "data") === "string"
                      }
                    : null;
            }
        });
    } finally {
        await control.chainReads.restoreMembershipReads().request();
    }
}

/** The chain time `seconds` ahead: a join authorization that ends soon after the join. */
export async function joinDeadlineIn(seconds: number): Promise<bigint> {
    return BigInt((await Clock.getBlockchainTime()).timestamp + seconds);
}
