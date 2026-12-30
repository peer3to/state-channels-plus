import type { AccessListEntry } from "./IntrinsicGas";
import type {
    LightClient,
    LocalCallOutcome,
    LocalEstimate,
    ProvenAnswer
} from "./LightClient";
import type { LocalCall } from "./LocalEvm";
import { NotLocalError } from "./NotLocalError";
import { paramsOf } from "../RpcNodeProvider";
import {
    isHexString,
    MaxUint256,
    toQuantity,
    type JsonRpcError,
    type JsonRpcPayload
} from "ethers";

/** The part of a JSON-RPC answer a local read produces. */
export type LocalAnswer =
    | { result: unknown }
    | { error: JsonRpcError["error"] };

/** What a read of the light client asks of it: {@link LightClient}'s reads, here or across a root boundary. */
export type LightClientReads = Pick<
    LightClient,
    | "call"
    | "estimateGas"
    | "getStorageAt"
    | "getBalance"
    | "getTransactionCount"
    | "getCode"
    | "getLatestHeader"
>;

/** A request the light client can answer, ready to run; it answers with the block that proved it. */
export type LocalRead = (
    lightClient: LightClientReads
) => Promise<ProvenAnswer<LocalAnswer>>;

/** JSON-RPC error code nodes use for a reverted call. */
export const REVERT_ERROR_CODE = 3;

/**
 * The `eth_call` fields the local EVM honours besides those of
 * {@link CALL_LIMIT_FIELDS}.
 */
const SUPPORTED_CALL_FIELDS: ReadonlySet<string> = new Set([
    "from",
    "to",
    "data",
    "input",
    "value",
    "type",
    "chainId"
]);

/**
 * The block `tag` asks for, or undefined when the nodes must answer it. An
 * absent tag means latest; a hex quantity names a block by its number, which
 * the light client answers only when it is the block it proves at. A pending
 * read includes the node's transaction pool, which the light client lacks.
 */
function blockOfTag(tag: unknown): { number?: number } | undefined {
    if (tag === undefined || tag === "latest") return {};
    if (!isQuantity(tag)) return undefined;
    const number = Number(tag);
    return Number.isSafeInteger(number) ? { number } : undefined;
}

function isAddress(value: unknown): value is string {
    return isHexString(value, 20);
}

function isQuantity(value: unknown): value is string {
    return (
        typeof value === "string" &&
        /^0x(0|[1-9a-fA-F][0-9a-fA-F]*)$/.test(value)
    );
}

/** Whether `value` is a quantity that fits the EVM's 256-bit word; a node refuses a larger `value` or `gas`. */
function isUint256(value: unknown): value is string {
    return isQuantity(value) && BigInt(value) <= MaxUint256;
}

/**
 * The fields of a call's gas limit and fees: a call that carries `gas` runs
 * with that limit and the chain's prices; the fee fields are honoured only at
 * zero, the chain's base fee.
 */
const CALL_LIMIT_FIELDS: ReadonlySet<string> = new Set([
    "gas",
    "gasPrice",
    "maxFeePerGas",
    "maxPriorityFeePerGas"
]);

/**
 * The gas limit and fee fields of the call `tx` names, or undefined when a
 * node must run it: a fee above zero, which a node checks against its own gas
 * cap and base fee, or a limit that is no 256-bit quantity.
 */
function parseCallLimit(
    tx: Record<string, unknown>
): Pick<LocalCall, "gas" | "fees"> | undefined {
    const fees = {
        gasPrice: tx.gasPrice !== undefined,
        maxFeePerGas: tx.maxFeePerGas !== undefined,
        maxPriorityFeePerGas: tx.maxPriorityFeePerGas !== undefined
    };
    for (const name of [
        "gasPrice",
        "maxFeePerGas",
        "maxPriorityFeePerGas"
    ] as const)
        if (
            tx[name] !== undefined &&
            (!isQuantity(tx[name]) || BigInt(tx[name] as string) !== 0n)
        )
            return undefined;
    if (tx.gas !== undefined && !isUint256(tx.gas)) return undefined;
    return {
        gas: tx.gas === undefined ? undefined : BigInt(tx.gas as string),
        fees
    };
}

/**
 * The fields an `eth_estimateGas` may carry besides the call's own. The
 * estimate runs the call with the block's gas limit and no fee, so the fee
 * fields and `nonce` change nothing in it. A `gas` cap is not among them:
 * the node estimates within it, or answers that the call needs more, so an
 * estimate that names one goes to the node.
 */
const ESTIMATE_FIELDS: ReadonlySet<string> = new Set([
    "gasPrice",
    "maxFeePerGas",
    "maxPriorityFeePerGas",
    "accessList",
    "nonce"
]);

/**
 * The call `eth_call`'s `params` ask for, or undefined when the nodes must
 * run it. `extraFields` names the fields besides the supported ones that the
 * caller takes care of.
 */
export function parseCall(
    params: unknown[],
    extraFields: ReadonlySet<string> = new Set()
): LocalCall | undefined {
    const [tx, tag] = params;
    if (params.length > 2 || !blockOfTag(tag)) return undefined;
    if (typeof tx !== "object" || tx === null) return undefined;
    const fields = tx as Record<string, unknown>;
    if (
        !Object.keys(fields).every(
            (name) => SUPPORTED_CALL_FIELDS.has(name) || extraFields.has(name)
        )
    )
        return undefined;
    const data = fields.data ?? fields.input ?? "0x";
    const { from, to, value } = fields;
    if (
        !isAddress(to) ||
        (from !== undefined && !isAddress(from)) ||
        !isHexString(data, true) ||
        (value !== undefined && !isUint256(value))
    )
        return undefined;
    // lowercase: a node takes an address of any case, the wire's encoding only a valid checksum
    return {
        from: from?.toLowerCase(),
        to: to.toLowerCase(),
        data,
        value: value === undefined ? undefined : BigInt(value)
    };
}

/** The access list `value` names, or undefined when it is not one. */
function parseAccessList(value: unknown): AccessListEntry[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const list: AccessListEntry[] = [];
    for (const entry of value) {
        if (typeof entry !== "object" || entry === null) return undefined;
        const { address, storageKeys } = entry as Record<string, unknown>;
        if (
            !isAddress(address) ||
            !Array.isArray(storageKeys) ||
            !storageKeys.every((key) => isHexString(key, 32))
        )
            return undefined;
        list.push({ address: address.toLowerCase(), storageKeys });
    }
    return list;
}

/**
 * The simulation `eth_estimateGas`'s `params` ask for and the block it names,
 * or undefined when it is not a call the light client simulates: a creation,
 * or a field it does not know.
 */
export function parseEstimate(
    params: unknown[]
): { estimate: LocalEstimate; blockNumber?: number } | undefined {
    // a pending estimate, which ethers asks for by default, is simulated at the proven block: the pool is not part of the measurement
    if (params[1] === "pending") params = params.slice(0, 1);
    const call = parseCall(params, ESTIMATE_FIELDS);
    if (!call) return undefined;
    const { accessList } = params[0] as Record<string, unknown>;
    const parsedList =
        accessList === undefined ? undefined : parseAccessList(accessList);
    if (accessList !== undefined && !parsedList) return undefined;
    const fields = params[0] as Record<string, unknown>;
    return {
        estimate: {
            ...call,
            accessList: parsedList,
            fees: {
                gasPrice: fields.gasPrice !== undefined,
                maxFeePerGas: fields.maxFeePerGas !== undefined,
                maxPriorityFeePerGas: fields.maxPriorityFeePerGas !== undefined
            }
        },
        blockNumber: blockOfTag(params[1])!.number
    };
}

/** The names the chain's EVM gives the errors a call can fail with, by the local EVM's message for them. */
const EVM_ERROR_NAMES: Record<string, string | undefined> = {
    "stack underflow": "StackUnderflow",
    "stack overflow": "StackOverflow",
    "invalid JUMP": "InvalidJump",
    "insufficient balance": "OutOfFund"
};

/**
 * The one invalid opcode answered locally: the designated INVALID. Any other
 * "invalid opcode" may be an opcode the chain's newer hardfork defines and the
 * local EVM does not, so only the node can say.
 */
const INVALID_OPCODE = 0xfe;

/**
 * The answer a node gives for a call that ended as `outcome`. Throws
 * {@link NotLocalError} for a call that failed without reverting with an error
 * the node's name for is not known here.
 */
export function callAnswer(outcome: LocalCallOutcome): LocalAnswer {
    if (outcome.kind === "return") return { result: outcome.data };
    if (outcome.kind === "revert")
        return {
            error: {
                code: REVERT_ERROR_CODE,
                message: "execution reverted",
                data: outcome.data
            }
        };
    // the node names this one by its message alone, and gives no data
    if (outcome.message === "out of gas")
        return {
            error: { code: EVM_ERROR_CODE, message: "out of gas" }
        };
    const name =
        EVM_ERROR_NAMES[outcome.message] ??
        (outcome.message === "invalid opcode" &&
        outcome.opcode === INVALID_OPCODE
            ? `InvalidCode(Opcode(${INVALID_OPCODE}))`
            : undefined);
    // an error the node has no name for here: only the node can say
    if (!name)
        throw new NotLocalError(
            "unnamedFailure",
            `The local call failed without reverting: ${outcome.message}`
        );
    return {
        error: {
            code: EVM_ERROR_CODE,
            message: `evm error: ${name}`,
            data: "0x"
        }
    };
}

/** JSON-RPC error code the nodes give an estimate that reverts. */
export const EVM_ERROR_CODE = -32603;

/** The methods the light client may answer locally; it can leave a read of one of them to the nodes. */
export const LOCAL_READ_METHODS: ReadonlySet<string> = new Set([
    "eth_call",
    "eth_getStorageAt",
    "eth_getBalance",
    "eth_getCode",
    "eth_getTransactionCount",
    "eth_getBlockByNumber",
    "eth_blockNumber"
]);

/** The account reads of `[address, tag]`, by method, once their params are checked. */
const ACCOUNT_READS: Record<
    "eth_getBalance" | "eth_getCode" | "eth_getTransactionCount",
    (address: string, blockNumber: number | undefined) => LocalRead
> = {
    eth_getBalance: (address, blockNumber) => async (lightClient) => {
        const { value, ...proven } = await lightClient.getBalance(
            address,
            blockNumber
        );
        return { ...proven, value: { result: toQuantity(value) } };
    },
    eth_getCode: (address, blockNumber) => async (lightClient) => {
        const { value, ...proven } = await lightClient.getCode(
            address,
            blockNumber
        );
        return { ...proven, value: { result: value } };
    },
    eth_getTransactionCount: (address, blockNumber) => async (lightClient) => {
        const { value, ...proven } = await lightClient.getTransactionCount(
            address,
            blockNumber
        );
        return { ...proven, value: { result: toQuantity(value) } };
    }
};

/** Where each local read method takes its block tag. */
const BLOCK_TAG_INDEX: Record<string, number> = {
    eth_call: 1,
    eth_getStorageAt: 2,
    eth_getBalance: 1,
    eth_getCode: 1,
    eth_getTransactionCount: 1
};

/**
 * `request`, a local read, asking for the block with the Ethereum hash
 * `blockHash` instead of the latest one (EIP-1898); undefined for the block
 * number, which names no block.
 */
export function atBlock(
    request: JsonRpcPayload,
    blockHash: string
): { method: string; params: unknown[] } | undefined {
    if (request.method === "eth_blockNumber") return undefined;
    if (request.method === "eth_getBlockByNumber")
        return { method: "eth_getBlockByHash", params: [blockHash, false] };
    const params = [...paramsOf(request)];
    params[BLOCK_TAG_INDEX[request.method]] = { blockHash };
    return { method: request.method, params };
}

/** The local read for `request`, or undefined when the nodes must answer it. */
export function parseLocalRead(request: JsonRpcPayload): LocalRead | undefined {
    if (!LOCAL_READ_METHODS.has(request.method)) return undefined;
    const params = paramsOf(request);
    switch (request.method) {
        case "eth_call": {
            const parsed = parseCall(params, CALL_LIMIT_FIELDS);
            const limit =
                parsed && parseCallLimit(params[0] as Record<string, unknown>);
            if (!parsed || !limit) return undefined;
            const call = { ...parsed, ...limit };
            const { number } = blockOfTag(params[1])!;
            return async (lightClient) => {
                const { value, ...proven } = await lightClient.call(
                    call,
                    number
                );
                return { ...proven, value: callAnswer(value) };
            };
        }
        case "eth_getStorageAt": {
            const [address, slot, tag] = params;
            const at = blockOfTag(tag);
            if (
                params.length > 3 ||
                !isAddress(address) ||
                typeof slot !== "string" ||
                !/^0x[0-9a-fA-F]{1,64}$/.test(slot) ||
                !at
            )
                return undefined;
            return async (lightClient) => {
                const { value, ...proven } = await lightClient.getStorageAt(
                    address,
                    slot,
                    at.number
                );
                return { ...proven, value: { result: value } };
            };
        }
        case "eth_getBalance":
        case "eth_getCode":
        case "eth_getTransactionCount": {
            const [address, tag] = params;
            const at = blockOfTag(tag);
            if (params.length > 2 || !isAddress(address) || !at)
                return undefined;
            return ACCOUNT_READS[request.method](address, at.number);
        }
        case "eth_getBlockByNumber": {
            const [tag, withTransactions] = params;
            // the light client holds the header of the latest block only
            if (
                params.length > 2 ||
                tag !== "latest" ||
                withTransactions !== false
            )
                return undefined;
            return async (lightClient) => {
                const { value, ...proven } =
                    await lightClient.getLatestHeader();
                return { ...proven, value: { result: value } };
            };
        }
        case "eth_blockNumber":
            return async (lightClient) => {
                const { value, ...proven } =
                    await lightClient.getLatestHeader();
                return { ...proven, value: { result: value.number } };
            };
        default:
            return undefined;
    }
}
