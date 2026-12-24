// @spec-test-coverage-ignore: outsider relays of a held block, exercised by explicit StoredBlockMergeService declarations
import type { Block } from "@/models";
import { BlockOrigin } from "@/storage/QueueStorage";
import type { Address, Hash, Signature } from "@/types/types";
import { Codec, Type } from "@/utils";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { stagePrunedObserver } from "@test/fixtures/PastBlockStaging";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

/**
 * The observer holds the tip block, above its final point, with its author's
 * signature alone. Returns two real participant signatures it lacks and an
 * address that is no participant.
 */
async function stageHeldBlock(h: MathPeerTestHarness) {
    const { observer, source, forkId, head } = await stagePrunedObserver(h, {
        stripStoredHead: true
    });
    const held = (await h
        .control(observer)
        .query.getBlockByHeight(forkId, head.height)
        .request())!;
    const missing = head.confirmationSignatures.filter(
        (signature) => !held.confirmationSignatures.includes(signature)
    );
    expect(
        missing.length,
        "premise - two missing signatures"
    ).to.be.greaterThan(1);
    return {
        observer,
        participant: source.address as Address,
        outsider: ethers.Wallet.createRandom().address as Address,
        head,
        missing
    };
}

/** The outsider sends the held block with a missing signature through the observer's intake. */
export async function relayHeldBlockFromOutsider(h: MathPeerTestHarness) {
    const { observer, outsider, head, missing } = await stageHeldBlock(h);
    const { transition, query } = h.control(observer);
    await h.rpcStub.recordSpectateSync(observer.index, { forward: true });
    const confirmation = Codec.encode(
        {
            signedBlock: Codec.decode(
                head.encodedSignedBlock,
                Type.SignedBlock
            ),
            signatures: [missing[0]]
        },
        Type.BlockConfirmation
    ) as string;
    await transition
        .ingestBlockConfirmation(confirmation, {
            origin: BlockOrigin.NETWORK,
            senderAddress: outsider
        })
        .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
    await waitFor(
        async () => await query.isBlacklisted(outsider).request(),
        h.event.protocolEventTimeoutMs()
    );
    const after = (await query.getBlockByHash(head.hash).request())!;
    return {
        mergedSignatures: after.confirmationSignatures.filter((signature) =>
            missing.includes(signature)
        ).length,
        isOutsiderBlacklisted: true,
        syncRequests: await h.rpcStub.spectateSyncCallCount(observer.index),
        status: await query.getStatus().request()
    };
}

/** The outsider's and a participant's copies pool in one queued entry, which then merges. */
export async function mergeHeldBlockFromMixedSources(h: MathPeerTestHarness) {
    const { observer, participant, outsider, head, missing } =
        await stageHeldBlock(h);
    const merged = await h.execOnHost(
        observer,
        async (sm, args, { Codec }) => {
            const { queues } = sm.storage;
            const BlockClass = sm.stateProof.getBlock(args.hash as Hash)!
                .constructor as typeof Block;
            const signedBlock = Codec.decode(
                args.encodedSignedBlock,
                args.signedBlockType
            );
            const queueCopy = (signature: string, senderAddress: Address) =>
                queues.queueBlock(
                    BlockClass.fromBlockConfirmation({
                        signedBlock,
                        signatures: [signature]
                    }),
                    { origin: args.origin, senderAddress }
                );
            queueCopy(args.outsiderSignature, args.outsider);
            queueCopy(args.participantSignature, args.participant);
            const entry = queues.removeBlock(args.hash as Hash)!;
            const result =
                await sm.storedBlockMergeService.tryMergeStoredBlockConfirmation(
                    entry,
                    sm.getActiveValidationStrategy(entry.block)
                );
            const merged = sm.stateProof.getBlock(
                args.hash as Hash
            )!.confirmationSignatures;
            return {
                result,
                isParticipantSignatureMerged: merged.has(
                    args.participantSignature as Signature
                ),
                isOutsiderSignatureMerged: merged.has(
                    args.outsiderSignature as Signature
                )
            };
        },
        {
            hash: head.hash,
            encodedSignedBlock: head.encodedSignedBlock,
            signedBlockType: Type.SignedBlock as const,
            origin: BlockOrigin.NETWORK as const,
            outsider,
            participant,
            outsiderSignature: missing[0],
            participantSignature: missing[1]
        }
    );
    const { query } = h.control(observer);
    return {
        ...merged,
        isParticipantBlacklisted: await query
            .isBlacklisted(participant)
            .request(),
        isOutsiderBlacklisted: await query.isBlacklisted(outsider).request()
    };
}
