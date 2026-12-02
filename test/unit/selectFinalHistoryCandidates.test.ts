import { selectFinalHistoryCandidates } from "@/stateManager/dispute/selectFinalHistoryCandidates";
import {
    block,
    hash,
    signedBlock,
    stateSnapshot,
    transactionHeader
} from "@test/factory";
import { expect } from "chai";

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
