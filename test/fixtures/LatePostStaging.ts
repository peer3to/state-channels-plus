// @spec-test-coverage-ignore: staging of a block's posting time around the author's deadline, exercised by the ValidationService and E2E-HiddenPredecessorTimeout declarations
import { waitPastWriterDeadline } from "./AcceptedOwnDisputeStaging";
import { holdReductions } from "./DisputeWindowWorkflowStaging";
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { Block } from "@/models";
import { timeoutWaitTime } from "@/types";
import type { ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import { tryDecodeCustomError } from "@/utils/evmErrorHandler";
import { expect } from "chai";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/**
 * The next writer authors its block off-wire; `observerIndex` (default: any
 * other peer) judges it as posted at a chosen distance from the deadline,
 * `postWindow` seconds after the previous block. The observer's timeout
 * checks are recorded, not run.
 */
export async function stagePostAroundDeadline(
    h: MathPeerTestHarness,
    options: { postWindow: number; observerIndex?: number }
) {
    const { observer, authored, forkId } =
        await h.transition.authorNextBlockOffWireWait(options);
    const control = h.control(observer);
    const parent = (await control.query
        .getBlockByHeight(forkId, authored.height - 1)
        .request())!;
    const deadline = parent.timestamp + options.postWindow;

    /** Judges the block as posted `secondsAfterDeadline` (negative: before it). */
    const judge = async (
        secondsAfterDeadline: number,
        strategy: "active" | "calldata" | "spectating" | "dispute"
    ) => {
        await control.validation
            .stageBlockCalldata(
                authored.encodedSignedBlock,
                deadline + secondsAfterDeadline
            )
            .request();
        const tasks = await h.rpcStub.recordScheduledTasks(observer.index, {
            suppressPrefix: "timeoutParticipant"
        });
        try {
            const probe = await control.validation
                .runBlockValidation(authored.encodedBlockConfirmation, {
                    strategy
                })
                .request();
            const forcedTimeouts = (await tasks.tasks()).filter(
                ({ taskName }) =>
                    taskName.startsWith(
                        "timeoutParticipantAfterPostedBlockRejected"
                    )
            );
            return { probe, forcedTimeouts };
        } finally {
            await tasks.restore();
        }
    };
    /** The one check that forces the author's timeout at once. */
    const forcedTimeout = {
        taskName: `timeoutParticipantAfterPostedBlockRejected - fork ${forkId} - block ${authored.height} - participant ${authored.author}`,
        delayMs: 0
    };
    return { authored, judge, forcedTimeout };
}

/**
 * `observer` knows `holder`'s block at `height` as posted one second after
 * its author's deadline.
 */
export async function stageLatePostOf(
    h: MathPeerTestHarness,
    observer: Peer,
    holder: Peer,
    forkId: ForkId,
    height: number
) {
    const { query } = h.control(holder);
    const block = (await query.getBlockByHeight(forkId, height).request())!;
    const parent = (await query
        .getBlockByHeight(forkId, height - 1)
        .request())!;
    const timeConfig = await h.execOnHost(observer, (sm) => sm.timeConfig);
    await h
        .control(observer)
        .validation.stageBlockCalldata(
            block.encodedSignedBlock,
            parent.timestamp + timeoutWaitTime(timeConfig, height) + 1
        )
        .request();
    return block;
}

/** The chain takes no block later than `agreementTime + chainFallbackTime` after its own timestamp. */
export async function expectPostRefused(
    h: MathPeerTestHarness,
    author: Peer,
    encodedSignedBlock: string
): Promise<void> {
    const signedBlock = Codec.decode(encodedSignedBlock, Type.SignedBlock);
    let refusal: string | undefined;
    try {
        await h.channelManager
            .connect(author.signer)
            .postBlockCalldata.staticCall(signedBlock);
    } catch (error) {
        refusal = tryDecodeCustomError(error)?.name;
    }
    expect(refusal).to.equal("RaceConditionBlockCalldataTimestampTooLate");
}

/**
 * `author` posts its block again with the chain's time as timestamp, which
 * the posting limit allows but no writer's turn does.
 */
export async function postRestampedBlock(
    h: MathPeerTestHarness,
    author: Peer,
    encodedSignedBlock: string
): Promise<number> {
    const block = Codec.decode(
        Codec.decode(encodedSignedBlock, Type.SignedBlock).encodedBlock,
        Type.Block
    );
    block.transaction.header.timestamp = BigInt(
        (await h.provider.getBlock("latest"))!.timestamp
    );
    const signed = await (
        await Block.fromBlockStruct(block, author.signer)
    ).signBlock(author.signer);
    const { onChainTimestamp } =
        await h.transition.postBlockCalldataOnChainWait(
            author,
            Codec.encode(signed, Type.SignedBlock) as string
        );
    return onChainTimestamp;
}

/**
 * The next of three writers, `alice`, authors in time but sends nobody her
 * block, and her deadline passed: the plain timeout uploads of the `others`
 * are held in flight. Reductions and Alice's own disputes are held off.
 */
export async function stageWithheldBlockTimeoutUploads(h: MathPeerTestHarness) {
    await h.lifecycle.timeoutSetup(3, 2);
    await holdReductions(h);
    const {
        leader: alice,
        observer,
        authored,
        forkId
    } = await h.transition.authorNextBlockOffWireWait();
    h.contextApi.markMaliciousPeer({ maliciousPeerIndex: alice.index });
    await h.control(alice).stub.stubSuppressDisputeInitiation().request();
    const others = h.peers.filter(({ index }) => index !== alice.index);
    const uploads = await Promise.all(
        others.map(({ index }) =>
            h.rpcStub.recordDisputeSubmissions(index, {
                hold: true,
                forward: true
            })
        )
    );
    await waitPastWriterDeadline(h, observer.index);
    for (const upload of uploads) await upload.waitUntilHeld();
    h.event.resetEventSpies();
    return { forkId, alice, others, uploads, authored };
}
