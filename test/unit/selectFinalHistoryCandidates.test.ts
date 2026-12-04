import { Block, StateSnapshot } from "@/models";
import {
    type AgreedBlock,
    selectAgreedBlock,
    selectAgreedBlocks,
    selectFinalHistoryCandidates
} from "@/stateManager/dispute/selectFinalHistoryCandidates";
import { block, hash, stateSnapshot, transactionHeader } from "@test/factory";
import { expect } from "chai";
import { hexlify } from "ethers";

const FORK = hash();
const OTHER_FORK = hash();

// final points of the fork at heights 2, 5 and 8
const F2 = stateSnapshot({ forkId: FORK, blockHeight: 2 });
const F5 = stateSnapshot({ forkId: FORK, blockHeight: 5 });
const F8 = stateSnapshot({ forkId: FORK, blockHeight: 8 });
const HISTORY = {
    conflictPoints: [F2, F5, F8],
    regressionPoints: [F2, F5, F8]
};

/** an agreed block at `agreedBlockIndex` whose snapshot is at `blockHeight` */
function agreedAt(agreedBlockIndex: number, blockHeight: number): AgreedBlock {
    return {
        agreedBlockIndex,
        agreedSnapshot: stateSnapshot({ forkId: FORK, blockHeight }).toStruct()
    };
}

describe("Unit: selectFinalHistoryCandidates", function () {
    it("a block at a final point's height commits another snapshot -> one conflict with its milestone, block index and height", function () {
        const other = block({
            header: transactionHeader({ forkId: FORK, transactionCnt: 5 })
        });
        const stateProof = {
            milestones: [
                {
                    blockConfirmations: [
                        block({
                            header: transactionHeader({
                                forkId: FORK,
                                transactionCnt: 4
                            })
                        }).blockConfirmationStruct,
                        other.blockConfirmationStruct
                    ]
                }
            ]
        };

        const { conflicts } = selectFinalHistoryCandidates(
            FORK,
            stateProof,
            HISTORY,
            []
        );

        expect(conflicts).to.deep.equal([
            { milestoneIndex: 0, blockIndex: 1, height: 5 }
        ]);
    });

    it("a block at a final point's height commits that final point -> no conflict", function () {
        const same = block({
            header: transactionHeader({ forkId: FORK, transactionCnt: 5 }),
            stateSnapshotHash: F5.hash
        });

        const { conflicts } = selectFinalHistoryCandidates(
            FORK,
            {
                milestones: [
                    { blockConfirmations: [same.blockConfirmationStruct] }
                ]
            },
            HISTORY,
            []
        );

        expect(conflicts).to.deep.equal([]);
    });

    it("a block at a height without a final point -> no conflict", function () {
        const between = block({
            header: transactionHeader({ forkId: FORK, transactionCnt: 6 })
        });

        const { conflicts } = selectFinalHistoryCandidates(
            FORK,
            {
                milestones: [
                    { blockConfirmations: [between.blockConfirmationStruct] }
                ]
            },
            HISTORY,
            []
        );

        expect(conflicts).to.deep.equal([]);
    });

    it("a conflicting block at the chain anchor's height -> no conflict, and one above it -> a conflict", function () {
        const atAnchor = block({
            header: transactionHeader({ forkId: FORK, transactionCnt: 5 })
        });
        const aboveAnchor = block({
            header: transactionHeader({ forkId: FORK, transactionCnt: 8 })
        });

        const { conflicts } = selectFinalHistoryCandidates(
            FORK,
            {
                milestones: [
                    { blockConfirmations: [atAnchor.blockConfirmationStruct] },
                    {
                        blockConfirmations: [
                            aboveAnchor.blockConfirmationStruct
                        ]
                    }
                ]
            },
            HISTORY,
            [],
            5
        );

        expect(conflicts).to.deep.equal([
            { milestoneIndex: 1, blockIndex: 0, height: 8 }
        ]);
    });

    it("a block of another fork at a final point's height -> no conflict", function () {
        const foreign = block({
            header: transactionHeader({ forkId: OTHER_FORK, transactionCnt: 5 })
        });

        const { conflicts } = selectFinalHistoryCandidates(
            FORK,
            {
                milestones: [
                    { blockConfirmations: [foreign.blockConfirmationStruct] }
                ]
            },
            HISTORY,
            []
        );

        expect(conflicts).to.deep.equal([]);
    });

    it("agreed blocks at 6 and 9 -> F2 and F5 are each measured from 6 and F8 from 9, in hop order", function () {
        const regressions = selectFinalHistoryCandidates(
            FORK,
            { milestones: [] },
            HISTORY,
            [agreedAt(0, 6), agreedAt(3, 9)]
        ).regressions.map(({ finalPoint, agreed }) => [
            finalPoint.blockHeight,
            agreed.agreedBlockIndex
        ]);

        expect(regressions).to.deep.equal([
            [2, 0],
            [5, 0],
            [8, 3]
        ]);
    });

    it("an agreed block at a final point's height -> not measured from that point, only from the points below it", function () {
        const regressions = selectFinalHistoryCandidates(
            FORK,
            { milestones: [] },
            HISTORY,
            [agreedAt(0, 5)]
        ).regressions.map(({ finalPoint }) => finalPoint.blockHeight);

        expect(regressions).to.deep.equal([2]);
    });

    it("no agreed block -> no regression", function () {
        const { regressions } = selectFinalHistoryCandidates(
            FORK,
            { milestones: [] },
            HISTORY,
            []
        );

        expect(regressions).to.deep.equal([]);
    });
});

// the last milestone's blocks 9, 10 and 11 of the fork, each committing its own snapshot
const S9 = stateSnapshot({ forkId: FORK, blockHeight: 9 });
const S10 = stateSnapshot({ forkId: FORK, blockHeight: 10 });
const S11 = stateSnapshot({ forkId: FORK, blockHeight: 11 });
const G9 = runBlock(FORK, 9, S9);
const B10 = runBlock(FORK, 10, S10);
const B11 = runBlock(FORK, 11, S11);
const LAST_RUN = [G9, B10, B11].map((b) => b.blockConfirmationStruct);

function runBlock(forkId: string, height: number, committed: StateSnapshot) {
    return block({
        header: transactionHeader({ forkId, transactionCnt: height }),
        stateSnapshotHash: committed.hash
    });
}

/** the snapshot this peer holds for each block of `held`, looked up by the block's hash */
function heldSnapshots(held: [Block, StateSnapshot][]) {
    // block hash (hex) -> the snapshot this peer holds for that block
    const byBlockHash = new Map<string, StateSnapshot>(
        held.map(([b, snapshot]) => [hexlify(b.hash), snapshot])
    );
    return (b: Block) => byBlockHash.get(hexlify(b.hash))?.toStruct();
}

describe("Unit: selectAgreedBlocks", function () {
    it("the first block commits the evidence's snapshot and block 10 is held -> both, in run order", function () {
        const agreed = selectAgreedBlocks(
            FORK,
            LAST_RUN,
            S9.toStruct(),
            heldSnapshots([[B10, S10]])
        );

        expect(agreedSummary(agreed)).to.deep.equal([
            [0, S9.hash],
            [1, S10.hash]
        ]);
    });

    it("no snapshot of the first block, blocks 11 and 10 held -> blocks 10 and 11 with their snapshots, in run order", function () {
        const agreed = selectAgreedBlocks(
            FORK,
            LAST_RUN,
            undefined,
            heldSnapshots([
                [B11, S11],
                [B10, S10]
            ])
        );

        expect(agreedSummary(agreed)).to.deep.equal([
            [1, S10.hash],
            [2, S11.hash]
        ]);
    });

    it("an evidence snapshot the first block does not commit, block 11 held -> block 11 alone", function () {
        const agreed = selectAgreedBlocks(
            FORK,
            LAST_RUN,
            S10.toStruct(),
            heldSnapshots([[B11, S11]])
        );

        expect(agreedSummary(agreed)).to.deep.equal([[2, S11.hash]]);
    });

    it("a held block of another fork -> skipped, the held block of the fork remains", function () {
        const otherForkBlock = runBlock(OTHER_FORK, 10, S10);
        const lastRun = [G9, otherForkBlock, B11].map(
            (b) => b.blockConfirmationStruct
        );

        const agreed = selectAgreedBlocks(
            FORK,
            lastRun,
            undefined,
            heldSnapshots([
                [otherForkBlock, S10],
                [B11, S11]
            ])
        );

        expect(agreedSummary(agreed)).to.deep.equal([[2, S11.hash]]);
    });

    it("no block held and no snapshot of the first block -> no agreed block", function () {
        expect(
            selectAgreedBlocks(FORK, LAST_RUN, undefined, heldSnapshots([]))
        ).to.deep.equal([]);
    });
});

describe("Unit: selectAgreedBlock", function () {
    it("agreed blocks at indices 1 and 2 and an evidence snapshot -> the conflict's B is the lowest, index 1 with its snapshot", function () {
        const agreed = selectAgreedBlock(
            [
                { agreedBlockIndex: 1, agreedSnapshot: S10.toStruct() },
                { agreedBlockIndex: 2, agreedSnapshot: S11.toStruct() }
            ],
            S9.toStruct()
        );

        expect(agreedSummary(agreed ? [agreed] : [])).to.deep.equal([
            [1, S10.hash]
        ]);
    });

    it("no agreed block and an evidence snapshot -> the first block with that snapshot, which the chain does not read or refuses", function () {
        const agreed = selectAgreedBlock([], S10.toStruct());

        expect(agreedSummary(agreed ? [agreed] : [])).to.deep.equal([
            [0, S10.hash]
        ]);
    });

    it("no agreed block and no evidence snapshot -> no agreed block, so no conflict is offered", function () {
        expect(selectAgreedBlock([], undefined)).to.equal(undefined);
    });
});

/** each agreed block as its index and the hash of its snapshot */
function agreedSummary(agreed: AgreedBlock[]) {
    return agreed.map(({ agreedBlockIndex, agreedSnapshot }) => [
        agreedBlockIndex,
        StateSnapshot.from(agreedSnapshot).hash
    ]);
}
