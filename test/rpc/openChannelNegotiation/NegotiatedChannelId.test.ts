import type { LobbyMatch } from "@/rpc/network/services";
import {
    deriveNegotiatedChannel,
    isNegotiatedChannelId
} from "@/rpc/network/services/openChannelNegotiation/OpenChannelNegotiationHelpers";
import { expect } from "chai";
import { ethers } from "ethers";

const selector = "0x1000000000000000000000000000000000000001";
const advertiser = "0x2000000000000000000000000000000000000002";

function match(overrides: Partial<LobbyMatch> = {}): LobbyMatch {
    return {
        peerAddress: advertiser,
        attemptNonce: ethers.id("attempt-one"),
        selectorAddress: selector,
        advertiserAddress: advertiser,
        selectorChallenge: ethers.id("selector-one"),
        advertiserChallenge: ethers.id("advertiser-one"),
        ...overrides
    };
}

describe("negotiated channel ID", function () {
    it("derives the same ID from both peer views of one committed transcript", function () {
        const selectorView = match();
        const advertiserView = match({ peerAddress: selector });

        expect(deriveNegotiatedChannel(selectorView)).to.deep.equal(
            deriveNegotiatedChannel(advertiserView)
        );
    });

    it("derives distinct IDs for fresh challenge rounds between the same pair", function () {
        const { channelId: first } = deriveNegotiatedChannel(match());
        const { channelId: freshSelector } = deriveNegotiatedChannel(
            match({ selectorChallenge: ethers.id("selector-two") })
        );
        const { channelId: freshAdvertiser } = deriveNegotiatedChannel(
            match({ advertiserChallenge: ethers.id("advertiser-two") })
        );

        expect(freshSelector).not.to.equal(first);
        expect(freshAdvertiser).not.to.equal(first);
        expect(freshAdvertiser).not.to.equal(freshSelector);
    });

    it("derives distinct IDs for the same challenges of another pair", function () {
        const first = deriveNegotiatedChannel(match());
        const second = deriveNegotiatedChannel(
            match({
                advertiserAddress: "0x3000000000000000000000000000000000000003"
            })
        );

        expect(second.salt).to.equal(first.salt);
        expect(second.channelId).not.to.equal(first.channelId);
    });

    it("tells a derived ID from a chosen one", function () {
        expect(
            isNegotiatedChannelId(deriveNegotiatedChannel(match()).channelId)
        ).to.equal(true);
        expect(isNegotiatedChannelId(ethers.id("chosen"))).to.equal(false);
    });

    it("rejects self matches and malformed or zero challenges", function () {
        expect(() =>
            deriveNegotiatedChannel(match({ advertiserAddress: selector }))
        ).to.throw("two different peers");
        expect(() =>
            deriveNegotiatedChannel(
                match({ selectorChallenge: ethers.ZeroHash })
            )
        ).to.throw("nonzero bytes32");
        expect(() =>
            deriveNegotiatedChannel(match({ advertiserChallenge: "0x12" }))
        ).to.throw("nonzero bytes32");
    });

    it("keeps the lobby match payload free of any supplied channel ID", function () {
        expect(match()).not.to.have.property("channelId");
    });
});
