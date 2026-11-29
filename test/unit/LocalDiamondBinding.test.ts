import { connectLocalDiamond, localDiamondAbi } from "@/utils/localDiamond";
import { stateChannelManagerAbi } from "@/utils/stateChannelManager";
import * as factory from "@test/factory";
import {
    duplicateFragmentKeys,
    expectedManagerErrorKeys,
    fragmentKeys,
    fragmentKeysOfType
} from "@test/fixtures/ContractAbiFixture";
import {
    LocalDiamond__factory,
    StateChannelManagerInterface__factory
} from "@typechain-types";
import { expect } from "chai";
import { ethers } from "ethers";

// The local diamond is never called here: these cases are about the ABI the binding
// carries, so any address is a valid placeholder for the binding itself.
const LOCAL_DIAMOND_ADDRESS = "0x0000000000000000000000000000000000000001";

describe("localDiamond binding", function () {
    it("carries every fragment of both generated ABIs", function () {
        const merged = new Set(fragmentKeys(localDiamondAbi));
        const expected = [
            ...fragmentKeys(LocalDiamond__factory.abi),
            ...fragmentKeys(stateChannelManagerAbi)
        ];

        expect(
            [...new Set(expected)].filter((key) => !merged.has(key))
        ).to.deep.equal([]);
    });

    it("keeps one fragment for a signature declared by both ABIs", function () {
        expect(duplicateFragmentKeys(localDiamondAbi)).to.deep.equal([]);
    });

    it("includes every manager error once", function () {
        expect(fragmentKeysOfType(localDiamondAbi, "error")).to.deep.equal(
            expectedManagerErrorKeys()
        );
    });

    it("encodes a call to a function the proxy routes to a facet", function () {
        const binding = connectLocalDiamond(LOCAL_DIAMOND_ADDRESS, null);
        const channelId = ethers.id("local-diamond-binding-routed");

        expect(
            binding.interface.encodeFunctionData("getStateSnapshot", [
                channelId
            ])
        ).to.equal(
            StateChannelManagerInterface__factory.createInterface().encodeFunctionData(
                "getStateSnapshot",
                [channelId]
            )
        );
    });

    it("encodes a call to a function only the local diamond declares", function () {
        const binding = connectLocalDiamond(LOCAL_DIAMOND_ADDRESS, null);
        const { input } = factory.dispute();
        const snapshot = factory.stateSnapshot().toStruct();

        expect(
            binding.interface.encodeFunctionData("hasDisputeReason", [
                input,
                snapshot
            ])
        ).to.equal(
            LocalDiamond__factory.createInterface().encodeFunctionData(
                "hasDisputeReason",
                [input, snapshot]
            )
        );
    });

    it("connects a read-only binding when no runner is given", function () {
        const binding = connectLocalDiamond(LOCAL_DIAMOND_ADDRESS, null);

        expect(binding.target).to.equal(LOCAL_DIAMOND_ADDRESS);
        expect(binding.runner).to.equal(null);
    });
});
