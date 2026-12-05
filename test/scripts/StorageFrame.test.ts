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
    it("gives what a parse of the frame gives, for pushes of different shapes", function () {
        const values = frame(push());
        expect(
            scanStorageFrame(values, PREFIX),
            "push of values and proof nodes"
        ).to.deep.equal(parsed(values));
        expect(
            scanStorageFrame(values, PREFIX)?.contractValues,
            "contract values of the push"
        ).to.equal(1);
        expect(
            scanStorageFrame(values, PREFIX)?.newNodes,
            "proof nodes of the push"
        ).to.equal(3);

        const sync = frame(push({ sync: true }));
        expect(scanStorageFrame(sync, PREFIX), "sync push").to.deep.equal(
            parsed(sync)
        );
        expect(scanStorageFrame(sync, PREFIX)?.sync, "sync flag").to.equal(
            true
        );

        const none = frame(push({ values: [], proofNodes: [] }));
        const scannedNone = scanStorageFrame(none, PREFIX);
        expect(
            scannedNone,
            "push with no values and no proof nodes"
        ).to.deep.equal(parsed(none));
        expect(
            scannedNone?.contractValues,
            "contract values of the empty push"
        ).to.equal(0);
        expect(scannedNone?.newNodes, "proof nodes of the empty push").to.equal(
            0
        );

        const other = frame(
            push({
                values: [{ key: slotKey(OTHER, 2), value: null }],
                proofNodes: ["0x0300"]
            })
        );
        const scannedOther = scanStorageFrame(other, PREFIX);
        expect(
            scannedOther,
            "push of one proof node and a value of another contract"
        ).to.deep.equal(parsed(other));
        expect(
            scannedOther?.contractValues,
            "contract values of the other contract's push"
        ).to.equal(0);
        expect(
            scannedOther?.newNodes,
            "proof nodes of the other contract's push"
        ).to.equal(1);

        const upper = "0x" + slotKey(CONTRACT, 2).slice(2).toUpperCase();
        const upperText = frame(
            push({ values: [{ key: upper, value: toBeHex(2, 32) }] })
        );
        expect(
            scanStorageFrame(upperText, PREFIX)?.contractValues,
            "value whose key is in upper case"
        ).to.equal(1);
        expect(
            scanStorageFrame(upperText, PREFIX),
            "push whose key is in upper case"
        ).to.deep.equal(parsed(upperText));

        const nullStage = frame(
            push({ stages: { executedAt: null, builtAt: 5, sentAt: 6 } })
        );
        expect(
            scanStorageFrame(nullStage, PREFIX)?.stages,
            "null stage"
        ).to.deep.equal({
            executedAt: null,
            builtAt: 5,
            sentAt: 6
        });
    });

    it("gives nothing for frames that are no storage push", function () {
        expect(
            scanStorageFrame(
                JSON.stringify({ jsonrpc: "2.0", id: 1, result: SUBSCRIPTION }),
                PREFIX
            ),
            "answer to a request"
        ).to.equal(undefined);

        const otherMethod = frame(push()).replace(
            LIGHT_CLIENT_METHODS.notification,
            "other_method"
        );
        expect(
            scanStorageFrame(otherMethod, PREFIX),
            "notification of another method"
        ).to.equal(undefined);

        const errorText = JSON.stringify({
            jsonrpc: "2.0",
            method: LIGHT_CLIENT_METHODS.notification,
            params: { subscription: SUBSCRIPTION, error: { code: -1 } }
        });
        expect(
            scanStorageFrame(errorText, PREFIX),
            "push the node ended with an error"
        ).to.equal(undefined);

        const { stages, ...rest } = push();
        const reordered = frame({ stages, ...rest } as LightClientStorageBlock);
        expect(
            scanStorageFrame(reordered, PREFIX),
            "push whose keys are in another order"
        ).to.equal(undefined);

        const text = frame(push());
        expect(
            scanStorageFrame(text.slice(0, -5), PREFIX),
            "truncated frame"
        ).to.equal(undefined);
    });
});
