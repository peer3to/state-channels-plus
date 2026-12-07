import { DEFAULT_MAX_CHANNEL_PARTICIPANTS } from "../../scripts/V1/deploy";
import { raceUploadsThatReplayNothing } from "@test/fixtures/node/UploadRaceFixture";
import { expect } from "chai";

/**
 * The most gas an upload that replays nothing may use, as a share of its
 * estimate, when every other participant's upload lands first. Measured on
 * 6 Dec 2026: 1.170 on hardhat, where each earlier disputer adds about 2,210
 * gas, and 1.019 on the peer3 chain, whose estimate covers its proof size. A
 * rise in that per-disputer cost fails here before it reaches the headroom.
 */
const MAX_GAS_USED_PER_ESTIMATE = 1.2;

describe("Upload race headroom", function () {
    it("lands every participant's upload that replays nothing with the headroom over its estimate when all are estimated first and land in the reverse order", async function () {
        const { estimates, receipts } = await raceUploadsThatReplayNothing();

        expect(receipts).to.have.length(DEFAULT_MAX_CHANNEL_PARTICIPANTS - 1);
        // a block each, in the order sent: the first estimated lands last
        const blocks = receipts.map(({ blockNumber }) => blockNumber);
        expect(blocks).to.deep.equal([...blocks].sort((a, b) => a - b));
        expect(new Set(blocks).size).to.equal(receipts.length);
        // each was sent with withGasHeadroom(estimate): success is the headroom holding
        expect(receipts.map(({ status }) => status)).to.deep.equal(
            receipts.map(() => 1)
        );
        const ratios = receipts.map(
            ({ gasUsed }, position) =>
                Number(gasUsed) / Number(estimates[position])
        );
        expect(Math.max(...ratios)).to.be.at.most(MAX_GAS_USED_PER_ESTIMATE);
    });
});
