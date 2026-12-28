import DisputeAgreementRpcMethods from "./DisputeAgreementRpcMethods";
import type {
    BuiltDispute,
    MergedDispute
} from "@/disputeManager/DisputeBuilder";
import { ChainReadFailedError } from "@/evm/p2pRuntime/rpcNodes/ChainReadFailedError";
import { Block } from "@/models";
import type P2PManager from "@/P2PManager";
import ANetworkRpcService from "@/rpc/network/ANetworkRpcService";
import { HandshakeCompletedGuard } from "@/rpc/network/guards";
import DisputeValidationService from "@/stateManager/dispute/DisputeValidationService";
import { SourceEligibility } from "@/stateManager/membership/MembershipService";
import type StateManager from "@/stateManager/StateManager";
import { DisputeFraudProofStorage } from "@/storage/DisputeFraudProofStorage";
import { BlockOrigin } from "@/storage/QueueStorage";
import NetworkTransport from "@/transport/NetworkTransport";
import type { DisputeView } from "@/types";
import { isHigher } from "@/types/channelHeight";
import { isCommittedParticipantStatus } from "@/types/flags";
import { Address, Bytes, ForkId, Hash, Signature } from "@/types/types";
import {
    Codec,
    DetachedPromises,
    getChecksumAddress,
    hash,
    SignatureUtils,
    Type
} from "@/utils";
import { config } from "@/utils/config";
import { errorMessage } from "@/utils/errorMessage";
import { LoggerUtils } from "@/utils/LoggerUtils";
import type {
    DisputeConfirmationStruct,
    DisputeStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import { type BytesLike, dataLength, isBytesLike, isHexString } from "ethers";

/** A member sends one view and one signature a round, and one replacement of each. */
const MAX_MESSAGES_PER_MEMBER = 2;

type PeerSignature = { disputeHash: Hash; signature: Signature };

/** A member's latest view: `isJudged` once its audit ended or it was dropped, `dispute` when it is valid. */
type MemberView = {
    viewHashes: Hash[];
    isJudged: boolean;
    dispute?: DisputeStruct;
};

/** A merged dispute with the signature of every required member. */
export type FinalDispute = {
    dispute: DisputeStruct;
    confirmation: DisputeConfirmationStruct;
};

/** The dispute round of one fork, kept until this node deletes the fork or another fork's round starts. */
type Round = {
    forkId: ForkId;
    /** the required members, read when the round starts and again when they can have changed */
    members?: Promise<Address[]>;
    /** senders the chain does not list as required, with their latest view: it is taken again when the members change */
    outsiders: Map<Address, Bytes | undefined>;
    /** by sender: its membership check in progress */
    memberChecks: Map<Address, Promise<boolean>>;
    startedAtMs?: number;
    /** our latest view, and the members it went to */
    ours?: { encodedView: Bytes; recipients: Set<Address> };
    /** nobody waits for signatures any more: `agreementTime` ran out, the fork got a window or our chain point came */
    isWaitOver: boolean;
    isChainPointReached: boolean;
    /** a final dispute is on chain, or this node left the settled fork */
    isFinalOnChain: boolean;
    /** by author, our own view included */
    views: Map<Address, MemberView>;
    /** by signer */
    signatures: Map<Address, PeerSignature[]>;
    /** the merged disputes we signed */
    signed: MergedDispute[];
    final?: FinalDispute;
    /** hashes of the final disputes the chain did not take: never complete again */
    refused: Set<Hash>;
    /** whether the final dispute settled the fork, once its upload ended */
    upload?: Promise<boolean>;
    waiters: Set<() => void>;
    isAdvancing: boolean;
    isAdvanceDue: boolean;
};

/**
 * The negotiation of a final dispute. The members share their views of a
 * fork, each audits every view and builds the merged dispute with the same
 * rule (`DisputeBuilder.buildMerged`), and signs only what it built. With
 * every required signature the dispute manager uploads the final dispute;
 * without them the on-chain dispute process runs.
 */
class DisputeAgreementService extends ANetworkRpcService<DisputeAgreementRpcMethods> {
    private round?: Round;
    /** by sender: its latest view of a fork this node has not installed yet */
    private readonly earlyViews = new Map<
        Address,
        { forkId: ForkId; encodedView: Bytes }
    >();

    constructor(p2pManager: P2PManager) {
        super(
            p2pManager.rpcRouter,
            p2pManager.stateManager.logger.child({
                component: "DisputeAgreementService"
            })
        );
        this.guards = [new HandshakeCompletedGuard(this)];
    }

    public createRPCMethods(
        transport: NetworkTransport
    ): DisputeAgreementRpcMethods {
        return new DisputeAgreementRpcMethods(transport, this);
    }

    /**
     * Shares `ours` and waits for a final dispute, for `agreementTime` at
     * most. True once a final dispute settled the fork or this node left it;
     * false when our own dispute is due. A fork has one round: a later call reads its result,
     * after it shared what our view gained since.
     */
    public async negotiate(
        forkId: ForkId,
        ours: BuiltDispute
    ): Promise<boolean> {
        if (!this.isNegotiable(forkId))
            return !this.stateManager.isActiveFork(forkId);
        const round = this.openRound(forkId);
        await this.share(forkId, ours, true);
        await this.waitUntil(
            round,
            () => round.isWaitOver || round.upload !== undefined,
            this.agreementTimeMs
        );
        round.isWaitOver = true;
        return round.isFinalOnChain || ((await round.upload) ?? false);
    }

    /**
     * Sends our view of `forkId` to the required members, once a round;
     * `isReplacement` sends another one after it. A fork this node left
     * meanwhile gets none.
     */
    public async share(
        forkId: ForkId,
        ours: BuiltDispute,
        isReplacement = false
    ): Promise<void> {
        if (!this.isNegotiable(forkId)) return;
        const round = this.openRound(forkId);
        const me = this.stateManager.signerAddress;
        const sent = round.views.get(me)?.viewHashes ?? [];
        const encodedView = Codec.encode(
            {
                dispute: ours.dispute,
                auditingData: ours.auditingData,
                fraudProofs: ours.fraudProofsToApply
            },
            Type.DisputeView
        );
        const viewHash = hash(encodedView);
        if (
            sent.length >= (isReplacement ? MAX_MESSAGES_PER_MEMBER : 1) ||
            sent.includes(viewHash)
        )
            return;
        round.views.set(me, {
            viewHashes: [...sent, viewHash],
            isJudged: true,
            dispute: ours.dispute
        });
        round.ours = { encodedView, recipients: new Set([me]) };
        this.start(round);
        this.logger.info("Dispute view shared", {
            ...LoggerUtils.getDisputeViewMetadata(encodedView, ours.dispute),
            isReplacement
        });
        await this.sendView(round);
        this.requestAdvance(round);
    }

    /**
     * The window of `forkId` changed: a dispute came, passed its audit or was
     * killed. Nobody waits for signatures; a final dispute settles the fork.
     */
    public onWindowChanged(forkId: ForkId, isFinal: boolean): void {
        // it can come before our negotiation opens the round
        if (!this.isNegotiable(forkId)) return;
        const round = this.openRound(forkId);
        round.isWaitOver = true;
        if (isFinal) round.isFinalOnChain = true;
        this.wake(round);
        this.requestAdvance(round);
    }

    /**
     * The chain's required members can have changed: a slash, a join or a
     * snapshot. A new member gets our view, and a view it sent before we knew
     * it is taken again.
     */
    public onMembersChanged(): void {
        const { round } = this;
        if (!round) return;
        const outsiders = [...round.outsiders];
        round.outsiders.clear();
        // a check in progress reads the older set: a new list makes it start again
        if (round.members || round.memberChecks.size > 0) {
            round.members = this.readMembers();
            DetachedPromises.observeFatal(this.sendView(round));
            this.requestAdvance(round);
        }
        for (const [sender, encodedView] of outsiders)
            if (encodedView !== undefined)
                DetachedPromises.observeFatal(
                    this.takeView(sender, round.forkId, encodedView)
                );
    }

    /** The active fork is installed: the views of it that came before are taken. */
    public onForkInstalled(): void {
        const early = [...this.earlyViews];
        this.earlyViews.clear();
        for (const [sender, { forkId, encodedView }] of early)
            DetachedPromises.observeFatal(
                this.takeView(sender, forkId, encodedView)
            );
    }

    /** Our chain point as the next writer of `forkId` came: our upload waits for nobody. */
    public onChainPoint(forkId: ForkId): void {
        // it can come before our negotiation opens the round
        if (!this.isNegotiable(forkId)) return;
        const round = this.openRound(forkId);
        round.isWaitOver = true;
        round.isChainPointReached = true;
        this.wake(round);
    }

    public hasFinal(forkId: ForkId): boolean {
        return this.roundOf(forkId)?.final !== undefined;
    }

    public isFinalOnChain(forkId: ForkId): boolean {
        return this.roundOf(forkId)?.isFinalOnChain ?? false;
    }

    /** Leaves the named disputer `delayMs` to upload the final dispute; ends early once it is on chain or our chain point came. */
    public async waitForFinalOnChain(
        forkId: ForkId,
        delayMs: number
    ): Promise<void> {
        const round = this.roundOf(forkId);
        if (!round) return;
        await this.waitUntil(
            round,
            () => round.isFinalOnChain || round.isChainPointReached,
            delayMs
        );
    }

    /** This node leaves the settled fork: whoever still waits for its round goes on. */
    public dropRound(forkId: ForkId): void {
        const round = this.roundOf(forkId);
        if (!round) return;
        round.isWaitOver = true;
        round.isFinalOnChain = true;
        this.round = undefined;
        this.wake(round);
    }

    /**
     * A view of `forkId` from `sender`: audited when the sender is a required
     * member with a view left to send. A view dropped before its audit counts
     * too. A view of a fork this node left counts for nothing; one of a fork
     * it has not installed yet waits for the install.
     */
    public async takeView(
        sender: Address,
        forkId: ForkId,
        encodedView: Bytes
    ): Promise<void> {
        if (!isHexString(forkId, 32) || !isBytesLike(encodedView)) return;
        if (!this.stateManager.isActiveFork(forkId))
            return this.keepEarlyView(sender, forkId, encodedView);
        if (!this.isNegotiable(forkId)) return;
        const round = this.openRound(forkId);
        if (!this.hasViewLeft(round, sender)) return;
        if (!(await this.isMember(round, sender)))
            return this.keepOutsiderView(round, sender, encodedView);
        const viewHash = hash(encodedView);
        const earlier = round.views.get(sender);
        const taken = earlier?.viewHashes ?? [];
        // read again: another view of the sender can have come meanwhile
        if (!this.hasViewLeft(round, sender) || taken.includes(viewHash))
            return;
        const viewHashes = [...taken, viewHash];
        const view = this.tryDecodeView(sender, forkId, encodedView);
        if (!view) {
            // the audit of the earlier view can still run: its slot stays
            if (earlier) earlier.viewHashes = viewHashes;
            else {
                // nobody waits for it: the others merge without it
                round.views.set(sender, { viewHashes, isJudged: true });
                this.requestAdvance(round);
            }
            return;
        }
        const slot: MemberView = { viewHashes, isJudged: false };
        round.views.set(sender, slot);
        const metadata = LoggerUtils.getDisputeViewMetadata(
            encodedView,
            view.dispute
        );
        this.logger.info("Dispute view received", { sender, ...metadata });
        const [isValid] = await Promise.all([
            this.isViewValid(sender, view, metadata),
            this.answer(round)
        ]);
        slot.isJudged = true;
        if (isValid) {
            slot.dispute = view.dispute;
            await this.takeNewerBlocks(forkId, view.dispute);
        }
        this.requestAdvance(round);
    }

    /**
     * A signature from `sender`; it is verified against the merged disputes we
     * built. A member signs only after it has our view, so a round we did not
     * start has none.
     */
    public async takeSignature(
        sender: Address,
        forkId: ForkId,
        signature: PeerSignature
    ): Promise<void> {
        const round = this.roundOf(forkId);
        if (round?.startedAtMs === undefined || !this.isNegotiable(forkId))
            return;
        if (!(await this.isMember(round, sender))) return;
        const taken = round.signatures.get(sender) ?? [];
        if (taken.length >= MAX_MESSAGES_PER_MEMBER) return;
        round.signatures.set(sender, [...taken, signature]);
        this.requestAdvance(round);
    }

    /** Keeps one view a sender, of a known member and within the size limit. */
    private keepEarlyView(
        sender: Address,
        forkId: ForkId,
        encodedView: Bytes
    ): void {
        const { membershipService } = this.stateManager;
        if (
            this.stateManager.isLeftFork(forkId) ||
            dataLength(encodedView) > config.MAX_SYNC_ANSWER_BYTES ||
            membershipService.getCachedSourceEligibility(sender) !==
                SourceEligibility.ELIGIBLE
        )
            return;
        this.logger.info("Dispute view of a later fork kept", {
            sender,
            forkId
        });
        this.earlyViews.set(sender, { forkId, encodedView });
    }

    /** Keeps one view a sender, of as many senders as a channel has seats. */
    private keepOutsiderView(
        round: Round,
        sender: Address,
        encodedView: Bytes
    ): void {
        const { outsiders } = round;
        const { maxChannelParticipants } = this.stateManager.storage.queues;
        if (
            dataLength(encodedView) > config.MAX_SYNC_ANSWER_BYTES ||
            (outsiders.get(sender) === undefined &&
                [...outsiders.values()].filter((view) => view !== undefined)
                    .length >= maxChannelParticipants)
        )
            return;
        outsiders.set(sender, encodedView);
    }

    private get stateManager(): StateManager {
        return this.p2pManager.stateManager;
    }

    private isNegotiable(forkId: ForkId): boolean {
        return (
            this.stateManager.isActiveFork(forkId) &&
            isCommittedParticipantStatus(this.stateManager.status)
        );
    }

    private roundOf(forkId: ForkId): Round | undefined {
        return this.round?.forkId === forkId ? this.round : undefined;
    }

    /** The round of the active fork `forkId`; the round of a fork this node left ends. */
    private openRound(forkId: ForkId): Round {
        const current = this.roundOf(forkId);
        if (current) return current;
        if (this.round) this.dropRound(this.round.forkId);
        return (this.round = {
            forkId,
            outsiders: new Map(),
            memberChecks: new Map(),
            isWaitOver: false,
            isChainPointReached: false,
            isFinalOnChain: false,
            views: new Map(),
            signatures: new Map(),
            signed: [],
            refused: new Set(),
            waiters: new Set(),
            isAdvancing: false,
            isAdvanceDue: false
        });
    }

    /** The round starts with our first view. */
    private start(round: Round): void {
        if (round.startedAtMs !== undefined) return;
        round.startedAtMs = Date.now();
        round.members = this.readMembers();
    }

    /** Sends our latest view to every required member that has not got it. */
    private async sendView(round: Round): Promise<void> {
        const members = await round.members!;
        const { ours } = round;
        if (!ours || !this.isNegotiable(round.forkId)) return;
        const receivers = members.filter(
            (member) => !ours.recipients.has(member)
        );
        if (receivers.length === 0) return;
        for (const receiver of receivers) ours.recipients.add(receiver);
        this.remoteRpc.disputeAgreementService
            .shareView(round.forkId, ours.encodedView)
            .sendMultiple(receivers);
    }

    private hasViewLeft(round: Round, sender: Address): boolean {
        const sent = round.views.get(sender)?.viewHashes.length ?? 0;
        return sent < MAX_MESSAGES_PER_MEMBER;
    }

    private get agreementTimeMs(): number {
        return this.stateManager.timeConfig.agreementTime * 1000;
    }

    private async readMembers(): Promise<Address[]> {
        const { stateChannelManagerContract, channelId } = this.stateManager;
        const members =
            await stateChannelManagerContract.getOnChainThresholdSet(channelId);
        return members.map(getChecksumAddress);
    }

    /** Whether `sender` is a required member; its messages of one burst share one check. */
    private isMember(round: Round, sender: Address): Promise<boolean> {
        const running = round.memberChecks.get(sender);
        if (running) return running;
        const check = this.checkMember(round, sender).finally(() =>
            round.memberChecks.delete(sender)
        );
        round.memberChecks.set(sender, check);
        return check;
    }

    private async checkMember(round: Round, sender: Address): Promise<boolean> {
        if (round.outsiders.has(sender)) return false;
        if (round.startedAtMs !== undefined) {
            if ((await round.members!).includes(sender)) return true;
        }
        // before the round starts, and for a join on chain whose event we
        // have not seen; without the sender the kept list stands
        const kept = round.members;
        const members = this.readMembers();
        await members;
        // a slash or join came during our read: the newer list decides
        if (round.members !== kept) return this.checkMember(round, sender);
        if (!(await members).includes(sender)) {
            round.outsiders.set(sender, undefined);
            return false;
        }
        round.members = members;
        await this.sendView(round);
        return true;
    }

    /** We signed and no final dispute is on its way: our own dispute is due. */
    private fallBack(round: Round): void {
        if (
            round.signed.length === 0 ||
            round.final ||
            round.isFinalOnChain ||
            this.round !== round ||
            !this.isNegotiable(round.forkId)
        )
            return;
        this.logger.info("No final dispute in time: our own dispute is due", {
            forkId: round.forkId
        });
        round.isWaitOver = true;
        this.stateManager.disputeManager.requestDispute(round.forkId);
    }

    private wake(round: Round): void {
        for (const check of [...round.waiters]) check();
    }

    /** Resolves once `isDone` holds, checked at every change of the round, or after `delayMs`. */
    private waitUntil(
        round: Round,
        isDone: () => boolean,
        delayMs?: number
    ): Promise<void> {
        return new Promise((resolve) => {
            const { timeoutManager } = this.stateManager;
            const finish = () => {
                round.waiters.delete(check);
                if (timer) timeoutManager.cancelTask(timer);
                resolve();
            };
            const check = () => {
                if (isDone()) finish();
            };
            const timer =
                delayMs === undefined
                    ? undefined
                    : timeoutManager.scheduleTask(
                          finish,
                          delayMs,
                          `dispute agreement wait - fork ${round.forkId}`
                      );
            round.waiters.add(check);
            check();
        });
    }

    /**
     * Whoever receives a view answers with its own, built without a freeze.
     * A failure is ours, never the sender's.
     */
    private async answer(round: Round): Promise<void> {
        if (round.views.has(this.stateManager.signerAddress)) return;
        try {
            const ours =
                await this.stateManager.disputeManager.disputeBuilder.constructDispute(
                    round.forkId
                );
            if (ours) await this.share(round.forkId, ours);
        } catch (error) {
            this.stateManager.toFatal(error);
        }
    }

    /** The size, the fork and the committed hash are checked before the audit; no answer goes to a bad view. */
    private tryDecodeView(
        sender: Address,
        forkId: ForkId,
        encodedView: Bytes
    ): DisputeView | undefined {
        let reason: string;
        try {
            const bytes = dataLength(encodedView);
            if (bytes > config.MAX_SYNC_ANSWER_BYTES)
                throw new Error(`the view is ${bytes} bytes`);
            const view = Codec.decode(encodedView, Type.DisputeView);
            const { input } = view.dispute;
            const violation =
                this.stateManager.stateProof.findAdmissionViolation(
                    input.stateProof
                );
            if (input.channelId !== this.stateManager.channelId)
                reason = "another channel";
            else if (input.forkId !== forkId) reason = "another fork";
            else if (input.disputer !== sender) reason = "another author";
            else if (
                input.selfRemovals.some((leaver) => leaver !== sender) ||
                input.selfRemovals.length > 1
            )
                reason = "it lists another member's leave";
            else if (violation) reason = violation;
            else if (
                hash(
                    Codec.encode(view.auditingData, Type.DisputeAuditingData)
                ) !== input.disputeAuditingDataHash
            )
                reason = "other auditing data than it commits";
            else return view;
        } catch (error) {
            reason = errorMessage(error);
        }
        this.logger.info("Dispute view dropped", { sender, reason });
        return undefined;
    }

    /**
     * Whether a peer's view passes the audit. A view its author built from
     * old data, or one we cannot audit, is dropped without a penalty: only a
     * failed chain read is ours.
     */
    private async isViewValid(
        sender: Address,
        view: DisputeView,
        metadata: ReturnType<typeof LoggerUtils.getDisputeViewMetadata>
    ): Promise<boolean> {
        const startedAtMs = Date.now();
        let reason: string | undefined;
        try {
            if (!(await this.areSlashesProven(view)))
                reason = "a listed slash is not proven";
            else if (
                // its counters go to a store of their own, never to a kill
                (await new DisputeValidationService(
                    this.stateManager,
                    new DisputeFraudProofStorage()
                ).audit(view.dispute, view.auditingData)) !== true
            )
                reason = "the audit found a fault";
        } catch (error) {
            if (error instanceof ChainReadFailedError) throw error;
            reason = errorMessage(error);
        }
        this.logger.info("Dispute view audited", {
            sender,
            ...metadata,
            isValid: reason === undefined,
            reason,
            durationMs: Date.now() - startedAtMs
        });
        return reason === undefined;
    }

    /**
     * Every listed slash is on chain, or proven by a fraud proof of the view
     * that the chain accepts now. Each proof is judged alone, and an accepted
     * one is kept: our own dispute carries it too.
     */
    private async areSlashesProven({
        dispute,
        fraudProofs
    }: DisputeView): Promise<boolean> {
        const { onChainSlashes } = dispute.input;
        if (onChainSlashes.length === 0) return true;
        const { stateChannelManagerContract, channelId, storage } =
            this.stateManager;
        const slashed = new Set<Address>(
            (
                await stateChannelManagerContract.getOnChainSlashedParticipants(
                    channelId
                )
            ).map(getChecksumAddress)
        );
        // one proof a listed slash at most; the view can carry proofs against
        // members that left, which it does not list
        for (const listed of onChainSlashes) {
            const address = getChecksumAddress(String(listed));
            if (slashed.has(address)) continue;
            const fraudProof = fraudProofs.find(({ slashes }) =>
                slashes.some(
                    (offender) =>
                        getChecksumAddress(String(offender)) === address
                )
            );
            if (
                !fraudProof ||
                !(await this.stateManager.disputeManager.disputeBuilder.isFraudProofAccepted(
                    fraudProof
                ))
            )
                return false;
            storage.fraudProofs.storeFraudProof(fraudProof);
            for (const offender of fraudProof.slashes)
                slashed.add(getChecksumAddress(String(offender)));
        }
        return true;
    }

    /** The blocks of an audited view above our tip enter our proof, while it is open, as any other block does. */
    private async takeNewerBlocks(
        forkId: ForkId,
        dispute: DisputeStruct
    ): Promise<void> {
        const { stateProof, storage, blockQueueManager } = this.stateManager;
        const run =
            dispute.input.stateProof.milestones.at(-1)?.blockConfirmations ??
            [];
        for (const confirmation of run) {
            if (storage.disputes.didIDispute(forkId)) return;
            const block = Block.tryFromBlockConfirmation(confirmation);
            const tip = stateProof.getTip(forkId);
            if (block && tip && isHigher(block, tip.block))
                await blockQueueManager.ingestBlockConfirmation(confirmation, {
                    origin: BlockOrigin.PROOF
                });
        }
    }

    /** Merges, signs and completes with what the round holds; one run at a time, a change meanwhile runs it again. */
    private requestAdvance(round: Round): void {
        round.isAdvanceDue = true;
        if (round.isAdvancing) return;
        round.isAdvancing = true;
        DetachedPromises.observeFatal(
            (async () => {
                try {
                    while (round.isAdvanceDue) {
                        round.isAdvanceDue = false;
                        await this.advance(round);
                    }
                } finally {
                    round.isAdvancing = false;
                }
            })()
        );
    }

    private async advance(round: Round): Promise<void> {
        const isOpen = () =>
            this.round === round &&
            !round.final &&
            !round.isFinalOnChain &&
            this.isNegotiable(round.forkId);
        if (!isOpen() || !round.members) return;
        const members = await round.members;
        const merged = await this.tryMerge(round, members);
        if (!isOpen()) return;
        if (
            merged &&
            !round.signed.some(
                ({ disputeHash }) => disputeHash === merged.disputeHash
            )
        )
            await this.trySign(round, members, merged);
        const final = this.findFinal(round, members);
        if (!final || !isOpen()) return;
        round.final = final;
        this.logger.info("Every required member signed the dispute", {
            forkId: round.forkId,
            disputeHash: hash(final.confirmation.signedDispute.encodedDispute),
            durationMs: Date.now() - round.startedAtMs!
        });
        const upload = this.stateManager.disputeManager.uploadFinal(final);
        round.upload = upload;
        this.wake(round);
        DetachedPromises.observeFatal(
            upload.then((isSettled) => {
                if (isSettled) return;
                // another merged dispute of the same outcome can still
                // complete, as one with another base author
                round.refused.add(
                    hash(final.confirmation.signedDispute.encodedDispute)
                );
                round.final = undefined;
                round.upload = undefined;
                round.isWaitOver = true;
                this.requestAdvance(round);
                this.stateManager.disputeManager.requestDispute(round.forkId);
            })
        );
    }

    /**
     * The merged dispute of the required members' valid views, once the view
     * of each that no view slashes is judged, and with slashes every standing
     * dispute of the window too: one of a slashed member can be the base.
     */
    private async tryMerge(
        round: Round,
        members: Address[]
    ): Promise<MergedDispute | undefined> {
        // a member slashed since it sent its view has no say any more
        const views = members.flatMap(
            (member) => round.views.get(member)?.dispute ?? []
        );
        const slashes = new Set<Address>(
            views.flatMap(({ input }) => input.onChainSlashes as Address[])
        );
        if (
            !members.every(
                (member) =>
                    slashes.has(member) || round.views.get(member)?.isJudged
            )
        )
            return undefined;
        const { eventSyncService, channelId, storage, disputeManager } =
            this.stateManager;
        const commitments =
            slashes.size > 0
                ? await eventSyncService.readSurvivingCommitments(
                      channelId,
                      round.forkId
                  )
                : [];
        // a dispute is stored once it passed its audit; an invalid one is killed
        const committed = commitments.flatMap(
            (commitment) =>
                storage.disputes.getDispute(commitment as Hash) ?? []
        );
        if (committed.length < commitments.length) return undefined;
        return disputeManager.disputeBuilder.buildMerged(
            round.forkId,
            views,
            committed
        );
    }

    /** Signs `merged` and sends the signature, when the chain would take it and it stands for what we signed. */
    private async trySign(
        round: Round,
        members: Address[],
        merged: MergedDispute
    ): Promise<void> {
        if (round.signed.length >= MAX_MESSAGES_PER_MEMBER) return;
        const { disputeManager, signerAddress } = this.stateManager;
        const refusal = await disputeManager.commitToMerged(merged);
        if (refusal) {
            this.logger.info("Merged dispute not signed", {
                forkId: round.forkId,
                disputeHash: merged.disputeHash,
                refusal: refusal.reason
            });
            if (refusal.newerView)
                await this.share(round.forkId, refusal.newerView, true);
            if (refusal.isRetryDue) this.requestAdvance(round);
            return;
        }
        const { signedDispute } = await disputeManager.disputeBuilder.sign(
            merged.dispute
        );
        const signature = signedDispute.signature as Signature;
        round.signed.push(merged);
        round.signatures.set(signerAddress, [
            ...(round.signatures.get(signerAddress) ?? []),
            { disputeHash: merged.disputeHash, signature }
        ]);
        this.logger.info("Merged dispute signed", {
            dispute: LoggerUtils.getDisputeMetadata(merged.dispute),
            durationMs: Date.now() - round.startedAtMs!
        });
        this.remoteRpc.disputeAgreementService
            .shareSignature(round.forkId, merged.disputeHash, signature)
            .sendMultiple(members.filter((member) => member !== signerAddress));
        this.stateManager.timeoutManager.scheduleTask(
            () => this.fallBack(round),
            this.agreementTimeMs,
            `dispute agreement fallback - fork ${round.forkId}`
        );
    }

    /** The first merged dispute we signed that every required member it does not slash signed too. */
    private findFinal(
        round: Round,
        members: Address[]
    ): FinalDispute | undefined {
        for (const { dispute, encodedDispute, disputeHash } of round.signed) {
            if (round.refused.has(disputeHash)) continue;
            const required = members.filter(
                (member) => !dispute.input.onChainSlashes.includes(member)
            );
            const signatures = new Map<Address, Signature>();
            for (const signer of required) {
                const own = round.signatures
                    .get(signer)
                    ?.find(
                        (candidate) =>
                            candidate.disputeHash === disputeHash &&
                            this.isSignedBy(
                                signer,
                                encodedDispute,
                                candidate.signature
                            )
                    );
                if (own) signatures.set(signer, own.signature);
            }
            if (signatures.size < required.length) continue;
            const [signature, ...others] = signatures.values();
            return {
                dispute,
                confirmation: {
                    signedDispute: {
                        encodedDispute,
                        signature: signature as BytesLike
                    },
                    signatures: others as BytesLike[]
                }
            };
        }
        return undefined;
    }

    private isSignedBy(
        signer: Address,
        encodedDispute: Bytes,
        signature: Signature
    ): boolean {
        try {
            return (
                SignatureUtils.getSignerAddress(encodedDispute, signature) ===
                signer
            );
        } catch {
            return false;
        }
    }
}

export default DisputeAgreementService;
