// @spec-test-coverage-ignore: shared staging for the DisputeAuditHistoricalWithdrawals declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import type { Bytes, ForkId } from "@/types/types";
import { Codec, hash, Type } from "@/utils";
import { chainSnapshot } from "@test/fixtures/MilestoneSyncStaging";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import { decodeMathState, encodeMathState } from "@test/utils/mathHarnessAbi";
import { waitFor } from "@test/utils/waitFor";
import type { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { expect } from "chai";

type HeldState = { snapshot: StateSnapshot; state: Bytes };

/**
 * Two of four participants leave right after each other: outbound blocks 1
 * and 2, which both land on chain. `committed` is the real state at outbound
 * block 1, read from the auditor before the second leave.
 */
export async function stageWithdrawnBelowChainHead(h: MathPeerTestHarness) {
    await h.lifecycle.start(4, 2);
    await suppressTimeoutChecks(h, [0, 1, 2, 3]);
    const forkId = h.activeForkId!;
    const leaveNext = async (seated: number[]) => {
        const { index } = await h.query.getNextPeerToWrite();
        await h.transition.participantLeaveStateTransition({
            leaverIndex: index,
            waitForPeers: seated
        });
        return seated.filter((peerIndex) => peerIndex !== index);
    };

    const afterFirst = await leaveNext([0, 1, 2, 3]);
    const held = await Promise.all(
        afterFirst.map((index) => readTip(h, index, forkId))
    );
    const remaining = await leaveNext(afterFirst);
    const [disputerIndex, auditorIndex] = remaining;
    const auditor = h.getPeer(auditorIndex);
    const committed = held[afterFirst.indexOf(auditorIndex)];
    expect(committed.snapshot.latestOutboundMessageBlockHeight).to.equal(1);
    await waitFor(
        async () =>
            (await chainSnapshot(h)).latestOutboundMessageBlockHeight === 2,
        h.event.protocolEventTimeoutMs()
    );
    const chain = await chainSnapshot(h);
    const { dispute } = await h.dispute.fetchConstructedDispute(disputerIndex);
    expect(
        BigInt(chain.snapshotData.totalWithdrawals.amount) >
            BigInt(committed.snapshot.snapshotData.totalWithdrawals.amount),
        "premise - the later outbound block pays out funds"
    ).to.equal(true);
    const chainOutboundHead = String(chain.latestOutboundMessageBlockHash);

    return {
        committed,
        disputer: h.getPeer(disputerIndex),
        auditor,
        /**
         * The disputer uploads a dispute whose last block commits `latest`.
         * Both peers' own audits and reductions of it are held off: they
         * would counter that it ends below the chain's anchor.
         */
        commitDisputeOf: async ({
            snapshot
        }: HeldState): Promise<DisputeStruct> => {
            for (const index of remaining) {
                await h.rpcStub.recordDisputeAudits(index);
                await h
                    .control(h.getPeer(index))
                    .stub.stubHoldReductionTasks()
                    .request();
            }
            await h.dispute.suppressDisputeInitiation(remaining);
            const posted = await h.tamper.postTamperedDispute(
                disputerIndex,
                async ({ input }) => {
                    const run =
                        input.stateProof.milestones.at(-1)!.blockConfirmations;
                    const last = Block.fromBlockConfirmation(run.at(-1)!);
                    const author = h.peers.find(
                        ({ address }) => address === last.author
                    )!;
                    const block = await Block.fromBlockStruct(
                        {
                            ...last.blockStruct,
                            stateSnapshotHash: snapshot.hash
                        },
                        author.signer
                    );
                    run[run.length - 1] = block.blockConfirmationStruct;
                    input.latestStateSnapshotHash = snapshot.hash;
                }
            );
            return posted.dispute;
        },
        chainOutboundHead,
        /**
         * The committed state claiming `amount` less withdrawn. It holds that
         * amount more, or with `isConserving: false` as much as before.
         */
        withLessWithdrawn: (
            amount: bigint,
            options: { isConserving: boolean }
        ): HeldState => {
            const math = decodeMathState(String(committed.state));
            if (options.isConserving) math.balances[0] += amount;
            const state = encodeMathState(math);
            const struct = committed.snapshot.toStruct();
            const { totalWithdrawals } = struct.snapshotData;
            return {
                state,
                snapshot: StateSnapshot.from({
                    ...struct,
                    snapshotData: {
                        ...struct.snapshotData,
                        stateMachineStateHash: hash(state),
                        totalWithdrawals: {
                            ...totalWithdrawals,
                            amount: BigInt(totalWithdrawals.amount) - amount
                        }
                    }
                })
            };
        },
        /** The auditor no longer holds the chain's outbound head. */
        dropLaterOutboundBlock: () =>
            h.execOnHost(
                auditor,
                (sm, args) =>
                    (
                        sm.storage.outboundMessages as unknown as {
                            blockMap: Map<string, unknown>;
                        }
                    ).blockMap.delete(args.chainOutboundHead),
                { chainOutboundHead }
            ),
        /** The auditor's checks on `latest` as the latest state of `audited`, and the chain's balance answers in them. */
        audit: async (latest: HeldState, audited: DisputeStruct = dispute) => {
            const reads = await h.chainReads.observe(
                auditorIndex,
                "isBalanceInvariantBroken"
            );
            const run = await h
                .control(auditor)
                .dispute.runLatestStateChecks(
                    Codec.encode(audited, Type.Dispute) as string,
                    Codec.encode(
                        latest.snapshot.toStruct(),
                        Type.StateSnapshot
                    ) as string,
                    latest.state
                )
                .request({ timeoutMs: h.event.hostExecTimeoutMs() });
            const { chain } = await reads.observation();
            await reads.restore();
            return { run, answers: chain.answers };
        }
    };
}

/** The latest snapshot `peerIndex` holds on `forkId`, with its state. */
async function readTip(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<HeldState> {
    const { query } = h.control(h.getPeer(peerIndex));
    const height = (await query.getNextBlockHeight(forkId).request()) - 1;
    const held = await query.getStateSnapshotStructAt(forkId, height).request();
    if (!held) throw new Error("The peer does not hold its tip's snapshot");
    const snapshot = StateSnapshot.from(
        Codec.decode(held.encodedSnapshot, Type.StateSnapshot)
    );
    const state = await query
        .getStateMachineState(snapshot.stateMachineStateHash)
        .request();
    if (!state) throw new Error("The peer does not hold its tip's state");
    return { snapshot, state };
}
