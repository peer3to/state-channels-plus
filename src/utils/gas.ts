/**
 * Extra gas on top of a transaction's estimate, in percent, applied by the chain
 * signers (HostNonceManager, ClientChainSigner) to every send without a limit.
 *
 * An estimate is exact for the chain state when it is taken and has no headroom.
 * A concurrent transaction included first can make ours cost more. Seen live with
 * disputes: honest peers detect the same fraud and race to dispute; each late
 * disputer skips the applied fraud proof, but its upload costs more for every
 * disputer already in the window (_hadParticipantPostedEvidence reads the whole
 * hasPosted list). A peer estimated as the 2nd disputer (311,723) and was
 * included as the 3rd: out of gas at 305,268 inside the proxy's delegatecall
 * ("Delegatecall failed", no reason). Its retry landed at evidencePeriodEnd, so
 * the honest dispute was refused (RaceConditionDisputeEvidencePeriodExpired).
 *
 * No fixed limit is used: consumer state machines make costs vary.
 *
 * Changed from 50 to 30 on 3 Dec 2026 with the light client's local estimates.
 * Not checked under local estimates: the dispute race test (honest peers racing
 * on one invalid block) sends uploads that replay a transition, and their limit
 * is the estimate plus the replay requirement, not this headroom
 * (DisputeManager.fraudProofGasLimit). Uploads that replay nothing rely on this
 * headroom alone: UploadRaceHeadroom.test.ts races 31 of them behind each other
 * on one window, against the node's estimates. The last to land used 1.170
 * times its estimate on hardhat and 1.019 on the peer3 chain (6 Dec 2026).
 */
export const GAS_ESTIMATE_HEADROOM_PERCENT = 30n;

/** A gas limit with GAS_ESTIMATE_HEADROOM_PERCENT headroom over `estimate`. */
export function withGasHeadroom(estimate: bigint): bigint {
    return estimate + (estimate * GAS_ESTIMATE_HEADROOM_PERCENT) / 100n;
}
