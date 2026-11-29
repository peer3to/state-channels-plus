import type Block from "@/models/Block";
import FraudProofService from "@/stateManager/utils/FraudProofService";
import Storage from "@/storage";
import { FraudProofType, toSolidityFraudProofType } from "@/types/sol-enums";
import type { ForkId } from "@/types/types";
import { Codec } from "@/utils/Codec";
import * as factory from "@test/factory";
import { recordingLogger } from "@test/fixtures/node/RecordingLogger";
import { expect } from "chai";
import { ethers } from "ethers";

const FORK_ID = factory.hash() as ForkId;

/** The address that signed `block`'s hash with `signature`. */
const signerOf = (block: Block, signature: string) =>
    ethers.verifyMessage(ethers.getBytes(block.hash), signature);

describe("Unit: FraudProofService", function () {
    it("double-sign proofs for two signers of both blocks → one stored proof per signer, each with that signer's own signature on each block", async function () {
        const [alice, bob, carol, dave] = [1, 2, 3, 4].map(() =>
            factory.randomWallet()
        );
        const conflicting = await factory.coSignedBlock(alice, [bob, carol], {
            forkId: FORK_ID,
            height: 5,
            previousBlockHash: factory.hash()
        });
        const original = await factory.coSignedBlock(dave, [bob, alice], {
            forkId: FORK_ID,
            height: 5,
            previousBlockHash: factory.hash()
        });
        const storage = new Storage();
        const service = new FraudProofService(
            storage,
            recordingLogger("warn").logger
        );

        const proofHashes = service.createDoubleSignProofs(
            conflicting,
            original,
            [alice.address, bob.address]
        );

        expect(proofHashes).to.have.lengthOf(2);
        const proofs = proofHashes.map((proofHash) => {
            const stored = storage.fraudProofs.getFraudProofByHash(proofHash)!;
            const proof = Codec.decode(
                stored.encodedProof as string,
                FraudProofType.BlockDoubleSign
            );
            return {
                participant: stored.participant,
                proofType: Number(stored.proofType),
                block1: proof.block1.encodedBlock,
                block1Signer: signerOf(
                    conflicting,
                    proof.block1.signature as string
                ),
                block2: proof.block2.encodedBlock,
                block2Signer: signerOf(
                    original,
                    proof.block2.signature as string
                )
            };
        });
        expect(proofs).to.deep.equal(
            [alice, bob].map(({ address }) => ({
                participant: address,
                proofType: Number(
                    toSolidityFraudProofType(FraudProofType.BlockDoubleSign)
                ),
                block1: conflicting.encode(),
                block1Signer: address,
                block2: original.encode(),
                block2Signer: address
            }))
        );
    });

    it("double-sign proofs for no signer → none is stored", async function () {
        const [alice, bob] = [1, 2].map(() => factory.randomWallet());
        const conflicting = await factory.coSignedBlock(alice, [], {
            forkId: FORK_ID,
            height: 5,
            previousBlockHash: factory.hash()
        });
        const original = await factory.coSignedBlock(bob, [], {
            forkId: FORK_ID,
            height: 5,
            previousBlockHash: factory.hash()
        });
        const storage = new Storage();
        const service = new FraudProofService(
            storage,
            recordingLogger("warn").logger
        );

        const proofHashes = service.createDoubleSignProofs(
            conflicting,
            original,
            []
        );

        expect(proofHashes).to.deep.equal([]);
        expect(
            storage.fraudProofs.getFraudProofsForParticipant(alice.address)
        ).to.deep.equal([]);
        expect(
            storage.fraudProofs.getFraudProofsForParticipant(bob.address)
        ).to.deep.equal([]);
    });
});
