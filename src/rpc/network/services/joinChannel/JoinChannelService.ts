import JoinChannelRpcMethods from "./JoinChannelRpcMethods";
import {
    type JoinCollectionFailure,
    type JoinCollectionFailureReason,
    JoinCollectionError
} from "./JoinCollectionError";
import Clock from "@/Clock";
import type StateSnapshot from "@/models/StateSnapshot";
import type P2PManager from "@/P2PManager";
import ANetworkRpcService from "@/rpc/network/ANetworkRpcService";
import { HandshakeCompletedGuard } from "@/rpc/network/guards";
import type NetworkTransport from "@/transport/NetworkTransport";
import type {
    Address,
    Bytes,
    ChannelId,
    ForkId,
    Hash,
    Signature
} from "@/types/types";
import {
    addressesEqual,
    Codec,
    getChecksumAddress,
    SignatureUtils,
    Type
} from "@/utils";
import { config } from "@/utils/config";
import { errorMessage } from "@/utils/errorMessage";
import type {
    BalanceStruct,
    JoinChannelConfirmationStruct,
    JoinChannelStruct,
    SignedJoinChannelStruct
} from "@typechain-types/contracts/V1/types/DataTypes";

export type PreparedJoinChannelConfirmation = {
    confirmation: JoinChannelConfirmationStruct;
    expectedSnapshotHash: Hash;
    expectedForkId: ForkId;
};

/** A threshold member's countersignature of a join, and the snapshot it is given for. */
export type JoinCountersignature = {
    signature: Signature;
    snapshotHash: Hash;
};

/** One threshold member's countersignature, or why it has none. */
type CountersignatureOutcome =
    | { signature: string }
    | { failure: JoinCollectionFailure };

export default class JoinChannelService extends ANetworkRpcService<JoinChannelRpcMethods> {
    constructor(p2pManager: P2PManager) {
        super(
            p2pManager.rpcRouter,
            p2pManager.stateManager.logger.child({
                component: "JoinChannelService"
            })
        );
        this.guards = [new HandshakeCompletedGuard(this)];
    }

    public createRPCMethods(
        transport: NetworkTransport
    ): JoinChannelRpcMethods {
        return new JoinChannelRpcMethods(transport, this);
    }

    public async prepareJoinChannelConfirmation(
        balance: BalanceStruct
    ): Promise<PreparedJoinChannelConfirmation> {
        const chainTime = await Clock.getBlockchainTime();
        return this.collectJoinChannelConfirmation({
            channelId: this.p2pManager.stateManager.channelId,
            participant: this.p2pManager.stateManager.signerAddress,
            balance,
            deadlineTimestamp: BigInt(
                chainTime.timestamp + config.JOIN_CHANNEL_DEADLINE_SECONDS
            )
        });
    }

    public async collectJoinChannelConfirmation(
        joinChannel: JoinChannelStruct
    ): Promise<PreparedJoinChannelConfirmation> {
        const sm = this.p2pManager.stateManager;
        if (!addressesEqual(joinChannel.participant, sm.signerAddress)) {
            throw new Error(
                "collectJoinChannelConfirmation: participant must be the local signer"
            );
        }

        const initialChainTime = await Clock.getBlockchainTime();
        if (
            Number(joinChannel.deadlineTimestamp) <= initialChainTime.timestamp
        ) {
            throw new Error("collectJoinChannelConfirmation: join expired");
        }

        const { encoded, signature } = await SignatureUtils.signJoinChannel(
            joinChannel,
            sm.signer
        );
        const signedJoinChannel: SignedJoinChannelStruct = {
            encodedJoinChannel: encoded,
            signature: String(signature)
        };
        const channelId = String(joinChannel.channelId) as ChannelId;
        for (let retries = 0; ; retries++) {
            try {
                return await this.collectForSnapshot(
                    joinChannel,
                    signedJoinChannel,
                    await sm.agreementManager.readChainSnapshot(channelId)
                );
            } catch (error) {
                if (
                    !(error instanceof JoinCollectionError) ||
                    !error.isSnapshotRace() ||
                    retries === sm.storage.queues.maxChannelParticipants ||
                    !this.hasTimeForAnotherRound(joinChannel)
                )
                    throw error;
                this.logger.info(
                    "A member signed the join for another snapshot; collecting again after a block",
                    { failures: error.failures }
                );
            }
            // within a block every peer's chain view shows the same snapshot
            await new Promise<void>((resolve) => {
                sm.timeoutManager.scheduleTask(
                    resolve,
                    Clock.getBlockSpanMs(1),
                    "join collection for a moved snapshot"
                );
            });
        }
    }

    public async signJoinRequest(
        transport: NetworkTransport,
        encodedSignedJoinChannel: string
    ): Promise<JoinCountersignature> {
        const peerAddress = transport.peerAddress;
        if (!peerAddress) {
            throw new Error("requestJoinSignature: missing peer address");
        }
        const signedJoinChannel = Codec.decode(
            encodedSignedJoinChannel,
            Type.SignedJoinChannel
        );
        const encodedJoinChannel = String(signedJoinChannel.encodedJoinChannel);
        const joinChannel = Codec.decode(encodedJoinChannel, Type.JoinChannel);
        const signer = SignatureUtils.getSignerAddress(
            encodedJoinChannel,
            String(signedJoinChannel.signature) as Signature
        );
        if (
            !addressesEqual(signer, joinChannel.participant) ||
            !addressesEqual(peerAddress, joinChannel.participant)
        ) {
            throw new Error(
                "requestJoinSignature: invalid participant signature"
            );
        }

        const sm = this.p2pManager.stateManager;
        if (joinChannel.channelId !== sm.channelId) {
            throw new Error("requestJoinSignature: channel mismatch");
        }
        // the contract checks the deadline again at submission
        if (Number(joinChannel.deadlineTimestamp) < Clock.getTimeInSeconds()) {
            throw new Error("requestJoinSignature: join expired");
        }

        // The signature admits the joiner only while the chain holds this
        // snapshot: a member removed later cannot join with it. The snapshot is
        // the one this member reads, never one the joiner names: a joiner can
        // predict the snapshot after its own exit.
        const [isInThresholdSet, snapshot] = await Promise.all([
            sm.membershipService.isSignerInThresholdSet(),
            sm.agreementManager.readChainSnapshot()
        ]);
        if (!isInThresholdSet) {
            throw new Error(
                "requestJoinSignature: local signer not in threshold"
            );
        }

        try {
            await sm.diamondStateMachine.requirePositiveBalance(
                joinChannel.balance,
                "join balance"
            );
        } catch (error) {
            this.p2pManager.disconnectAndBlacklistPeerByEvmAddress(peerAddress);
            throw error;
        }

        // TODO: add a configurable admission filter.
        const signature = await SignatureUtils.countersignJoin(
            encodedJoinChannel,
            snapshot.hash,
            sm.signer
        );
        return { signature: String(signature), snapshotHash: snapshot.hash };
    }

    /**
     * One collection round: every threshold member's countersignature over
     * the signed join for `snapshot`, which the confirmation is pinned to.
     */
    private async collectForSnapshot(
        joinChannel: JoinChannelStruct,
        signedJoinChannel: SignedJoinChannelStruct,
        snapshot: StateSnapshot
    ): Promise<PreparedJoinChannelConfirmation> {
        const sm = this.p2pManager.stateManager;
        const expectedSnapshotHash = snapshot.hash;
        const expectedForkId = snapshot.forkID;
        const thresholdParticipants =
            await sm.membershipService.getOnChainThresholdSet(
                String(joinChannel.channelId) as ChannelId
            );
        const localAddress = String(sm.signerAddress);

        await this.waitForThresholdReachability(
            thresholdParticipants.map(String),
            localAddress
        );

        const chainTime = await Clock.getBlockchainTime();
        const remainingSeconds =
            Number(joinChannel.deadlineTimestamp) - chainTime.timestamp;
        if (remainingSeconds <= 0) {
            throw new Error("collectJoinChannelConfirmation: join expired");
        }
        const timeoutMs = Math.min(
            sm.timeConfig.agreementTime * 1000,
            remainingSeconds * 1000
        );
        const encodedJoinChannel = signedJoinChannel.encodedJoinChannel;
        const encodedSignedJoinChannel = String(
            Codec.encode(signedJoinChannel, Type.SignedJoinChannel)
        );
        const outcomes = await Promise.all(
            thresholdParticipants.map(
                async (participant): Promise<CountersignatureOutcome> =>
                    addressesEqual(participant, localAddress)
                        ? {
                              signature: String(
                                  await SignatureUtils.countersignJoin(
                                      encodedJoinChannel,
                                      expectedSnapshotHash,
                                      sm.signer
                                  )
                              )
                          }
                        : this.requestCountersignature(
                              participant,
                              encodedJoinChannel,
                              encodedSignedJoinChannel,
                              expectedSnapshotHash,
                              timeoutMs
                          )
            )
        );
        // every member's outcome is in, so the error names each missing one
        const signatures: string[] = [];
        const failures: JoinCollectionFailure[] = [];
        for (const outcome of outcomes) {
            if ("failure" in outcome) failures.push(outcome.failure);
            else signatures.push(outcome.signature);
        }
        if (failures.length > 0) throw new JoinCollectionError(failures);

        return {
            confirmation: {
                signedJoinChannel,
                signatures
            },
            expectedSnapshotHash,
            expectedForkId
        };
    }

    /**
     * One threshold member's countersignature. A failed request or a wrong
     * signer is that member's failure; it does not end the other requests.
     */
    private async requestCountersignature(
        participant: Address,
        encodedJoinChannel: Bytes,
        encodedSignedJoinChannel: string,
        expectedSnapshotHash: Hash,
        timeoutMs: number
    ): Promise<CountersignatureOutcome> {
        const failure = (
            reason: JoinCollectionFailureReason,
            detail: string
        ): CountersignatureOutcome => ({
            failure: {
                participant: getChecksumAddress(participant),
                reason,
                detail
            }
        });
        let response: JoinCountersignature;
        try {
            response = await this.remoteRpc.joinChannelService
                .requestJoinSignature(encodedSignedJoinChannel)
                .request(participant, { timeoutMs });
        } catch (error) {
            return failure("no-answer", errorMessage(error));
        }
        let signature: string;
        let recovered: Address;
        try {
            // a member can answer with anything, also with no object at all
            signature = String(response.signature);
            recovered = SignatureUtils.getJoinCountersigner(
                encodedJoinChannel,
                response.snapshotHash,
                signature
            );
        } catch (error) {
            return failure("wrong-signer", errorMessage(error));
        }
        if (!addressesEqual(recovered, participant))
            return failure("wrong-signer", `signed by ${recovered}`);
        if (response.snapshotHash !== expectedSnapshotHash)
            return failure(
                "other-snapshot",
                `signed for ${response.snapshotHash}`
            );
        return { signature };
    }

    /**
     * Whether the join outlives the wait for a block and the longest round
     * after it: the reachability grace and one answer window.
     */
    private hasTimeForAnotherRound(joinChannel: JoinChannelStruct): boolean {
        return (
            Number(joinChannel.deadlineTimestamp) - Clock.getTimeInSeconds() >
            Clock.getBlockSpanMs(1) / 1000 +
                this.getReachabilityGraceSeconds() +
                this.p2pManager.stateManager.timeConfig.agreementTime
        );
    }

    private async waitForThresholdReachability(
        thresholdParticipants: string[],
        localAddress: string
    ): Promise<void> {
        const getUnreachable = () =>
            thresholdParticipants.filter(
                (participant) =>
                    !addressesEqual(participant, localAddress) &&
                    !this.p2pManager.profileManager.getTransportByEvmAddress(
                        participant
                    )
            );
        const isReady = () => getUnreachable().length === 0;
        if (isReady()) return;

        const timedOut = new AbortController();
        const timeout =
            this.p2pManager.stateManager.timeoutManager.scheduleTask(
                () => timedOut.abort(),
                this.getReachabilityGraceSeconds() * 1000,
                "join threshold participant reachability"
            );
        const handshake = await this.p2pManager.stateManager.events.next(
            "p2pEventHooks",
            "handshakeCompleted",
            isReady,
            timedOut.signal
        );
        this.p2pManager.stateManager.timeoutManager.cancelTask(timeout);
        if (!handshake)
            throw new JoinCollectionError(
                getUnreachable().map((participant) => ({
                    participant: getChecksumAddress(participant),
                    reason: "unreachable",
                    detail: "no transport after the reachability grace"
                }))
            );
    }

    /** How long a collection waits for a threshold member that is not connected. */
    private getReachabilityGraceSeconds(): number {
        return this.p2pManager.stateManager.timeConfig.agreementTime * 2;
    }
}
