import { LightClientState } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientState";
import { NotLocalError } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientUnavailableError";
import type {
    AccountStateRead,
    ProvenAccountState
} from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
import { Account, Address } from "@ethereumjs/util";
import { expect } from "chai";
import { getAddress, getBytes, keccak256, zeroPadValue } from "ethers";

const HELD = getAddress("0x1000000000000000000000000000000000000001");
const OTHER = getAddress("0x2000000000000000000000000000000000000002");
const LOCAL_ONLY = getAddress("0x0000000000000000000000000000000000000001");
const REGISTERED = getAddress("0x0000000000000000000000000000000000000800");
const STUB = new Uint8Array([0x60, 0x00, 0xfd]);
const CODE = new Uint8Array([0x60, 0x2a, 0x00]);
const SLOT = getBytes(zeroPadValue("0x05", 32));
const WORD = `0x${"00".repeat(31)}2a`;

function addressOf(address: string): Address {
    return Address.fromString(address.toLowerCase());
}

/** A state whose registered precompile is {@link REGISTERED} and whose local-only address is {@link LOCAL_ONLY}. */
function newState(): LightClientState {
    return new LightClientState({
        isLocalOnly: (address) => address === LOCAL_ONLY.toLowerCase(),
        isRegistered: (address) => address === REGISTERED.toLowerCase(),
        precompileStub: STUB
    });
}

function read(address: string, part: Partial<AccountStateRead>) {
    return { address, slots: [], account: false, code: false, ...part };
}

function proven(address: string, part: Partial<ProvenAccountState>) {
    return { address, storage: [], ...part };
}

/** Fills `state` with what a node proved of `address`: the account, the code and slot 5. */
function fillHeld(
    state: LightClientState,
    fromNode: boolean,
    address = HELD
): void {
    state.fill(
        [read(address, { slots: [SLOT], account: true, code: true })],
        [
            proven(address, {
                storage: [WORD],
                account: { nonce: 3n, balance: 7n },
                code: "0x602a00"
            })
        ],
        fromNode
    );
}

describe("LightClientState", function () {
    it("answers an account not proven yet as absent and records its account and code as missing", async function () {
        const state = newState();

        expect(await state.getAccount(addressOf(HELD))).to.equal(undefined);

        expect(state.takeMisses()).to.deep.equal([
            {
                address: HELD.toLowerCase(),
                slots: [],
                account: true,
                code: true
            }
        ]);
    });

    it("answers the proven nonce, balance and code hash of an account once it is filled", async function () {
        const state = newState();
        fillHeld(state, false);

        const account = await state.getAccount(addressOf(HELD));

        expect(account?.nonce).to.equal(3n);
        expect(account?.balance).to.equal(7n);
        expect(Buffer.from(account!.codeHash).toString("hex")).to.equal(
            keccak256(CODE).slice(2)
        );
        expect(state.takeMisses()).to.deep.equal([]);
    });

    it("answers a proven account that holds nothing as absent, without a miss", async function () {
        const state = newState();
        state.fill(
            [read(HELD, { account: true, code: true })],
            [proven(HELD, { account: { nonce: 0n, balance: 0n }, code: "0x" })],
            false
        );

        expect(await state.getAccount(addressOf(HELD))).to.equal(undefined);
        expect(await state.accountExists(addressOf(HELD))).to.equal(false);
        expect(state.takeMisses()).to.deep.equal([]);
    });

    it("answers the empty code hash for a proven account without code", async function () {
        const state = newState();
        state.fill(
            [read(HELD, { account: true, code: true })],
            [proven(HELD, { account: { nonce: 1n, balance: 0n }, code: "0x" })],
            false
        );

        const account = await state.getAccount(addressOf(HELD));

        expect(Buffer.from(account!.codeHash).toString("hex")).to.equal(
            keccak256("0x").slice(2)
        );
    });

    it("answers a local-only address as absent and records nothing as missing", async function () {
        const state = newState();

        expect(await state.getAccount(addressOf(LOCAL_ONLY))).to.equal(
            undefined
        );
        expect(state.takeMisses()).to.deep.equal([]);
    });

    it("answers a slot not proven yet as zero, records it once as missing and answers the proven word once it is filled", async function () {
        const state = newState();

        expect(
            await state.getContractStorage(addressOf(HELD), SLOT)
        ).to.deep.equal(new Uint8Array(32));
        state.readStorageOf(addressOf(HELD), SLOT);
        const [miss] = state.takeMisses();
        expect(miss.slots).to.have.length(1);
        expect(miss.account).to.equal(false);

        fillHeld(state, false);
        expect(
            await state.getContractStorage(addressOf(HELD), SLOT)
        ).to.deep.equal(getBytes(WORD));
        expect(state.takeMisses()).to.deep.equal([]);
    });

    it("refuses a storage key that is not 32 bytes", async function () {
        const state = newState();

        let failure: unknown;
        await state
            .getContractStorage(addressOf(HELD), new Uint8Array(31))
            .catch((error: unknown) => (failure = error));

        expect(failure).to.be.instanceOf(Error);
        expect(() =>
            state.readStorageOf(addressOf(HELD), new Uint8Array(33))
        ).to.throw("Storage key must be 32 bytes long");
    });

    it("answers a slot the call wrote before the proven one", async function () {
        const state = newState();
        fillHeld(state, false);
        const written = getBytes(zeroPadValue("0x09", 32));

        await state.putContractStorage(addressOf(HELD), SLOT, written);

        expect(
            await state.getContractStorage(addressOf(HELD), SLOT)
        ).to.deep.equal(written);
        expect(state.readStorageOf(addressOf(HELD), SLOT)).to.deep.equal(
            getBytes(WORD)
        );
    });

    it("answers code not proven yet as empty and records it as missing, and the proven code once filled", async function () {
        const state = newState();

        expect(await state.getContractCode(addressOf(HELD))).to.deep.equal(
            new Uint8Array()
        );
        expect(state.readCodeOf(addressOf(OTHER))).to.deep.equal(
            new Uint8Array()
        );
        expect(state.takeMisses().map(({ code }) => code)).to.deep.equal([
            true,
            true
        ]);

        fillHeld(state, false);
        expect(await state.getContractCode(addressOf(HELD))).to.deep.equal(
            CODE
        );
        expect(state.readCodeOf(addressOf(HELD))).to.deep.equal(CODE);
    });

    it("answers the proven nonce and balance with zero for an account not proven yet, recorded as missing", function () {
        const state = newState();

        expect(state.readAccountOf(addressOf(HELD))).to.deep.equal({
            nonce: 0n,
            balance: 0n
        });
        expect(state.takeMisses()[0].account).to.equal(true);

        fillHeld(state, false);
        expect(state.readAccountOf(addressOf(HELD))).to.deep.equal({
            nonce: 3n,
            balance: 7n
        });
    });

    it("hands the misses of a pass over once, and starts the next pass with none", async function () {
        const state = newState();
        await state.getAccount(addressOf(HELD));

        expect(state.takeMisses()).to.have.length(1);
        expect(state.takeMisses()).to.deep.equal([]);
    });

    it("refuses code that is the chain's precompile stub at an address the application registered no precompile at", async function () {
        const state = newState();
        state.fill(
            [read(OTHER, { account: true, code: true })],
            [
                proven(OTHER, {
                    account: { nonce: 1n, balance: 0n },
                    code: "0x6000fd"
                })
            ],
            false
        );

        let failure: unknown;
        await state
            .getContractCode(addressOf(OTHER))
            .catch((error: unknown) => (failure = error));

        expect(failure).to.be.instanceOf(NotLocalError);
        let accountFailure: unknown;
        await state
            .getAccount(addressOf(OTHER))
            .catch((error: unknown) => (accountFailure = error));
        expect(accountFailure).to.be.instanceOf(NotLocalError);
        expect(() => state.readStorageOf(addressOf(OTHER), SLOT)).to.throw(
            NotLocalError
        );
    });

    it("serves the precompile stub at an address the application registered a precompile at", async function () {
        const state = newState();
        state.fill(
            [read(REGISTERED, { account: true, code: true })],
            [
                proven(REGISTERED, {
                    account: { nonce: 1n, balance: 0n },
                    code: "0x6000fd"
                })
            ],
            false
        );

        expect(
            await state.getContractCode(addressOf(REGISTERED))
        ).to.deep.equal(STUB);
    });

    it("reports a use of node-proven state once, for an account, code or slot a node proved, and not for a pushed one", async function () {
        const fromNode = newState();
        fillHeld(fromNode, true);
        expect(fromNode.takeUsedNodeProof()).to.equal(false);
        await fromNode.getContractCode(addressOf(HELD));
        expect(fromNode.takeUsedNodeProof()).to.equal(true);
        expect(fromNode.takeUsedNodeProof()).to.equal(false);
        fromNode.readAccountOf(addressOf(HELD));
        expect(fromNode.takeUsedNodeProof()).to.equal(true);
        fromNode.readStorageOf(addressOf(HELD), SLOT);
        expect(fromNode.takeUsedNodeProof()).to.equal(true);

        const pushed = newState();
        fillHeld(pushed, false);
        await pushed.getAccount(addressOf(HELD));
        pushed.readStorageOf(addressOf(HELD), SLOT);
        expect(pushed.takeUsedNodeProof()).to.equal(false);
    });

    it("treats state a pushed partition proved again as no longer node-proven", function () {
        const state = newState();
        fillHeld(state, true);
        fillHeld(state, false);

        state.readStorageOf(addressOf(HELD), SLOT);
        state.readCodeOf(addressOf(HELD));
        state.readAccountOf(addressOf(HELD));

        expect(state.takeUsedNodeProof()).to.equal(false);
    });

    it("reports a use of node-proven state the caller marked", function () {
        const state = newState();

        state.markUsedNodeProof();

        expect(state.takeUsedNodeProof()).to.equal(true);
        expect(state.takeUsedNodeProof()).to.equal(false);
    });

    it("notes a credit to an account that holds nothing, once, and not a credit to one that holds something", async function () {
        const state = newState();
        fillHeld(state, false);

        await state.putAccount(
            addressOf(HELD),
            Account.fromAccountData({ balance: 8n })
        );
        expect(state.takeUnprovenCredit()).to.equal(false);

        await state.putAccount(
            addressOf(LOCAL_ONLY),
            Account.fromAccountData({ balance: 1n })
        );
        expect(state.takeUnprovenCredit()).to.equal(true);
        expect(state.takeUnprovenCredit()).to.equal(false);
    });

    it("notes no credit when the account written holds no balance", async function () {
        const state = newState();

        await state.putAccount(
            addressOf(LOCAL_ONLY),
            Account.fromAccountData({ nonce: 1n })
        );

        expect(state.takeUnprovenCredit()).to.equal(false);
    });

    it("answers an account the call wrote before the proven one", async function () {
        const state = newState();
        fillHeld(state, false);

        await state.putAccount(
            addressOf(HELD),
            Account.fromAccountData({ nonce: 9n, balance: 1n })
        );

        expect((await state.getAccount(addressOf(HELD)))?.nonce).to.equal(9n);
        expect(state.readAccountOf(addressOf(HELD)).nonce).to.equal(3n);
    });

    it("answers code the call created before the proven code", async function () {
        const state = newState();
        fillHeld(state, false);
        const created = new Uint8Array([0x00]);

        await state.putContractCode(addressOf(HELD), created);

        expect(await state.getContractCode(addressOf(HELD))).to.deep.equal(
            created
        );
    });

    it("goes back on a revert to the code the call had created at its checkpoint, not to none", async function () {
        const state = newState();
        const outer = new Uint8Array([0x01]);
        const inner = new Uint8Array([0x02]);

        await state.checkpoint();
        await state.putContractCode(addressOf(HELD), outer);
        await state.checkpoint();
        await state.putContractCode(addressOf(OTHER), inner);
        await state.revert();

        expect(await state.getContractCode(addressOf(OTHER))).to.deep.equal(
            new Uint8Array()
        );
        expect(await state.getContractCode(addressOf(HELD))).to.deep.equal(
            outer
        );

        await state.revert();
        expect(await state.getContractCode(addressOf(HELD))).to.deep.equal(
            new Uint8Array()
        );
    });

    it("keeps the code the call created at a commit", async function () {
        const state = newState();
        const created = new Uint8Array([0x03]);

        await state.checkpoint();
        await state.putContractCode(addressOf(HELD), created);
        await state.commit();

        expect(await state.getContractCode(addressOf(HELD))).to.deep.equal(
            created
        );
    });

    it("drops what the call wrote at a reset, and keeps the proven state", async function () {
        const state = newState();
        fillHeld(state, false);
        await state.putContractStorage(
            addressOf(HELD),
            SLOT,
            getBytes(zeroPadValue("0x09", 32))
        );
        await state.putContractCode(addressOf(HELD), new Uint8Array([0x00]));
        await state.putAccount(
            addressOf(LOCAL_ONLY),
            Account.fromAccountData({ balance: 1n })
        );
        await state.checkpoint();

        state.resetCallWrites();

        expect(
            await state.getContractStorage(addressOf(HELD), SLOT)
        ).to.deep.equal(getBytes(WORD));
        expect(await state.getContractCode(addressOf(HELD))).to.deep.equal(
            CODE
        );
        expect(await state.getAccount(addressOf(LOCAL_ONLY))).to.equal(
            undefined
        );
        expect(state.takeUnprovenCredit()).to.equal(false);
        // no checkpoint is left open to be reverted
        await state.revert();
        expect(await state.getContractCode(addressOf(HELD))).to.deep.equal(
            CODE
        );
    });

    it("forgets the proven state and the misses when told the block moved, and keeps what the call wrote", async function () {
        const state = newState();
        fillHeld(state, false);
        await state.getAccount(addressOf(OTHER));
        await state.putContractStorage(
            addressOf(HELD),
            SLOT,
            getBytes(zeroPadValue("0x09", 32))
        );

        state.forgetProvenState();

        expect(state.takeMisses()).to.deep.equal([]);
        expect(await state.getContractCode(addressOf(HELD))).to.deep.equal(
            new Uint8Array()
        );
        expect(state.takeMisses()[0]).to.deep.include({ code: true });
        expect(
            await state.getContractStorage(addressOf(HELD), SLOT)
        ).to.deep.equal(getBytes(zeroPadValue("0x09", 32)));
    });

    it("forgets the proven state when its caches are cleared", async function () {
        const state = newState();
        fillHeld(state, false);

        state.clearCaches();

        expect(await state.getContractCode(addressOf(HELD))).to.deep.equal(
            new Uint8Array()
        );
    });

    it("keeps the proven state when the block tag is set", async function () {
        const state = newState();
        fillHeld(state, false);

        state.setBlockTag();

        expect(await state.getContractCode(addressOf(HELD))).to.deep.equal(
            CODE
        );
    });

    it("refuses to be copied and to serve a proof", async function () {
        const state = newState();

        expect(() => state.shallowCopy()).to.throw(
            "The light client state cannot be copied"
        );
        let failure: unknown;
        await state.getProof().catch((error: unknown) => (failure = error));
        expect(failure)
            .to.be.instanceOf(Error)
            .with.property(
                "message",
                "The light client state serves no Ethereum proof"
            );
    });
});
