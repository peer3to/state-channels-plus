// @spec-test-coverage-ignore: own-dispute construction driven through the public submission method, shared by the dispute unit declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { DisputeEthersType } from "@/types/disputes";
import { DisputeAuditingDataEthersType } from "@/types/ethers";
import type { Address, ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import type {
    DisputeAuditingDataStruct,
    DisputeStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** What a peer's `dispute()` built, before it is signed. */
export type ConstructedOwnDispute = {
    dispute: DisputeStruct;
    auditingData: DisputeAuditingDataStruct;
    /** Solidity types and slashes of the fraud proofs that go before it. */
    fraudProofs: { proofType: number; slashes: string[] }[];
};

/**
 * `peer`'s dispute of `forkId`, built by its `dispute(forkId)`. Record-only:
 * the real construction runs under the dispute's freeze and its result is
 * recorded, then the attempt ends before the upload, so the fork is left
 * undisputed. `expectedSlashes`: the slashes a kill in the same bundle would
 * land first. A failed construction rejects with its error, which is also
 * reported as fatal.
 */
export async function constructOwnDispute(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId,
    options: { expectedSlashes?: Address[] } = {}
): Promise<ConstructedOwnDispute> {
    const built = await h.execOnHost(
        peer,
        async (sm, args, { ethers }) => {
            const builder = sm.disputeManager["disputeBuilder"];
            const construct = builder.constructDispute;
            const encode = (type: string, value: unknown) =>
                ethers.AbiCoder.defaultAbiCoder().encode([type], [value]);
            let recorded:
                | {
                      encodedDispute: string;
                      encodedAuditingData: string;
                      fraudProofs: { proofType: number; slashes: string[] }[];
                  }
                | undefined;
            builder.constructDispute = async (forkId, buildOptions) => {
                builder.constructDispute = construct;
                const result = await construct.call(builder, forkId, {
                    ...buildOptions,
                    ...(args.expectedSlashes && {
                        expectedSlashes: args.expectedSlashes
                    })
                });
                if (result)
                    recorded = {
                        encodedDispute: encode(
                            args.disputeType,
                            result.dispute
                        ),
                        encodedAuditingData: encode(
                            args.auditingDataType,
                            result.auditingData
                        ),
                        fraudProofs: result.fraudProofsToApply.map((proof) => ({
                            proofType: Number(proof.proofType),
                            slashes: proof.slashes.map(String)
                        }))
                    };
                return undefined;
            };
            try {
                await sm.disputeManager.dispute(args.forkId);
            } finally {
                builder.constructDispute = construct;
            }
            if (!recorded)
                throw new Error(`No dispute of fork ${args.forkId} was built`);
            return recorded;
        },
        {
            forkId,
            expectedSlashes: options.expectedSlashes,
            disputeType: DisputeEthersType,
            auditingDataType: DisputeAuditingDataEthersType
        },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
    return {
        dispute: Codec.decode(built.encodedDispute, Type.Dispute),
        auditingData: Codec.decode(
            built.encodedAuditingData,
            Type.DisputeAuditingData
        ),
        fraudProofs: built.fraudProofs
    };
}

/** The dispute of the active fork `disputer` signed, stored by `peer`: `peer` knows of the fork's window. */
export async function storeStandingDispute(
    h: MathPeerTestHarness,
    peer: Peer,
    disputer: Peer
): Promise<void> {
    const { disputeConfirmation } = await h.dispute.fetchConstructedDispute(
        disputer.index
    );
    await h.execOnHost(
        peer,
        (sm, args) =>
            sm.storage.disputes.storeDisputeConfirmation({
                signedDispute: {
                    encodedDispute: args.encodedDispute,
                    signature: args.signature
                },
                signatures: []
            }),
        {
            encodedDispute: String(
                disputeConfirmation.signedDispute.encodedDispute
            ),
            signature: String(disputeConfirmation.signedDispute.signature)
        }
    );
}

/**
 * `peer` decides whether its own dispute of `forkId` adds evidence next to
 * `theirs` (`DisputeBuilder.canAddEvidence`). Returns the answer and what
 * the comparison did with its own dispute: whether it reused the one built
 * for the previous comparison, whether its inputs were the same, and
 * whether it posts its auditing data.
 */
export async function compareWithOwnEvidence(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: ForkId,
    theirs: DisputeStruct
): Promise<{
    isEvidenceAdded: boolean;
    isReused: boolean;
    isSameInputs: boolean;
    postedAuditingData: boolean;
}> {
    return h.execOnHost(
        peer,
        async (sm, args, { ethers }) => {
            const [dispute] = ethers.AbiCoder.defaultAbiCoder().decode(
                [args.disputeType],
                args.encodedDispute
            );
            const builder = sm.disputeManager["disputeBuilder"];
            // private: the dispute kept for comparisons
            const previous = builder["built"].get(args.forkId);
            const isEvidenceAdded = await builder.canAddEvidence(
                args.forkId,
                dispute
            );
            const current = builder["built"].get(args.forkId)!;
            return {
                isEvidenceAdded,
                // a build returns new objects: identity is reuse
                isReused: current.dispute === previous?.dispute,
                isSameInputs: current.fingerprint === previous?.fingerprint,
                postedAuditingData: current.dispute.postedAuditingData
            };
        },
        {
            forkId,
            disputeType: DisputeEthersType,
            encodedDispute: Codec.encode(theirs, Type.Dispute) as string
        },
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
}
