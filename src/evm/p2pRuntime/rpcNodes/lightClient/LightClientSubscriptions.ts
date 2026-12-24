import { FirstReadMemory } from "./FirstReadMemory";
import {
    LIGHT_CLIENT_METHODS,
    MAX_WATCHED_KEYS_PER_CALL,
    type LightClientWatched
} from "./lightClientWire";
import type RpcNodeProvider from "../RpcNodeProvider";
import { isMethodNotServed, type NodeSocket } from "../RpcNodeProvider";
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
     * is refused: the subscription is opened again, so that the node syncs it.
     * The answer may come later; the messages of one subscription are handed
     * over one at a time, in the order they arrived.
     */
    pushed(
        key: SubscriptionKey,
        message: unknown,
        receivedAt: number
    ): Promise<boolean>;
    /** A subscription was opened again: the node ended it, or the listener refused a push. */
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
    topics: readonly LogTopic[];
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
    /** False once the node answered that it does not serve the light client endpoints. */
    isServed: boolean;
    /** This socket's subscription changes, one after another. */
    changes: Promise<void>;
    /** The pending retry of a failed change, if one is pending. */
    retry?: ReturnType<typeof setTimeout>;
    unwatchNotifications: () => void;
};

/**
 * Keeps one light client subscription per followed contract on every node
 * socket, once started, and hands on each message a node pushes for it. A
 * socket that opens later is subscribed too, and syncs from the node's whole
 * partition. A subscription the node ends, or whose push the listener
 * refuses, is opened again.
 *
 * The subscription of the contract followed with {@link followContract} also
 * takes watched keys: keys read again at a later block, which a read had the
 * node prove and which the node keeps current for it from then on. Every new subscription of that contract gets
 * the keys watched so far again, once its first message arrived.
 */
export class LightClientSubscriptions {
    private readonly logger: Logger;
    private readonly listener: LightClientSubscriptionListener;
    /** What is followed: each contract and the log topics that concern its follower. */
    private readonly followed = new Map<ContractAddress, Set<LogTopic>>();
    /** The contract followed for itself, whose subscriptions take watched keys. */
    private watchingContract?: ContractAddress;
    /** The keys a node confirmed it keeps current: each new subscription watches them again. */
    private readonly watchedKeys = new Set<StorageKey>();
    /** The keys read once and not watched: a key is watched only when read again at a later block. */
    private readonly firstReads = new FirstReadMemory();
    private readonly sockets = new Map<NodeSocket, SubscribedSocket>();
    private readonly unwatchNodes: (() => void)[] = [];
    private nextKey = 0;
    /** How often {@link reopenAll} ran: a subscribe that waited for its id meanwhile is opened again too. */
    private reopenedAllCount = 0;
    /** Whether the sockets subscribe: what is followed before it is only kept. */
    private hasStarted = false;
    /** Whether the sockets hold no subscription for now, see {@link pause}. */
    private isPaused = false;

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
     * Follows `address` for itself, with or without topics, until closed:
     * its subscriptions take watched keys.
     */
    followContract(address: ContractAddress): void {
        this.watchingContract = address;
        if (!this.followed.has(address)) this.followed.set(address, new Set());
        this.subscribeSockets();
    }

    /**
     * Has `node` prove `keys` at `block` and keep them current from its next
     * push, through the subscription of the watching contract on its socket.
     * Undefined when no such subscription has had its first message, or when
     * more keys are asked than one call takes. Throws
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
        const answer = await found.socket.send(LIGHT_CLIENT_METHODS.watch, [
            found.held.id,
            keys,
            block.hash
        ]);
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

    /** Whether a subscription on a socket of `node` takes watched keys now. */
    watchesOn(node: RpcNodeProvider): boolean {
        return this.watchingSubscription(node) !== undefined;
    }

    /** Subscribes what is followed, from now on: the listener takes what the nodes push. */
    start(): void {
        if (this.hasStarted) return;
        this.hasStarted = true;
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

    /**
     * Ends every subscription until {@link reopenAll}, for a time in which the
     * listener takes nothing. What is followed and the watched keys are kept.
     */
    pause(): void {
        this.isPaused = true;
        for (const [socket, subscribed] of this.sockets)
            for (const held of [...subscribed.byId.values()])
                this.end(socket, subscribed, held);
    }

    /**
     * Opens every subscription again, as one the listener refused: the
     * listener lost what they pushed, and the nodes sync them again. One that
     * still waits for its id is opened again once it has it. Ends a
     * {@link pause}.
     */
    reopenAll(): void {
        this.reopenedAllCount++;
        if (this.isPaused) {
            this.isPaused = false;
            this.subscribeSockets();
        }
        for (const [socket, subscribed] of this.sockets)
            for (const held of [...subscribed.byId.values()])
                this.reopen(socket, subscribed, held);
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
     * Has the new subscription `held` watch the keys watched so far, at the
     * node's best block, in calls of at most one call's keys. A failure is
     * warned about: the reads that need the keys watch them again.
     */
    private watchAgain(
        socket: NodeSocket,
        subscribed: SubscribedSocket,
        held: HeldSubscription
    ): void {
        const keys = [...this.watchedKeys];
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
        const subscribed: SubscribedSocket = {
            node,
            held: new Map(),
            byId: new Map(),
            early: new Map(),
            isSubscribing: false,
            isServed: true,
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
     * answered, and opens the subscription again if the listener refuses it.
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
        let accepted: boolean;
        try {
            accepted = await this.listener.pushed(
                held.key,
                message,
                receivedAt
            );
        } catch (error) {
            this.logger.error("Light client could not take a pushed message", {
                ...LoggerUtils.getRpcNodeMetadata(subscribed.node.url),
                error
            });
            accepted = false;
        }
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
        if (this.end(socket, subscribed, held)) this.listener.resubscribed();
        this.subscribeLater(socket, subscribed);
    }

    /** Ends `held` and has the node end it too. False when it was not held any more. */
    private end(
        socket: NodeSocket,
        subscribed: SubscribedSocket,
        held: HeldSubscription
    ): boolean {
        let wasHeld = false;
        for (const [contract, current] of subscribed.held)
            if (current === held) wasHeld = subscribed.held.delete(contract);
        // what the node pushes for it until the node ends it is not handed on
        if (!subscribed.byId.delete(held.id)) return wasHeld;
        this.listener.unsubscribed(held.key);
        subscribed.changes = subscribed.changes.then(() =>
            socket
                .send(LIGHT_CLIENT_METHODS.unsubscribe, [held.id])
                .then(() => undefined)
                .catch((error: unknown) => {
                    // a socket that ended took the subscription with it
                    if (socket.destroyed || !this.sockets.has(socket)) return;
                    this.logger.warn(
                        "Light client unsubscribe failed; the node may push to it until the socket closes",
                        {
                            ...LoggerUtils.getRpcNodeMetadata(
                                subscribed.node.url
                            ),
                            error
                        }
                    );
                })
        );
        return wasHeld;
    }

    /** Brings every socket's subscriptions to what is followed now, once started. */
    private subscribeSockets(): void {
        if (!this.hasStarted) return;
        for (const [socket, subscribed] of this.sockets)
            this.subscribeSocket(socket, subscribed);
    }

    /**
     * Brings `socket`'s subscriptions to what is followed now; a failure is
     * tried again later. A socket whose node does not serve the light client
     * endpoints is left alone.
     */
    private subscribeSocket(
        socket: NodeSocket,
        subscribed: SubscribedSocket
    ): void {
        if (!subscribed.isServed) return;
        subscribed.changes = subscribed.changes
            .then(() => this.subscribe(socket, subscribed))
            .catch((error: unknown) => {
                // a socket that ended took its subscriptions with it
                if (socket.destroyed || !this.sockets.has(socket)) return;
                const metadata = LoggerUtils.getRpcNodeMetadata(
                    subscribed.node.url
                );
                // the light client is optional: this node's socket stays without it
                if (isMethodNotServed(error)) {
                    subscribed.isServed = false;
                    this.logger.info(
                        "RPC node doesn't support LC endpoints; its socket is not subscribed",
                        metadata
                    );
                    return;
                }
                this.logger.error("Light client subscription failed", {
                    ...metadata,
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
        for (const [address, followedTopics] of [...this.followed]) {
            const topics = [...followedTopics].sort();
            const held = subscribed.held.get(address);
            if (held && held.topics.join() === topics.join()) continue;
            // the old subscription ends first, so that no partition is pushed twice
            if (held) {
                subscribed.held.delete(address);
                await this.unsubscribe(socket, subscribed, held);
            }
            // while paused nothing is opened, whatever queued this change
            if (this.isPaused) return;
            const key = String(this.nextKey++);
            const reopenedAllBefore = this.reopenedAllCount;
            this.listener.subscribed(key, address, subscribed.node);
            let id: unknown;
            subscribed.isSubscribing = true;
            try {
                id = await socket.send(LIGHT_CLIENT_METHODS.subscribe, [
                    { address, topics }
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
                topics,
                hasPushed: false,
                handedOver: Promise.resolve()
            };
            subscribed.held.set(address, subscription);
            subscribed.byId.set(id, subscription);
            if (this.isPaused) {
                subscribed.early.clear();
                this.end(socket, subscribed, subscription);
                return;
            }
            // the listener was told of it before it lost what it held
            if (this.reopenedAllCount !== reopenedAllBefore) {
                subscribed.early.clear();
                this.reopen(socket, subscribed, subscription);
                continue;
            }
            const early = subscribed.early.get(id) ?? [];
            subscribed.early.clear();
            for (const { params, receivedAt } of early)
                this.notified(socket, subscribed, params, receivedAt);
        }
        for (const [address, held] of [...subscribed.held]) {
            if (this.followed.has(address)) continue;
            subscribed.held.delete(address);
            await this.unsubscribe(socket, subscribed, held);
        }
    }

    private async unsubscribe(
        socket: NodeSocket,
        subscribed: SubscribedSocket,
        held: HeldSubscription
    ): Promise<void> {
        if (!subscribed.byId.delete(held.id)) return;
        this.listener.unsubscribed(held.key);
        await socket.send(LIGHT_CLIENT_METHODS.unsubscribe, [held.id]);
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
