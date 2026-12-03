// @spec-test-coverage-ignore: capacity benchmark tooling; not protocol behavior, no specification or implementation IDs apply
import {
    contractStoragePrefix,
    contractValueCount
} from "../../scripts/bench/benchUtils";
import { scanStorageFrame } from "../../scripts/bench/storageFrame";
import {
    LIGHT_CLIENT_METHODS,
    type LightClientStorageBlock
} from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import { contractStorageKey } from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/substrate/frontierStateKeys";
import { expect } from "chai";
import { getAddress, toBeHex, zeroPadValue } from "ethers";

const CONTRACT = getAddress("0x5fbdb2315678afecb367f032d93f642f64180aa3");
const OTHER = getAddress("0xe7f1725e7734ce288f8367e1bb143e90bb3f0512");
const PREFIX = contractStoragePrefix(CONTRACT);
const SUBSCRIPTION = "0x7610af3f25d92d0c7d26128612658932";

function slotKey(contract: string, slot: number): string {
    return contractStorageKey(contract, toBeHex(slot, 32));
}

function push(
    overrides: Partial<LightClientStorageBlock> = {}
): LightClientStorageBlock {
    return {
        header: {
            parentHash: zeroPadValue("0x01", 32),
            number: "0x3",
            stateRoot: zeroPadValue("0x02", 32),
            extrinsicsRoot: zeroPadValue("0x03", 32),
            digest: { logs: ["0x0661757261", "0x0466726f6e"] }
        },
        ethereumHeader: "0xabcd",
        sync: false,
        values: [
            { key: slotKey(CONTRACT, 1), value: toBeHex(1, 32) },
            { key: slotKey(OTHER, 1), value: null },
            { key: "0x1da53b775b270400e7e61ed5cbc5a146", value: "0x2b" }
        ],
        proofNodes: ["0x0300", "0x0400", "0x0500"],
        stages: { executedAt: 1000, builtAt: 1010, sentAt: 1012 },
        ...overrides
    };
}

function frame(result: LightClientStorageBlock): string {
    return JSON.stringify({
        jsonrpc: "2.0",
        method: LIGHT_CLIENT_METHODS.notification,
        params: { subscription: SUBSCRIPTION, result }
    });
}

/** What the parse of the whole frame gives for the fields the scan returns. */
function parsed(text: string) {
    const { params } = JSON.parse(text);
    const result = params.result as LightClientStorageBlock;
    return {
        subscription: params.subscription,
        headerJson: JSON.stringify(result.header),
        sync: result.sync,
        contractValues: contractValueCount(result.values, PREFIX),
        newNodes: result.proofNodes.length,
        stages: result.stages
    };
}

describe("scanStorageFrame", function () {
    it("gives what a parse of the frame gives, for a push of values and proof nodes", function () {
        const text = frame(push());
        expect(scanStorageFrame(text, PREFIX)).to.deep.equal(parsed(text));
        expect(scanStorageFrame(text, PREFIX)?.contractValues).to.equal(1);
        expect(scanStorageFrame(text, PREFIX)?.newNodes).to.equal(3);
    });

    it("gives what a parse of the frame gives, for a sync push", function () {
        const text = frame(push({ sync: true }));
        expect(scanStorageFrame(text, PREFIX)).to.deep.equal(parsed(text));
        expect(scanStorageFrame(text, PREFIX)?.sync).to.equal(true);
    });

    it("counts no values and no proof nodes of a push that has none", function () {
        const text = frame(push({ values: [], proofNodes: [] }));
        const scanned = scanStorageFrame(text, PREFIX);
        expect(scanned).to.deep.equal(parsed(text));
        expect(scanned?.contractValues).to.equal(0);
        expect(scanned?.newNodes).to.equal(0);
    });

    it("counts one proof node, and values of the contract only", function () {
        const text = frame(
            push({
                values: [{ key: slotKey(OTHER, 2), value: null }],
                proofNodes: ["0x0300"]
            })
        );
        const scanned = scanStorageFrame(text, PREFIX);
        expect(scanned).to.deep.equal(parsed(text));
        expect(scanned?.contractValues).to.equal(0);
        expect(scanned?.newNodes).to.equal(1);
    });

    it("counts a value of the contract whose key is in upper case, as the parse's lower-casing does", function () {
        const upper = "0x" + slotKey(CONTRACT, 2).slice(2).toUpperCase();
        const text = frame(
            push({ values: [{ key: upper, value: toBeHex(2, 32) }] })
        );
        expect(scanStorageFrame(text, PREFIX)?.contractValues).to.equal(1);
        expect(scanStorageFrame(text, PREFIX)).to.deep.equal(parsed(text));
    });

    it("counts a null stage as the parse gives it", function () {
        const text = frame(
            push({ stages: { executedAt: null, builtAt: 5, sentAt: 6 } })
        );
        expect(scanStorageFrame(text, PREFIX)?.stages).to.deep.equal({
            executedAt: null,
            builtAt: 5,
            sentAt: 6
        });
    });

    it("gives nothing for the answer to a request", function () {
        expect(
            scanStorageFrame(
                JSON.stringify({ jsonrpc: "2.0", id: 1, result: SUBSCRIPTION }),
                PREFIX
            )
        ).to.equal(undefined);
    });

    it("gives nothing for a notification of another method", function () {
        const text = frame(push()).replace(
            LIGHT_CLIENT_METHODS.notification,
            "other_method"
        );
        expect(scanStorageFrame(text, PREFIX)).to.equal(undefined);
    });

    it("gives nothing for a push the node ended with an error", function () {
        const text = JSON.stringify({
            jsonrpc: "2.0",
            method: LIGHT_CLIENT_METHODS.notification,
            params: { subscription: SUBSCRIPTION, error: { code: -1 } }
        });
        expect(scanStorageFrame(text, PREFIX)).to.equal(undefined);
    });

    it("gives nothing for a push whose keys are in another order", function () {
        const { stages, ...rest } = push();
        const text = frame({ stages, ...rest } as LightClientStorageBlock);
        expect(scanStorageFrame(text, PREFIX)).to.equal(undefined);
    });

    it("gives nothing for a truncated frame", function () {
        const text = frame(push());
        expect(scanStorageFrame(text.slice(0, -5), PREFIX)).to.equal(undefined);
    });
});
