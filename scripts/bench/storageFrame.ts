import {
    LIGHT_CLIENT_METHODS,
    type LightClientStages
} from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";

/**
 * What a receive-only capacity peer (capacityPeers.ts) takes from a pushed
 * message: the fields every reported value comes from, without parsing the
 * values and proof nodes that make up most of the frame.
 */
export type ScannedStorageFrame = {
    subscription: string;
    /** The header's JSON text, as the frame holds it. */
    headerJson: string;
    sync: boolean;
    /** Values of the push that are slots of the followed contract. */
    contractValues: number;
    /** Proof nodes of the push. */
    newNodes: number;
    stages: LightClientStages;
};

// The node writes a push with these keys in this order; a frame that differs
// is not scanned, and the caller parses it as a whole. The parses of the
// header and the stages refuse what the markers alone let through.
const FRAME_START = `{"jsonrpc":"2.0","method":"${LIGHT_CLIENT_METHODS.notification}","params":{"subscription":"`;
const RESULT_START = `","result":{"header":`;
const ETHEREUM_HEADER = `,"ethereumHeader":"`;
const SYNC = `","sync":`;
const VALUES = `,"values":[`;
const PROOF_NODES = `],"proofNodes":[`;
const STAGES = `],"stages":`;
const FRAME_END = "}}}";

/**
 * The fields of a light client push `frame`, from its text and without a
 * JSON parse of the whole: only the stages are parsed. The
 * values are counted by the key `contractPrefix` (see `contractStoragePrefix`
 * in benchUtils.ts) starts, the proof nodes by their separators. Undefined
 * when the frame is not a push of the shape the node writes, such as an
 * answer, an error, or a push with its keys in another order.
 */
export function scanStorageFrame(
    frame: string,
    contractPrefix: string
): ScannedStorageFrame | undefined {
    if (!frame.startsWith(FRAME_START)) return undefined;
    const subscriptionEnd = frame.indexOf('"', FRAME_START.length);
    if (
        subscriptionEnd === -1 ||
        !frame.startsWith(RESULT_START, subscriptionEnd)
    )
        return undefined;
    const headerStart = subscriptionEnd + RESULT_START.length;
    const headerEnd = frame.indexOf(ETHEREUM_HEADER, headerStart);
    if (headerEnd === -1) return undefined;
    const syncAt = frame.indexOf(SYNC, headerEnd);
    if (syncAt === -1) return undefined;
    const syncStart = syncAt + SYNC.length;
    const sync = frame.startsWith("true", syncStart)
        ? true
        : frame.startsWith("false", syncStart)
          ? false
          : undefined;
    if (sync === undefined) return undefined;
    const valuesAt = frame.indexOf(VALUES, syncStart);
    const proofNodesAt = frame.indexOf(PROOF_NODES, valuesAt);
    const stagesAt = frame.lastIndexOf(STAGES);
    if (valuesAt === -1 || proofNodesAt === -1 || stagesAt === -1)
        return undefined;
    const proofNodesStart = proofNodesAt + PROOF_NODES.length;
    try {
        return {
            subscription: frame.slice(FRAME_START.length, subscriptionEnd),
            headerJson: frame.slice(headerStart, headerEnd),
            sync,
            contractValues:
                frame
                    .slice(valuesAt + VALUES.length, proofNodesAt)
                    .match(new RegExp(`"key":"${contractPrefix}`, "gi"))
                    ?.length ?? 0,
            newNodes: nodeCount(frame, proofNodesStart, stagesAt),
            stages: JSON.parse(
                frame.slice(stagesAt + STAGES.length, -FRAME_END.length)
            )
        };
    } catch {
        return undefined;
    }
}

/** Entries of the hex string array whose text lies in `frame` from `start` to `end`. */
function nodeCount(frame: string, start: number, end: number): number {
    if (start === end) return 0;
    let count = 1;
    let at = frame.indexOf(",", start);
    while (at !== -1 && at < end) {
        count++;
        at = frame.indexOf(",", at + 1);
    }
    return count;
}
