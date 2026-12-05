// @spec-test-coverage-ignore: real double-sign input shared by strategy cases
import { keepFinalPointThrough } from "./ProofOwnerStaging";
import { clientRootFor } from "./RuntimeRootObservation";
import { Status } from "@/types";
import { FraudProofType, toSolidityFraudProofType } from "@/types/sol-enums";
import { Codec, Type } from "@/utils";
import * as factory from "@test/factory";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import type {
    SignedBlockStruct,
    BlockStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { expect } from "chai";

export async function assertSpectatingFraud(
    status: "observer" | "pending" | "participant",
    replay: boolean
) {
    const h = TestSession.getHarness();
    const prepared = await h.scenario.syncSpectatorAndPrepareJoin();
    const victim = status === "participant" ? h.getPeer(0) : prepared.joiner;
    if (status === "pending") {
        await victim.p2pInstance.p2pSigner.joinChannel(
            prepared.confirmation,
            prepared.expectedSnapshotHash,
            prepared.expectedForkId
        );
        expect(await h.control(victim).query.getStatus().request()).to.equal(
            Status.PENDING_PARTICIPANT
        );
    }
    const forkId = h.activeForkId!;
    const stored = await h
        .control(victim)
        .query.getLatestBlockBundle(forkId)
        .request();
    expect(stored, "synced peer retains its latest proved block").to.not.equal(
        null
    );
    // the participant holds the block's predecessor: it is not final yet
    if (status === "participant")
        await keepFinalPointThrough(h, victim.index, stored!.height - 1);
    const signed = Codec.decode(
        stored!.encodedSignedBlock,
        Type.SignedBlock
    ) as SignedBlockStruct;
    const block = Codec.decode(signed.encodedBlock, Type.Block) as BlockStruct;
    // the conflicting block's author signed the stored block too: its
    // author, or a co-signer when that author is the victim (no peer
    // proves its own double sign)
    const doubleSigner =
        stored!.author !== victim.address
            ? stored!.author
            : stored!.confirmationSignerAddresses.find(
                  (address) => address !== victim.address
              )!;
    const author = h.peers.find((peer) => peer.address === doubleSigner)!;
    const encoded = await factory.buildAndEncodeBlock(author.signer, {
        header: {
            channelId: h.channelId,
            forkId,
            transactionCnt: stored!.height,
            participant: author.address
        },
        previousBlockHash: block.previousBlockHash
    });
    const host = clientRootFor(victim.p2pInstance).p2pRuntimeHostRemoteRoot!;
    const result = await h
        .control(victim)
        .validation.runBlockValidation(encoded, {
            strategy: replay ? "spectating" : "active"
        })
        .request();
    expect(result.resultName).to.equal("DISPUTE");
    expect(result.firedHooks).to.include("doubleSignDetected");
    if (status === "observer") {
        expect(result.disputedForkIds).to.deep.equal([]);
        expect(result.fraudProofType).to.equal(null);
        await waitFor(() => host.isClosed, h.event.protocolEventTimeoutMs());
    } else {
        // a co-signer's double sign asks again after the author's verdict
        expect([...new Set(result.disputedForkIds)]).to.deep.equal([forkId]);
        expect(result.fraudProofType).to.equal(
            String(toSolidityFraudProofType(FraudProofType.BlockDoubleSign))
        );
        expect(await h.control(victim).query.getStatus().request()).to.equal(
            status === "pending"
                ? Status.PENDING_PARTICIPANT
                : Status.PARTICIPATING
        );
    }
}

export async function assertObserverHook(
    hook:
        | "wrongGenesisDetected"
        | "invalidStateTransitionDetected"
        | "objectiveInvalidTimestampDetected"
        | "forgedInboundMessageBlockDetected"
        | "blockForkIsDisputed"
) {
    const h = TestSession.getHarness();
    const { joiner } = await h.scenario.syncSpectatorAndPrepareJoin();
    expect(await h.control(joiner).query.getStatus().request()).to.equal(
        Status.SYNCED
    );
    const source = h.getPeer(0);
    const encoded = await factory.buildAndEncodeBlock(source.signer, {
        header: {
            channelId: h.channelId,
            forkId: h.activeForkId!,
            transactionCnt: 0,
            participant: source.address
        }
    });
    const host = clientRootFor(joiner.p2pInstance).p2pRuntimeHostRemoteRoot!;
    const result = await h
        .control(joiner)
        .validation.runBlockValidation(encoded, {
            strategy: "spectating",
            hook
        })
        .request();
    expect(result.firedHooks).to.include(hook);
    expect(result.disputedForkIds).to.deep.equal([]);
    expect(result.fraudProofType).to.equal(null);
    if (hook === "blockForkIsDisputed") {
        expect(result.resultName).to.equal("NOT_READY");
        expect(result.abortCalled).to.equal(false);
        expect(result.restoreQueuedEntryCalled).to.equal(false);
        expect(result.disconnectedAddresses).to.deep.equal([]);
    } else {
        expect(result.resultName).to.equal("DISPUTE");
        expect(result.abortCalled).to.equal(true);
        await waitFor(() => host.isClosed, h.event.protocolEventTimeoutMs());
    }
}
