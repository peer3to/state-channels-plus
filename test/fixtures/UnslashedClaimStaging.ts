// @spec-test-coverage-ignore: shared upload refusal exercised by the mapped onChainSlashes declarations
import type { Address } from "@/types/types";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { expectDecodedError } from "@test/test_utils/customErrorAssertions";
import { expect } from "chai";

/**
 * Peer 1's dispute lists `claimed`, of which the chain has slashed none: the
 * chain refuses the upload, commits nothing and slashes nobody.
 */
export async function expectUploadRefusedForSlashes(
    h: MathPeerTestHarness,
    claimed: Address[]
): Promise<void> {
    const forkId = h.activeForkId!;
    let refusal: unknown;
    try {
        await h.tamper.postTamperedDispute(1, (dispute) => {
            dispute.input.onChainSlashes = claimed;
        });
    } catch (error) {
        refusal = error;
    }
    const { args } = expectDecodedError(
        refusal,
        "RaceConditionOnChainSlashes",
        "the chain refuses a listed address it has not slashed"
    ).errorDescription;
    expect([...args[1]]).to.deep.equal(claimed);
    expect([...args[2]]).to.deep.equal([]);
    expect(
        await h.channelManager.getWindowCommitments(h.channelId, forkId)
    ).to.have.length(0);
    expect(
        await h.channelManager.getOnChainSlashedParticipants(h.channelId)
    ).to.have.length(0);
}
