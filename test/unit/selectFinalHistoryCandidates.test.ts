import { Block, StateSnapshot } from "@/models";
import {
    selectAgreedBlock,
    selectFinalHistoryCandidates
} from "@/stateManager/dispute/selectFinalHistoryCandidates";
import {
    block,
    hash,
    signedBlock,
    stateSnapshot,
    transactionHeader
} from "@test/factory";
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
            HISTORY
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
            HISTORY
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
            HISTORY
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
            HISTORY
        );

        expect(conflicts).to.deep.equal([]);
    });

    it("the last milestone's first block is above the latest final point -> it is G and the latest final point alone is measured", function () {
        const g = block({
            header: transactionHeader({ forkId: FORK, transactionCnt: 9 })
        });

        const { latestFinalized, regressionPoints } =
            selectFinalHistoryCandidates(
                FORK,
                {
                    milestones: [
                        { blockConfirmations: [g.blockConfirmationStruct] }
                    ]
                },
                HISTORY
            );

        expect(latestFinalized?.hash).to.equal(g.hash);
        expect(regressionPoints.map(({ hash }) => hash)).to.deep.equal([
            F8.hash
        ]);
    });

    it("the last milestone's first block is at or below the latest final point -> every final point below it is measured, fewest hops first", function () {
        const g = block({
            header: transactionHeader({ forkId: FORK, transactionCnt: 8 })
        });

        const { regressionPoints } = selectFinalHistoryCandidates(
            FORK,
            {
                milestones: [
                    { blockConfirmations: [g.blockConfirmationStruct] }
                ]
            },
            HISTORY
        );

        expect(regressionPoints.map(({ hash }) => hash)).to.deep.equal([
            F2.hash,
            F5.hash
        ]);
    });

    it("the last milestone's first block does not decode -> no G and no final point to measure", function () {
        const undecodable = {
            signedBlock: signedBlock({ encodedBlock: "0x1234" }),
            signatures: []
        };

        const { latestFinalized, regressionPoints } =
            selectFinalHistoryCandidates(
                FORK,
                { milestones: [{ blockConfirmations: [undecodable] }] },
                HISTORY
            );

        expect(latestFinalized).to.equal(undefined);
        expect(regressionPoints).to.deep.equal([]);
    });
});

// the last milestone G = 9, 10, 11 of the fork, each committing its own snapshot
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

describe("Unit: selectAgreedBlock", function () {
    it("the first block commits the evidence's snapshot -> B is G at index 0, even when a later block is held", function () {
        const agreed = selectAgreedBlock(
            FORK,
            LAST_RUN,
            S9.toStruct(),
            heldSnapshots([[B10, S10]])
        );

        expect(agreed?.agreedBlockIndex).to.equal(0);
        expect(StateSnapshot.from(agreed!.agreedSnapshot).hash).to.equal(
            S9.hash
        );
    });

    it("no snapshot of G, blocks 10 and 11 held -> B is the lowest held block, index 1 with its snapshot", function () {
        const agreed = selectAgreedBlock(
            FORK,
            LAST_RUN,
            undefined,
            heldSnapshots([
                [B11, S11],
                [B10, S10]
            ])
        );

        expect(agreed?.agreedBlockIndex).to.equal(1);
        expect(StateSnapshot.from(agreed!.agreedSnapshot).hash).to.equal(
            S10.hash
        );
    });

    it("an evidence snapshot G does not commit, block 11 held -> B is block 11, not G", function () {
        const agreed = selectAgreedBlock(
            FORK,
            LAST_RUN,
            S10.toStruct(),
            heldSnapshots([[B11, S11]])
        );

        expect(agreed?.agreedBlockIndex).to.equal(2);
        expect(StateSnapshot.from(agreed!.agreedSnapshot).hash).to.equal(
            S11.hash
        );
    });

    it("a held block of another fork -> skipped, B is the next held block of the fork", function () {
        const otherForkBlock = runBlock(OTHER_FORK, 10, S10);
        const lastRun = [G9, otherForkBlock, B11].map(
            (b) => b.blockConfirmationStruct
        );

        const agreed = selectAgreedBlock(
            FORK,
            lastRun,
            undefined,
            heldSnapshots([
                [otherForkBlock, S10],
                [B11, S11]
            ])
        );

        expect(agreed?.agreedBlockIndex).to.equal(2);
    });

    it("no block held and the evidence's snapshot not G's -> the first block with that snapshot, which the chain refuses", function () {
        const agreed = selectAgreedBlock(
            FORK,
            LAST_RUN,
            S10.toStruct(),
            heldSnapshots([])
        );

        expect(agreed?.agreedBlockIndex).to.equal(0);
        expect(StateSnapshot.from(agreed!.agreedSnapshot).hash).to.equal(
            S10.hash
        );
    });

    it("no block held and no snapshot of G -> no agreed block", function () {
        expect(
            selectAgreedBlock(FORK, LAST_RUN, undefined, heldSnapshots([]))
        ).to.equal(undefined);
    });
});
