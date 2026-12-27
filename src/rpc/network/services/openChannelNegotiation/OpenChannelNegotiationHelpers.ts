import type { LobbyMatch } from "@/rpc/network/services/lobbyMatching/LobbyMatchingTypes";
import { getChecksumAddress } from "@/utils";
import type {
    JoinChannelStruct,
    OpenChannelStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { ethers, type BytesLike } from "ethers";

export type Address = string;

export const DEFAULT_JOIN_AMOUNT = 500;
export const NEGOTIATION_TIMEOUT_MS = 20_000;
// Seconds the proposer adds to the current time for the open-channel deadline.
// The receiver bounds the proposed deadline against this.
export const OPEN_CHANNEL_DEADLINE_SECONDS = 60;
// Least time a proposed deadline must leave for the receiver's submission.
// A closer deadline is invalid, so the proposer cannot make it pay for an
// `open` that reverts as expired.
export const OPEN_CHANNEL_MIN_REMAINING_SECONDS =
    OPEN_CHANNEL_DEADLINE_SECONDS / 2;
const NEGOTIATED_PREFIX_BYTES = 8;
/** First bytes of every negotiated channel ID (`UtilityFacet.sol`). */
const NEGOTIATED_CHANNEL_PREFIX = ethers.dataSlice(
    ethers.id("peer3.state-channel.negotiated-channel.v2"),
    0,
    NEGOTIATED_PREFIX_BYTES
);

export const compareAddresses = (a: Address, b: Address): number => {
    const aBig = BigInt(getChecksumAddress(a));
    const bBig = BigInt(getChecksumAddress(b));
    if (aBig < bBig) return -1;
    if (aBig > bBig) return 1;
    return 0;
};

/**
 * The channel ID of a match and the salt its opening terms carry. The chain
 * computes the same ID (`UtilityFacet.sol`), so only this pair can open it.
 */
export function deriveNegotiatedChannel(match: LobbyMatch): {
    channelId: string;
    salt: string;
} {
    const selector = getChecksumAddress(match.selectorAddress);
    const advertiser = getChecksumAddress(match.advertiserAddress);
    if (selector === advertiser) {
        throw new Error("Negotiated channel requires two different peers");
    }
    if (
        !ethers.isHexString(match.selectorChallenge, 32) ||
        !ethers.isHexString(match.advertiserChallenge, 32) ||
        match.selectorChallenge === ethers.ZeroHash ||
        match.advertiserChallenge === ethers.ZeroHash
    ) {
        throw new Error(
            "Negotiated channel challenges must be nonzero bytes32"
        );
    }
    if (!ethers.isHexString(match.attemptNonce, 32)) {
        throw new Error("Negotiated channel attempt must be bytes32");
    }
    const isSelectorLower = compareAddresses(selector, advertiser) < 0;
    const salt = ethers.keccak256(
        ethers.concat(
            isSelectorLower
                ? [match.selectorChallenge, match.advertiserChallenge]
                : [match.advertiserChallenge, match.selectorChallenge]
        )
    );
    const digest = ethers.keccak256(
        ethers.AbiCoder.defaultAbiCoder().encode(
            ["address[]", "bytes32"],
            [
                isSelectorLower
                    ? [selector, advertiser]
                    : [advertiser, selector],
                salt
            ]
        )
    );
    return {
        channelId: ethers.concat([
            NEGOTIATED_CHANNEL_PREFIX,
            ethers.dataSlice(digest, 0, 32 - NEGOTIATED_PREFIX_BYTES)
        ]),
        salt
    };
}

/** Whether the chain computes `channelId` from the participants that open it. */
export function isNegotiatedChannelId(channelId: BytesLike): boolean {
    return (
        ethers.dataSlice(channelId, 0, NEGOTIATED_PREFIX_BYTES) ===
        NEGOTIATED_CHANNEL_PREFIX
    );
}

/**
 * Returns a reason string if a peer-proposed OpenChannel does not match the
 * locally negotiated terms, or null if it matches. The receiver must only
 * co-sign the exact terms it negotiated, never the peer's arbitrary fields.
 */
export function getOpenChannelProposalMismatch(
    decoded: OpenChannelStruct,
    expected: {
        channelId: BytesLike;
        salt: BytesLike;
        participants: [Address, Address];
        balances: OpenChannelStruct["balances"];
        /** Application opening data both peers derive locally; empty by default. */
        data?: BytesLike;
    },
    /** Inclusive bounds for the proposed deadline, in seconds. */
    deadline: { minSeconds: number; maxSeconds: number }
): string | null {
    if (
        ethers.hexlify(decoded.channelId) !== ethers.hexlify(expected.channelId)
    ) {
        return "channelId mismatch";
    }
    if (ethers.hexlify(decoded.salt) !== ethers.hexlify(expected.salt)) {
        return "salt mismatch";
    }
    if (decoded.participants.length !== expected.participants.length) {
        return "participants length mismatch";
    }
    for (let i = 0; i < expected.participants.length; i++) {
        if (
            getChecksumAddress(String(decoded.participants[i])) !==
            getChecksumAddress(expected.participants[i])
        ) {
            return `participant ${i} mismatch`;
        }
    }
    if (decoded.balances.length !== expected.balances.length) {
        return "balances length mismatch";
    }
    for (let i = 0; i < expected.balances.length; i++) {
        if (
            BigInt(decoded.balances[i].amount) !==
            BigInt(expected.balances[i].amount)
        ) {
            return `balance ${i} amount mismatch`;
        }
        if (
            ethers.hexlify(decoded.balances[i].data) !==
            ethers.hexlify(expected.balances[i].data)
        ) {
            return `balance ${i} data mismatch`;
        }
    }
    if (
        ethers.hexlify(decoded.data) !== ethers.hexlify(expected.data ?? "0x")
    ) {
        return "data mismatch";
    }
    const deadlineSeconds = Number(decoded.deadlineTimestamp);
    if (
        !Number.isFinite(deadlineSeconds) ||
        deadlineSeconds < deadline.minSeconds ||
        deadlineSeconds > deadline.maxSeconds
    ) {
        return "deadline out of range";
    }
    return null;
}

/** The opening before its genesis hash is known. */
export type OpeningTerms = Omit<OpenChannelStruct, "genesisStateHash">;

/** The joins `open` deposits for these terms, in participant order. */
export function openChannelJoins(terms: OpeningTerms): JoinChannelStruct[] {
    return terms.participants.map((participant, i) => ({
        channelId: terms.channelId,
        participant,
        deadlineTimestamp: terms.deadlineTimestamp,
        balance: terms.balances[i]
    }));
}
