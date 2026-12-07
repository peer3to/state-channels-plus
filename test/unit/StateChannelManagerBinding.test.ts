import {
    connectStateChannelManager,
    mergeStateChannelManagerAbi,
    stateChannelManagerAbi
} from "@/utils/stateChannelManager";
import * as factory from "@test/factory";
import {
    duplicateFragmentKeys,
    expectCompleteFragmentKeys,
    expectedManagerErrorKeys,
    fragmentKeysOfType
} from "@test/fixtures/ContractAbiFixture";
import {
    AConsumerFacet__factory,
    MathConsumerFacet__factory,
    StateChannelManagerInterface__factory,
    StateChannelManagerProxy__factory
} from "@typechain-types";
import { expect } from "chai";
import { ErrorFragment, ethers, InterfaceAbi } from "ethers";

const MANAGER_ADDRESS = "0x0000000000000000000000000000000000000001";

describe("stateChannelManager binding", function () {
    it("keeps functions and events exactly equal to the manager interface", function () {
        for (const type of ["function", "event"] as const) {
            expect(
                fragmentKeysOfType(stateChannelManagerAbi, type)
            ).to.deep.equal(
                fragmentKeysOfType(
                    StateChannelManagerInterface__factory.abi,
                    type
                )
            );
        }
    });

    it("includes the generated manager error union exactly once", function () {
        expect(
            fragmentKeysOfType(stateChannelManagerAbi, "error")
        ).to.deep.equal(expectedManagerErrorKeys());
        expect(duplicateFragmentKeys(stateChannelManagerAbi)).to.deep.equal([]);
    });

    it("parses every custom error exposed by the old proxy artifact", function () {
        const managerInterface = new ethers.Interface(stateChannelManagerAbi);
        const proxyErrors =
            StateChannelManagerProxy__factory.createInterface().fragments.filter(
                (fragment): fragment is ErrorFragment =>
                    fragment.type === "error"
            );

        for (const error of proxyErrors) {
            const data = factory.encodedCustomErrorRevert(error.name);
            expect(managerInterface.parseError(data)?.name).to.equal(
                error.name
            );
        }
    });

    it("parses a facet-only error with its arguments", function () {
        const managerInterface = new ethers.Interface(stateChannelManagerAbi);
        const data = managerInterface.encodeErrorResult(
            "ECDSAInvalidSignatureLength",
            [65n]
        );
        const decoded = managerInterface.parseError(data);

        expect(decoded?.name).to.equal("ECDSAInvalidSignatureLength");
        expect(decoded?.args[0]).to.equal(65n);
    });

    it("round-trips the complete ABI through the runtime JSON payload", function () {
        const original = new ethers.Interface(stateChannelManagerAbi);
        const serialized = original.formatJson();
        const reconstructed = new ethers.Interface(
            JSON.parse(serialized) as InterfaceAbi
        );

        const keys = expectCompleteFragmentKeys(
            reconstructed.fragments,
            original.fragments
        );
        expect(keys.actual).to.deep.equal(keys.expected);

        // one error with arguments and one without, so the round trip covers
        // both shapes the reconstructed interface has to encode and parse
        const errorCases: [string, unknown[]][] = [
            ["RaceConditionChannelAlreadyOpen", [ethers.ZeroHash]],
            ["ECDSAInvalidSignature", []]
        ];
        for (const [errorName, args] of errorCases) {
            const data = reconstructed.encodeErrorResult(errorName, args);
            const parsed = reconstructed.parseError(data);
            expect(parsed?.name).to.equal(errorName);
            expect(parsed?.args.length).to.equal(args.length);
        }
    });

    it("merges consumer ABI extensions after the SDK manager ABI", function () {
        const consumerAbi = [
            "function getP2pTime() view returns (bytes32)",
            "function consumerValue(uint256 input) view returns (uint256)",
            "event ConsumerEvent(bytes32 indexed value)",
            "error ConsumerError(uint256 code)"
        ];
        const merged = mergeStateChannelManagerAbi(consumerAbi);
        const binding = connectStateChannelManager(
            MANAGER_ADDRESS,
            null,
            consumerAbi
        );
        const bindingInterface: ethers.Interface = binding.interface;

        expect(bindingInterface.fragments).to.deep.equal(merged);
        expect(
            bindingInterface.getFunction("getP2pTime")?.outputs[0].type
        ).to.equal("uint256");
        expect(bindingInterface.getFunction("consumerValue")).to.not.equal(
            null
        );
        expect(bindingInterface.getEvent("ConsumerEvent")).to.not.equal(null);
        const encodedError = bindingInterface.encodeErrorResult(
            "ConsumerError",
            [7n]
        );
        const decodedError = bindingInterface.parseError(encodedError);
        expect(decodedError?.name).to.equal("ConsumerError");
        expect(decodedError?.args[0]).to.equal(7n);
        expect(duplicateFragmentKeys(merged)).to.deep.equal([]);
    });

    it("leaves the consumer hooks out of the merged binding and keeps the consumer's own functions", function () {
        const consumerAbi = [
            ...MathConsumerFacet__factory.abi,
            "function consumerValue(uint256 input) view returns (uint256)",
            // shares a hook's name, not its signature, so the manager routes it to the consumer
            "function deposit(uint256 amount) returns (bool)"
        ] as InterfaceAbi;
        const bindingInterface: ethers.Interface = connectStateChannelManager(
            MANAGER_ADDRESS,
            null,
            consumerAbi
        ).interface;
        const hooks =
            AConsumerFacet__factory.createInterface().fragments.filter(
                ethers.FunctionFragment.isFragment
            );

        expect(hooks.map((hook) => hook.name).sort()).to.deep.equal([
            "deposit",
            "openChannelGenesis",
            "withdraw"
        ]);
        for (const hook of hooks) {
            expect(bindingInterface.getFunction(hook.selector)).to.equal(null);
        }
        expect(bindingInterface.getFunction("consumerValue")).to.not.equal(
            null
        );
        expect(bindingInterface.getFunction("deposit(uint256)")).to.not.equal(
            null
        );
        expect(bindingInterface.getFunction("getP2pTime")).to.not.equal(null);
        // only the hook functions are dropped: the SDK's events and errors stay whole
        for (const type of ["event", "error"] as const) {
            expect(
                fragmentKeysOfType(bindingInterface.fragments, type)
            ).to.include.members(
                fragmentKeysOfType(stateChannelManagerAbi, type)
            );
        }
    });

    it("connects a read-only binding when no runner is given", function () {
        const binding = connectStateChannelManager(MANAGER_ADDRESS, null);

        expect(binding.target).to.equal(MANAGER_ADDRESS);
        expect(binding.runner).to.equal(null);
    });
});
