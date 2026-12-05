import type { LocalEstimateOutcome } from "./LightClient";
import type { LightClientStages } from "./lightClientWire";

/**
 * How the reads the light client may answer were answered, since the
 * provider started. The first two were answered from proven state, the others
 * by a node.
 */
export type LightClientCounters = {
    /** Answered from the state the nodes pushed, with no request to a node. */
    fromPushedState: number;
    /** Answered from proven state that needed at least one proof from a node. */
    withFallbackRead: number;
    /** Left to the nodes by design: the call would run differently here. */
    leftToNodes: number;
    /** Answered by the nodes because the light client failed; each is logged as an error. */
    failed: number;
    /** Answered by the nodes because they serve no light client endpoints. */
    unsupported: number;
};

/** How the subscriptions' pushed state was kept, since the provider started. */
export type PushedStateCounters = {
    /** Pushed blocks whose proof decided every held key as pushed. */
    acceptedBlocks: number;
    /** Pushed blocks refused; each is logged as an error and makes its subscription sync again. */
    refusedBlocks: number;
    /** Subscriptions opened again after the node ended them or a pushed block was refused. */
    resubscriptions: number;
};

/**
 * With the reads compared (`LIGHT_CLIENT_COMPARE_READS`, for tests): how the
 * light client's answers matched the node's answer to the same read at the
 * block that proved them.
 */
export type ReadComparisonCounters = {
    /** Answered alike by the light client and the node, return or revert data included. */
    matched: number;
    /** Answered otherwise by the node; each is logged as an error. */
    differed: number;
    /** Not compared: the node gave no answer to the read at that block. */
    notCompared: number;
};

/**
 * With the reads compared (`LIGHT_CLIENT_COMPARE_READS`, for tests): how the
 * `eth_estimateGas` requests were simulated locally. Each request counts in
 * exactly one of them.
 */
export type GasComparisonCounters = {
    /** Simulated locally; the record holds the outcome next to the node's answer. */
    compared: number;
    /** Not simulated: the request is not a call the light client runs, or the call runs on the node. */
    notLocal: number;
    /** Not simulated because the light client failed; each is logged as an error. */
    failed: number;
};

/** One `eth_estimateGas` the node answered and the light client simulated, for the gas measurement. */
export type GasEstimateRecord = {
    /** The transaction as asked: the fields the simulation takes. */
    params: { from?: string; to?: string; data?: string; value?: string };
    /** Set when the transaction carries value, which the simulation ran with. */
    value?: true;
    /** The number of the block the simulation ran at; absent when it did not run. */
    block?: number;
    /** The node's answer: the estimate as hex, or its error's message. */
    node: { result: string } | { error: string };
    /** The simulation's outcome, or why there is none. */
    local:
        | LocalEstimateOutcome
        | { kind: "notLocal"; message: string }
        | { kind: "failed"; message: string };
};

/** Unix milliseconds of the stages one accepted pushed block passed, node and peer. */
export type PushedBlockTiming = LightClientStages & {
    number: number;
    /** The peer received the message. */
    receivedAt: number;
    /** The peer verified the message and holds its state. */
    verifiedAt: number;
    /** Proof nodes the message added and the partition holds after it. */
    newNodes: number;
    heldNodes: number;
};
