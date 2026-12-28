// @spec-test-coverage-ignore: exclusively owned node for the mapped race of uploads that replay nothing
import { withBackgroundMining } from "./IsolatedGasUsageFixture";
import { testAccount, withIsolatedHardhatNode } from "./IsolatedHardhatNode";
import MathConsumerFacetArtifact from "../../../artifacts/contracts/V1/examples/MathStateMachine/MathConsumerFacet.sol/MathConsumerFacet.json";
import MathStateMachineArtifact from "../../../artifacts/contracts/V1/examples/MathStateMachine/MathStateMachine.sol/MathStateMachine.json";
import {
    deployFullStack,
    DEFAULT_MAX_CHANNEL_PARTICIPANTS
} from "../../../scripts/V1/deploy";
import type { Bytes } from "@/types/types";
import { SignatureUtils } from "@/utils";
import { withGasHeadroom } from "@/utils/gas";
import { dispute } from "@test/factory";
import { createOpenChannelTestObject } from "@test/test_utils/testHelpers";
import type { DisputeConfirmationStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { expect } from "chai";
import {
    ethers,
    type HDNodeWallet,
    type JsonRpcProvider,
    NonceManager,
    type TransactionReceipt,
    Wallet
} from "ethers";

/** The Math state machine's gas limit, as the unit tests deploy it. */
const STATE_MACHINE_GAS_LIMIT = 500_000;
/**
 * Long enough for every upload to land in a block of its own: a hardhat block
 * here is one second, and the default evidence period would end mid-race.
 */
const EVIDENCE_TIME_SECONDS = 600;
/** Funds one disputer's upload and opens its account on the peer3 chain. */
const DISPUTER_FUNDING = ethers.parseEther("1");

/** The outcome of the race: per upload, in landing order. */
export type UploadRace = {
    /** Each upload's estimate, taken before any of the racing uploads landed. */
    estimates: bigint[];
    receipts: TransactionReceipt[];
};

/**
 * A plain upload (no auditing data, no fraud proof: nothing is replayed) by
 * `disputer` to the window of `forkId`; the first one opens the window.
 */
async function signedUpload(
    channelId: Bytes,
    forkId: Bytes,
    inbound: { hash: Bytes; height: bigint },
    disputer: HDNodeWallet,
    opensWindow: boolean
): Promise<DisputeConfirmationStruct> {
    const signed = await SignatureUtils.signDispute(
        dispute({
            input: {
                channelId,
                forkId,
                disputer: disputer.address,
                latestInboundMessageBlockHash: inbound.hash,
                lastInboundMessageBlockHeight: inbound.height,
                requireExistingDisputeWindow: !opensWindow
            }
        }),
        disputer
    );
    return {
        signedDispute: {
            encodedDispute: signed.encoded,
            signature: signed.signature as Bytes
        },
        signatures: []
    };
}

/**
 * On a node this call owns: a channel of the largest supported participant
 * count, whose first participant opens a dispute window with a plain upload.
 * Every other participant's plain upload to that window is estimated, then
 * each is sent in the reverse order of estimation, with
 * `withGasHeadroom(estimate)`, and sealed in a block of its own, as racing
 * disputers land: the upload estimated first lands last, behind every other
 * disputer.
 */
export async function raceUploadsThatReplayNothing(): Promise<UploadRace> {
    return await withIsolatedHardhatNode(
        async (provider) => {
            provider.pollingInterval = 100;
            const disputers = Array.from(
                { length: DEFAULT_MAX_CHANNEL_PARTICIPANTS },
                () => Wallet.createRandom().connect(provider)
            );
            const { channelManager, channelId, inbound } =
                await withBackgroundMining(provider, () =>
                    openChannel(provider, disputers)
                );
            const forkId = ethers.hexlify(ethers.randomBytes(32));
            const [opener, ...racers] = disputers;
            const opening = await signedUpload(
                channelId,
                forkId,
                inbound,
                opener,
                true
            );
            await withBackgroundMining(provider, async () => {
                await (
                    await channelManager.connect(opener).uploadDispute(opening)
                ).wait();
            });

            const uploads = await Promise.all(
                racers.map((racer) =>
                    signedUpload(channelId, forkId, inbound, racer, false)
                )
            );
            const estimates = await Promise.all(
                racers.map((racer, index) =>
                    channelManager
                        .connect(racer)
                        .uploadDispute.estimateGas(uploads[index])
                )
            );
            const landingOrder = racers.map((_, index) => index).reverse();
            const receipts: TransactionReceipt[] = [];
            for (const index of landingOrder) {
                const response = await channelManager
                    .connect(racers[index])
                    .uploadDispute(uploads[index], {
                        gasLimit: withGasHeadroom(estimates[index])
                    });
                receipts.push(
                    (await withBackgroundMining(provider, () =>
                        response.wait()
                    ))!
                );
            }
            return {
                estimates: landingOrder.map((index) => estimates[index]),
                receipts
            };
        },
        { seal: "manual" }
    );
}

/** Deploys the Math stack and opens one channel of all `participants`. */
async function openChannel(
    provider: JsonRpcProvider,
    participants: HDNodeWallet[]
) {
    const funder = new NonceManager(await testAccount(provider, 0));
    const { contract: channelManager } = await deployFullStack(funder, {
        timeConfig: { evidenceTime: EVIDENCE_TIME_SECONDS },
        stateMachineArtifact: MathStateMachineArtifact,
        consumerFacetArtifact: MathConsumerFacetArtifact,
        stateMachineArgs: [
            STATE_MACHINE_GAS_LIMIT,
            DEFAULT_MAX_CHANNEL_PARTICIPANTS
        ],
        consumerFacetArgs: []
    });
    const fundings = [];
    for (const participant of participants)
        fundings.push(
            await funder.sendTransaction({
                to: participant.address,
                value: DISPUTER_FUNDING
            })
        );
    await Promise.all(fundings.map((funding) => funding.wait()));
    const openChannel = await createOpenChannelTestObject(
        channelManager,
        participants.map(({ address }) => address),
        { channelId: "upload-race" }
    );
    const signed = await Promise.all(
        participants.map((participant) =>
            SignatureUtils.signOpenChannel(openChannel, participant)
        )
    );
    await (
        await channelManager.connect(participants[0]).open({
            encodedOpenChannel: signed[0].encoded,
            signatures: signed.map(({ signature }) => signature as Bytes)
        })
    ).wait();
    const channelId = openChannel.channelId as Bytes;
    const balance = await channelManager.getChannelBalance(channelId);
    expect(
        await channelManager.getSnapshotParticipants(channelId)
    ).to.have.length(DEFAULT_MAX_CHANNEL_PARTICIPANTS);
    return {
        channelManager,
        channelId,
        inbound: {
            hash: balance.latestInboundMessageBlockHash as Bytes,
            height: balance.latestInboundMessageBlockHeight
        }
    };
}
