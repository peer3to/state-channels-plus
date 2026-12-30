import { FirstReadMemory } from "./FirstReadMemory";
import {
    LIGHT_CLIENT_METHODS,
    MAX_WATCHED_KEYS_PER_CALL,
    type LightClientSubscription,
    type LightClientWatched
} from "./lightClientWire";
import type RpcNodeProvider from "../RpcNodeProvider";
import { type NodeSocket } from "../RpcNodeProvider";
import type { ProvenBlock } from "./proof/AProvenStateReader";
import StorageProofError from "./proof/StorageProofError";
import Clock from "@/Clock";
import { LoggerUtils } from "@/utils/LoggerUtils";
import type { Logger } from "@/utils/logging/Logger";

/** A lowercase 0x-prefixed contract address. */
export type ContractAddress = string;
/** A log topic, lowercase 0x-prefixed 32 bytes. */
type LogTopic = string;
/** The id a node gave a light client subscription; it holds on that node's socket only. */
type SubscriptionId = string;
/** Identifies one subscription across every socket: the key the listener knows it by. */
export type SubscriptionKey = string;
/** A key of the chain's state trie, lowercase 0x-prefixed. */
type StorageKey = string;

/**
 * Most notifications kept for a subscription id the socket does not know
 * yet: a node can send the first push in the same frame batch as the id.
 * The value was chosen, not measured or derived.
 */
const MAX_EARLY_NOTIFICATIONS = 64;

/**
 * Most unknown subscription ids whose notifications are kept while a subscribe waits for its id.
 * The value was chosen, not measured or derived.
 */
const MAX_EARLY_SUBSCRIPTIONS = 4;

/** What the subscriptions hand on. */
export type LightClientSubscriptionListener = {
    /** A subscription for `contract` on a socket of `node` began. */
    subscribed(
        key: SubscriptionKey,
        contract: ContractAddress,
        node: RpcNodeProvider
    ): void;
    /** It ended: on unsubscribe, when its socket closed, or before it is opened again. */
    unsubscribed(key: SubscriptionKey): void;
    /**
     * The node pushed `message` to it at `receivedAt`. False when the message
     * is out of order: the subscription is opened again, so that the node syncs it.
     * The answer may come later; the messages of one subscription are handed
     * over one at a time, in the order they arrived.
     */
    pushed(
        key: SubscriptionKey,
        message: unknown,
        receivedAt: number
    ): Promise<boolean>;
    /** A subscription was opened again: the node ended it, or a push was out of order. */
    resubscribed(): void;
    /** Whether `node` lists the method that watches keys. */
    servesWatch(node: RpcNodeProvider): Promise<boolean>;
};

/** A `lightClient_storage` notification: a pushed message, or the error that ended the subscription. */
type SubscriptionNotification = {
    subscription: SubscriptionId;
    result?: unknown;
    error?: unknown;
};

function isSubscriptionNotification(
    params: unknown
): params is SubscriptionNotification {
    return (
        typeof params === "object" &&
        params !== null &&
        typeof (params as Partial<SubscriptionNotification>).subscription ===
            "string"
    );
}

/** The subscription one socket holds for one contract. */
type HeldSubscription = {
    id: SubscriptionId;
    key: SubscriptionKey;
    /** What it follows, as JSON: a subscription that follows something else replaces it. */
    followedKey: string;
    /** The keys it was opened with, which the node watches for it from its first message on. */
    keys: ReadonlySet<StorageKey>;
    /** Whether the listener took its first message: the node then knows its id for a watch. */
    hasPushed: boolean;
    /** The messages of this subscription handed over so far; each is handed over after the one before it was answered. */
    handedOver: Promise<void>;
};

/** Whether `answer` is a watch of `keys` at `block`: its proof is the reader's to check. */
function isWatchOf(
    answer: unknown,
    keys: ReadonlySet<StorageKey>,
    block: ProvenBlock
): answer is LightClientWatched {
    const watched = answer as Partial<LightClientWatched> | null;
    return (
        typeof watched === "object" &&
        watched !== null &&
        typeof watched.at === "string" &&
        watched.at.toLowerCase() === block.hash.toLowerCase() &&
        Array.isArray(watched.watched) &&
        watched.watched.every(
            (key) => typeof key === "string" && keys.has(key.toLowerCase())
        )
    );
}

/** One open node socket and what it is subscribed to. */
type SubscribedSocket = {
    node: RpcNodeProvider;
    held: Map<ContractAddress, HeldSubscription>;
    /** Each subscription of this socket, by the id the node gave it. */
    byId: Map<SubscriptionId, HeldSubscription>;
    /**
     * Notifications for an id this socket does not know yet, in order: kept
     * only while a subscribe waits for its id, and dropped once it has it.
     */
    early: Map<SubscriptionId, { params: unknown; receivedAt: number }[]>;
    /** Whether a subscribe on this socket waits for its id. */
    isSubscribing: boolean;
    /** This socket's subscription changes, one after another. */
    changes: Promise<void>;
    /** The pending retry of a failed change, if one is pending. */
    retry?: ReturnType<typeof setTimeout>;
    unwatchNotifications: () => void;
};

/**
 * Keeps one light client subscription per followed contract on the socket of
 * the serving node, and hands on each message the node pushes for it. Another
 * serving node, or a new socket of the same one, is subscribed anew and syncs
 * from the node's whole partition. A subscription the node ends, or that gets
 * a push out of order, is opened again.
 *
 * The subscription of the contract followed with {@link followContract} also
 * takes watched keys, which the node keeps current for it: those the contract
 * is followed with, and keys read again at a later block, which a read had the
 * node prove. Every new subscription of that contract is opened with the keys
 * watched so far.
 */
export class LightClientSubscriptions {
    private readonly logger: Logger;
    private readonly listener: LightClientSubscriptionListener;
    /** What is followed: each contract and the log topics that concern its follower. */
    private readonly followed = new Map<ContractAddress, Set<LogTopic>>();
    /** The contract followed for itself, whose subscriptions take watched keys and follow {@link wholeContracts}. */
    private watchingContract?: ContractAddress;
    /** The contracts whose whole storage the watching contract's subscriptions follow. */
    private wholeContracts: readonly ContractAddress[] = [];
    /** The keys the watching contract is followed with, watched whether read or not. */
    private contractKeys: readonly StorageKey[] = [];
    /** {@link contractKeys} and the keys a node confirmed it keeps current: each new subscription watches them again. */
    private readonly watchedKeys = new Set<StorageKey>();
    /** The keys read once and not watched: a key is watched only when read again at a later block. */
    private readonly firstReads = new FirstReadMemory();
    private readonly sockets = new Map<NodeSocket, SubscribedSocket>();
    private readonly unwatchNodes: (() => void)[] = [];
    private nextKey = 0;
    /** The node whose socket subscribes: without one, what is followed is only kept. */
    private servingNode?: RpcNodeProvider;

    constructor(
        nodes: readonly RpcNodeProvider[],
        logger: Logger,
        listener: LightClientSubscriptionListener
    ) {
        this.logger = logger;
        this.listener = listener;
        for (const node of nodes)
            this.unwatchNodes.push(
                node.watchSockets((socket) => this.watch(node, socket)),
                // what a lost socket pushed is of a block the node may be past
                node.watchConnectionLoss(() => this.lost(node))
            );
    }

    /** Follows `address` for the logs that carry `topic`, next to the topics already followed. */
    follow(address: ContractAddress, topic: LogTopic): void {
        const topics = this.followed.get(address) ?? new Set();
        topics.add(topic);
        this.followed.set(address, topics);
        this.subscribeSockets();
    }

    /** Stops following `topic` of `address`. */
    unfollow(address: ContractAddress, topic: LogTopic): void {
        const topics = this.followed.get(address);
        if (!topics?.delete(topic)) return;
        if (topics.size === 0 && address !== this.watchingContract)
            this.followed.delete(address);
        this.subscribeSockets();
    }

    /**
     * Follows `address` for itself, with or without topics, until closed or
     * another contract is followed so: its subscriptions take watched keys,
     * `keys` from their first message on, and follow the whole storage of
     * `wholeContracts`.
     */
    followContract(
        address: ContractAddress,
        wholeContracts: readonly ContractAddress[],
        keys: readonly StorageKey[]
    ): void {
        const earlier = this.watchingContract;
        if (earlier !== undefined && this.followed.get(earlier)?.size === 0)
            this.followed.delete(earlier);
        this.watchingContract = address;
        this.wholeContracts = wholeContracts;
        this.contractKeys = keys;
        for (const key of keys) this.watchedKeys.add(key);
        if (!this.followed.has(address)) this.followed.set(address, new Set());
        this.subscribeSockets();
    }

    /** Whether any contract is followed. */
    get isFollowing(): boolean {
        return this.followed.size > 0;
    }

    /**
     * Has `node` prove `keys` at `block` and keep them current from its next
     * push, through the subscription of the watching contract on its socket.
     * Undefined when no such subscription has had its first message, when more
     * keys are asked than one call takes, or when the node gives no answer, as
     * one whose socket or subscription ended meanwhile. Throws
     * {@link StorageProofError} when the node answers a watch of another block
     * or of keys not asked.
     */
    async watchKeys(
        node: RpcNodeProvider,
        keys: string[],
        block: ProvenBlock
    ): Promise<{ proof: unknown } | undefined> {
        if (keys.length > MAX_WATCHED_KEYS_PER_CALL) return undefined;
        const found = this.watchingSubscription(node);
        if (!found) return undefined;
        const asked = new Set(keys.map((key) => key.toLowerCase()));
        let answer: unknown;
        try {
            answer = await found.socket.send(LIGHT_CLIENT_METHODS.watch, [
                found.held.id,
                keys,
                block.hash
            ]);
        } catch (error) {
            this.logger.warn(
                "RPC node did not watch keys; a plain read proves them",
                { ...LoggerUtils.getRpcNodeMetadata(node.url), error }
            );
            return undefined;
        }
        if (!isWatchOf(answer, asked, block))
            throw new StorageProofError(
                "The node answered no watch of the asked keys at the block"
            );
        for (const key of answer.watched) {
            this.watchedKeys.add(key.toLowerCase());
            this.firstReads.forget(key);
        }
        return { proof: answer.proof };
    }

    /**
     * The keys of `keys` to watch when read at `block`: watched already, or
     * first read at an earlier block within the window. The others are
     * remembered as first reads at `block`.
     */
    repeatedKeys(keys: string[], block: ProvenBlock): string[] {
        const repeated = new Set(
            this.firstReads.repeated(
                keys.filter((key) => !this.watchedKeys.has(key.toLowerCase())),
                block.number
            )
        );
        return keys.filter(
            (key) =>
                this.watchedKeys.has(key.toLowerCase()) || repeated.has(key)
        );
    }

    /** Has only `node` push what is followed, until its socket reopens; none without one. */
    serve(node: RpcNodeProvider | undefined): void {
        if (this.servingNode === node) return;
        this.servingNode = node;
        this.subscribeSockets();
    }

    /** Hands on nothing any more. The subscriptions end with the sockets. */
    close(): void {
        for (const unwatch of this.unwatchNodes.splice(0)) unwatch();
        for (const subscribed of this.sockets.values()) this.forget(subscribed);
        this.sockets.clear();
        this.followed.clear();
        this.watchingContract = undefined;
        this.watchedKeys.clear();
        this.firstReads.clear();
    }

    /** The watching contract's subscription on a socket of `node` that has had its first message. */
    private watchingSubscription(
        node: RpcNodeProvider
    ): { socket: NodeSocket; held: HeldSubscription } | undefined {
        if (this.watchingContract === undefined) return undefined;
        for (const [socket, subscribed] of this.sockets) {
            if (subscribed.node !== node) continue;
            const held = subscribed.held.get(this.watchingContract);
            if (held?.hasPushed) return { socket, held };
        }
        return undefined;
    }

    /**
     * Has the new subscription `held` watch the watched keys it was not opened
     * with, at the node's best block, in calls of at most one call's keys. A
     * failure is warned about: the reads that need the keys watch them again.
     */
    private watchAgain(
        socket: NodeSocket,
        subscribed: SubscribedSocket,
        held: HeldSubscription
    ): void {
        const keys = [...this.watchedKeys].filter((key) => !held.keys.has(key));
        if (keys.length === 0) return;
        void (async () => {
            if (!(await this.listener.servesWatch(subscribed.node))) return;
            for (
                let at = 0;
                at < keys.length;
                at += MAX_WATCHED_KEYS_PER_CALL
            ) {
                // a subscription that ended takes no keys
                if (subscribed.byId.get(held.id) !== held) return;
                await socket.send(LIGHT_CLIENT_METHODS.watch, [
                    held.id,
                    keys.slice(at, at + MAX_WATCHED_KEYS_PER_CALL),
                    null
                ]);
            }
        })().catch((error: unknown) => {
            if (socket.destroyed || !this.sockets.has(socket)) return;
            this.logger.warn(
                "Light client could not watch the held keys on a new subscription; reads watch them again",
                {
                    ...LoggerUtils.getRpcNodeMetadata(subscribed.node.url),
                    error
                }
            );
        });
    }

    private watch(node: RpcNodeProvider, socket: NodeSocket): void {
        this.lost(node);
        // another node may answer behind the same URL: it is served once it says it can be
        if (this.servingNode === node) this.servingNode = undefined;
        const subscribed: SubscribedSocket = {
            node,
            held: new Map(),
            byId: new Map(),
            early: new Map(),
            isSubscribing: false,
            changes: Promise.resolve(),
            unwatchNotifications: socket.watchNotifications(
                LIGHT_CLIENT_METHODS.notification,
                (params) =>
                    this.notified(socket, subscribed, params, Date.now())
            )
        };
        this.sockets.set(socket, subscribed);
        this.subscribeSockets();
    }

    private notified(
        socket: NodeSocket,
        subscribed: SubscribedSocket,
        params: unknown,
        receivedAt: number
    ): void {
        if (!isSubscriptionNotification(params)) return;
        const { subscription, result, error } = params;
        const held = subscribed.byId.get(subscription);
        if (!held) {
            // only the id a subscribe still waits for can be one of ours
            if (!subscribed.isSubscribing) return;
            let early = subscribed.early.get(subscription);
            if (!early) {
                if (subscribed.early.size >= MAX_EARLY_SUBSCRIPTIONS) return;
                early = [];
                subscribed.early.set(subscription, early);
            }
            if (early.length < MAX_EARLY_NOTIFICATIONS)
                early.push({ params, receivedAt });
            return;
        }
        // the node ends a subscription that fell behind with an error
        if (error !== undefined) {
            this.logger.warn(
                "RPC node ended a light client subscription; subscribing again",
                {
                    ...LoggerUtils.getRpcNodeMetadata(subscribed.node.url),
                    error
                }
            );
            // after the messages it ended: they were pushed before it
            held.handedOver = held.handedOver.then(() => {
                if (subscribed.byId.get(held.id) === held)
                    this.reopen(socket, subscribed, held);
            });
            return;
        }
        held.handedOver = held.handedOver.then(() =>
            this.handOver(socket, subscribed, held, result, receivedAt)
        );
    }

    /**
     * Hands `message` to the listener once the messages before it were
     * answered, and opens the subscription again if it is out of order.
     */
    private async handOver(
        socket: NodeSocket,
        subscribed: SubscribedSocket,
        held: HeldSubscription,
        message: unknown,
        receivedAt: number
    ): Promise<void> {
        // a subscription that ended or was opened again meanwhile hands on nothing
        if (subscribed.byId.get(held.id) !== held) return;
        const accepted = await this.listener.pushed(
            held.key,
            message,
            receivedAt
        );
        if (subscribed.byId.get(held.id) !== held) return;
        if (!accepted) {
            this.reopen(socket, subscribed, held);
            return;
        }
        if (held.hasPushed) return;
        held.hasPushed = true;
        if (
            this.watchingContract !== undefined &&
            subscribed.held.get(this.watchingContract) === held
        )
            this.watchAgain(socket, subscribed, held);
    }

    /**
     * Opens `held` again after a block time: the node syncs the new
     * subscription from the whole partition. The wait keeps a node whose
     * pushes keep failing from being asked for a whole partition every round
     * trip.
     */
    private reopen(
        socket: NodeSocket,
        subscribed: SubscribedSocket,
        held: HeldSubscription
    ): void {
        this.drop(subscribed, held);
        subscribed.changes = subscribed.changes.then(() =>
            this.unsubscribe(socket, subscribed, held)
        );
        this.listener.resubscribed();
        this.subscribeLater(socket, subscribed);
    }

    /** Hands on nothing `held` is pushed any more. False when that was so already. */
    private drop(
        subscribed: SubscribedSocket,
        held: HeldSubscription
    ): boolean {
        if (!subscribed.byId.delete(held.id)) return false;
        for (const [contract, current] of subscribed.held)
            if (current === held) subscribed.held.delete(contract);
        this.listener.unsubscribed(held.key);
        return true;
    }

    /** Brings every socket's subscriptions to what is followed now on its node. */
    private subscribeSockets(): void {
        for (const [socket, subscribed] of this.sockets)
            this.subscribeSocket(socket, subscribed);
    }

    /**
     * Brings `socket`'s subscriptions to what is followed now; a failure is
     * tried again later.
     */
    private subscribeSocket(
        socket: NodeSocket,
        subscribed: SubscribedSocket
    ): void {
        subscribed.changes = subscribed.changes
            .then(() => this.subscribe(socket, subscribed))
            .catch((error: unknown) => {
                // a socket that ended took its subscriptions with it
                if (socket.destroyed || !this.sockets.has(socket)) return;
                this.logger.error("Light client subscription failed", {
                    ...LoggerUtils.getRpcNodeMetadata(subscribed.node.url),
                    error
                });
                this.subscribeLater(socket, subscribed);
            });
    }

    /** Brings `socket`'s subscriptions to what is followed after a block time. */
    private subscribeLater(
        socket: NodeSocket,
        subscribed: SubscribedSocket
    ): void {
        subscribed.retry ??= setTimeout(() => {
            subscribed.retry = undefined;
            if (this.sockets.get(socket) === subscribed)
                this.subscribeSocket(socket, subscribed);
        }, Clock.getBlockSpanMs(1));
    }

    private async subscribe(
        socket: NodeSocket,
        subscribed: SubscribedSocket
    ): Promise<void> {
        for (const [address, followedTopics] of this.followedOn(subscribed)) {
            const isWatching = address === this.watchingContract;
            const topics = [...followedTopics].sort();
            const wholeContracts = isWatching ? [...this.wholeContracts] : [];
            const followedKey = JSON.stringify([
                topics,
                wholeContracts,
                isWatching ? this.contractKeys : []
            ]);
            const held = subscribed.held.get(address);
            if (held?.followedKey === followedKey) continue;
            // the old subscription ends first, so that no partition is pushed twice
            if (held && this.drop(subscribed, held))
                await this.unsubscribe(socket, subscribed, held);
            const followed: LightClientSubscription = {
                address,
                topics,
                wholeContracts,
                keys: isWatching
                    ? [...this.watchedKeys].slice(0, MAX_WATCHED_KEYS_PER_CALL)
                    : []
            };
            const key = String(this.nextKey++);
            this.listener.subscribed(key, address, subscribed.node);
            let id: unknown;
            subscribed.isSubscribing = true;
            try {
                id = await socket.send(LIGHT_CLIENT_METHODS.subscribe, [
                    followed
                ]);
                if (typeof id !== "string")
                    throw new Error(
                        "The node answered a light client subscribe without a subscription id"
                    );
            } catch (error) {
                subscribed.isSubscribing = false;
                subscribed.early.clear();
                this.listener.unsubscribed(key);
                throw error;
            }
            subscribed.isSubscribing = false;
            const subscription = {
                id,
                key,
                followedKey,
                keys: new Set(followed.keys),
                hasPushed: false,
                handedOver: Promise.resolve()
            };
            subscribed.held.set(address, subscription);
            subscribed.byId.set(id, subscription);
            const early = subscribed.early.get(id) ?? [];
            subscribed.early.clear();
            for (const { params, receivedAt } of early)
                this.notified(socket, subscribed, params, receivedAt);
        }
        const followed = new Map(this.followedOn(subscribed));
        for (const [address, held] of [...subscribed.held]) {
            if (!followed.has(address) && this.drop(subscribed, held))
                await this.unsubscribe(socket, subscribed, held);
        }
    }

    /** What `subscribed`'s node is to push now: nothing unless it is the serving node. */
    private followedOn({
        node
    }: SubscribedSocket): [ContractAddress, Set<LogTopic>][] {
        return node === this.servingNode ? [...this.followed] : [];
    }

    /** Has the node end `held`; a node that fails to is warned about. */
    private async unsubscribe(
        socket: NodeSocket,
        subscribed: SubscribedSocket,
        held: HeldSubscription
    ): Promise<void> {
        try {
            await socket.send(LIGHT_CLIENT_METHODS.unsubscribe, [held.id]);
        } catch (error) {
            // a socket that ended took the subscription with it
            if (socket.destroyed || !this.sockets.has(socket)) return;
            this.logger.warn(
                "Light client unsubscribe failed; the node may push to it until the socket closes",
                {
                    ...LoggerUtils.getRpcNodeMetadata(subscribed.node.url),
                    error
                }
            );
        }
    }

    /** Stops handing on what the earlier sockets of `node` pushed. */
    private lost(node: RpcNodeProvider): void {
        for (const [socket, subscribed] of this.sockets)
            if (subscribed.node === node) {
                this.forget(subscribed);
                this.sockets.delete(socket);
            }
    }

    /** Stops handing on what `subscribed`'s socket pushes. */
    private forget(subscribed: SubscribedSocket): void {
        clearTimeout(subscribed.retry);
        subscribed.retry = undefined;
        subscribed.unwatchNotifications();
        for (const { key } of subscribed.byId.values())
            this.listener.unsubscribed(key);
        subscribed.byId.clear();
        subscribed.held.clear();
        subscribed.early.clear();
    }
}
