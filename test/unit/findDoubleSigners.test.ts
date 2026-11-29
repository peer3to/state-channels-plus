import Block from "@/models/Block";
import { findDoubleSigners } from "@/stateManager/utils/findDoubleSigners";
import type { Address, ForkId } from "@/types/types";
import * as factory from "@test/factory";
import { expect } from "chai";
import type { ethers } from "ethers";

const FORK_ID = factory.hash() as ForkId;

const addressOf = (wallet: ethers.HDNodeWallet): Address => wallet.address;

describe("Unit: findDoubleSigners", function () {
    it("two different blocks at one height → exactly the signers of both, author or co-signer; a signer of one block only is not one", async function () {
        const [alice, bob, carol, dave] = [1, 2, 3, 4].map(() =>
            factory.randomWallet()
        );
        const first = await factory.coSignedBlock(alice, [bob, carol], {
            forkId: FORK_ID,
            height: 5,
            previousBlockHash: factory.hash()
        });
        const second = await factory.coSignedBlock(dave, [bob, alice], {
            forkId: FORK_ID,
            height: 5,
            previousBlockHash: factory.hash()
        });

        const found = findDoubleSigners(
            first,
            second,
            addressOf(factory.randomWallet())
        );

        expect([...found].sort()).to.deep.equal(
            [addressOf(alice), addressOf(bob)].sort()
        );
    });

    it("the own address signed both blocks → it is not returned", async function () {
        const [alice, bob] = [1, 2].map(() => factory.randomWallet());
        const first = await factory.coSignedBlock(alice, [bob], {
            forkId: FORK_ID,
            height: 5,
            previousBlockHash: factory.hash()
        });
        const second = await factory.coSignedBlock(alice, [bob], {
            forkId: FORK_ID,
            height: 5,
            previousBlockHash: factory.hash()
        });

        expect([
            ...findDoubleSigners(first, second, addressOf(bob))
        ]).to.deep.equal([addressOf(alice)]);
    });

    it("the same signers on blocks at two heights → none", async function () {
        const [alice, bob] = [1, 2].map(() => factory.randomWallet());
        const previousBlockHash = factory.hash();
        const first = await factory.coSignedBlock(alice, [bob], {
            forkId: FORK_ID,
            height: 5,
            previousBlockHash
        });
        const second = await factory.coSignedBlock(alice, [bob], {
            forkId: FORK_ID,
            height: 6,
            previousBlockHash
        });

        expect(
            findDoubleSigners(first, second, addressOf(factory.randomWallet()))
                .size
        ).to.equal(0);
    });

    it("the same signers on blocks at one height of two forks → none", async function () {
        const [alice, bob] = [1, 2].map(() => factory.randomWallet());
        const previousBlockHash = factory.hash();
        const first = await factory.coSignedBlock(alice, [bob], {
            forkId: FORK_ID,
            height: 5,
            previousBlockHash
        });
        const second = await factory.coSignedBlock(alice, [bob], {
            height: 5,
            previousBlockHash,
            forkId: factory.hash()
        });

        expect(
            findDoubleSigners(first, second, addressOf(factory.randomWallet()))
                .size
        ).to.equal(0);
    });

    it("one block met twice, with more confirmations on one copy → none", async function () {
        const [alice, bob] = [1, 2].map(() => factory.randomWallet());
        const first = await factory.coSignedBlock(alice, [], {
            forkId: FORK_ID,
            height: 5,
            previousBlockHash: factory.hash()
        });
        const copy = Block.fromBlockConfirmation(first.blockConfirmationStruct);
        copy.expandSignatures([await copy.sign(bob)]);

        expect(
            findDoubleSigners(first, copy, addressOf(factory.randomWallet()))
                .size
        ).to.equal(0);
    });

    it("a confirmation that recovers no signer on one block → it names nobody and the real signers of both are still found", async function () {
        const [alice, bob] = [1, 2].map(() => factory.randomWallet());
        const first = await factory.coSignedBlock(alice, [bob], {
            forkId: FORK_ID,
            height: 5,
            previousBlockHash: factory.hash()
        });
        const second = await factory.coSignedBlock(alice, [], {
            forkId: FORK_ID,
            height: 5,
            previousBlockHash: factory.hash()
        });
        // a recovery id of 29: the contracts reject it, so it recovers no signer
        second.expandSignatures([`0x${"11".repeat(64)}1d`]);

        expect([
            ...findDoubleSigners(
                first,
                second,
                addressOf(factory.randomWallet())
            )
        ]).to.deep.equal([addressOf(alice)]);
    });
});
