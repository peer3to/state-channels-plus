# E2E-Spectate.test.ts

Test file: [test/e2e/E2E-Spectate.test.ts](../../../../../../test/e2e/E2E-Spectate.test.ts)

## Overview

The suite drives the spectator lifecycle end to end with real peers and a real chain. It covers same-fork and successor syncs, promotion to participant with concurrent joiners, joins at genesis, request targets, and payloads that a byzantine responder changes.

- The guard case sends a request on a transport without a completed handshake. It expects the guard error and no endpoint call.
- The forged-genesis cases serve the genesis one second late to the author of the fork's first block. The author keeps the chain genesis, and its block 1 is not slashable.
- The lagging-provider case holds the participant's provider back while a snapshot post lands. The sync waits for the payload's chain block and then completes.
- The chain-final window cases add a fabricated inbound successor or forged confirmations to the served window. None of them is stored, signed or served later.
- The overlapping case holds the answer of one source while another source's sync installs a later final point. The local state is kept.
- The unreduced-window cases connect a joiner inside or after the kill period. Inside it the joiner aborts after one request. After it the joiner recomputes the window through the chain's reduction call and syncs.
- The probe case asks an honest participant while the kill period is open. The request gives no verdict.

The spectator joins use `addSpectatorAuthoring`, so the participants keep authoring during the spawn. The suite does not cover the balance invariant or the absence of transactions (`INV-SYNC-4-Z6HER7`).

## Tests

- `overlapping newcomer gossip waits for its membership proof without blacklisting`: none
- `spectator rejects an invalid envelope without executing or relaying it`: REQ-GOSSIP-3-HQZNQX.T1.P7
- `spectator parks not-ready work without executing or relaying it`: REQ-GOSSIP-3-HQZNQX.T1.P8
- `new participant gossip can precede another peer applying insertion`: REQ-GOSSIP-4-J5Z4DF.T1.P13
- `a new joiner slow to answer the admission sync is not blacklisted and is admitted on a later block`: REQ-GOSSIP-4-J5Z4DF.T1.P47
- `verified sync promotes an off-chain inserted spectator before chain membership changes`: REQ-SM-11-VVP01C.T1.P17
- `spectators apply fresh and late confirmations without relaying and still serve sync`: REQ-GOSSIP-3-HQZNQX.T1.P4
- `spectator becomes participant through an off-chain balance transfer`: REQ-GOSSIP-4-J5Z4DF.T1.P12
- `full-capacity insertion advances the turn without promoting a spectator`: REQ-SM-11-VVP01C.T1.P16
- `should NOT allow spectate RPC before handshake completes`: INV-RPC-1-SJS2T6.T1.P3, INV-RPC-1-SJS2T6.T1.P6, UNIT-TEST-SPECTATE-METHODS-1-ZAB4YH.P3, REQ-RPC-7-9CBSHK.T1.P4, INTEGRATION-TEST-RPC-2-PBZ4QY.P2, INTEGRATION-TEST-RPC-4-EXZ35F.P4
- `should spectate successfully when on-chain snapshot is already on the same fork`: INV-SYNC-1-XCQZ28.T1.P2, UNIT-TEST-SPECTATE-METHODS-1-ZAB4YH.P1, REQ-SYNC-1-T2589H.T1.P1, UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P1, REQ-MSG-9-BFN9P5.T1.P1
- `byzantine responder serves a timestamp-altered genesis before the first produced block -> the writer rejects it, never stores it, and its block 1 is not slashable`: INV-SYNC-1-XCQZ28.T1.P12
- `byzantine responder serves a timestamp-altered successor genesis before its first produced block -> the writer rejects it, installs the chain genesis, and its block 1 is not slashable`: INV-SYNC-1-XCQZ28.T1.P21
- `byzantine responder serves a genesis-case dispute window whose genesis timestamp is altered -> the participant rejects it and keeps the genuine genesis, and the dispute still resolves`: INV-SYNC-1-XCQZ28.T1.P23
- `spectate atomic persistence and setState`: INV-SYNC-3-A7A2ED.T1.P29
- `skips latest state persistence when local storage is already ahead`: INV-SYNC-3-A7A2ED.T1.P30
- `should spectate successfully even when it must traverse forks (dispute -> reduced fork)`: none
- `keeps its view and keeps spectating when a verified sync history conflicts with a retained block no signer of the sync history signed`: REQ-SYNC-11-79QHQY.T1.P4
- `participant whose provider lags a snapshot post syncs from a responder that saw it → the sync waits for its provider to catch up and completes; responder kept`: INV-SYNC-2-AT3RXE.T1.P6
- `responder injects an inbound successor into an unadopted chain-final window → the synced participant never stores or signs it`: INV-SYNC-1-XCQZ28.T1.P11
- `responder injects an inbound successor and the participant's subscribed inbound log is lost → the participant ends with the genuine block and never stores or signs the successor`: INV-SYNC-1-XCQZ28.T1.P14
- `responder forges the confirmations and snapshot of an unadopted chain-final window → the synced participant later serves the window by its chain result alone, none of the forged confirmations`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P36
- `pre-dispute spectator disconnects after resolve; post-dispute joiner syncs from surviving honest responders`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P23
- `a self-removed peer still listed by the held chain snapshot serves the successor genesis only → the new observer catches up to the survivors without aborting or blacklisting`: REQ-SYNC-1-T2589H.T1.P16
- `the survivors stay idle and dispute the reduced fork while the observer holds only its genesis → the observer, a non-participant behind the reduced head, aborts cleanly at its reduction, nobody blacklists it and the survivors resolve the dispute`: REQ-DVP-2-RG8QR3.T1.P2
- `via forceInboundJoin`: none
- `via joinChannel`: none
- `joinChannel survives dispute on reduced fork`: none
- `joinChannel before forceInboundJoin → both joiners participate`: none
- `forceInboundJoin before joinChannel → the pre-signed confirmation reverts ErrorJoinChannelConfirmationNotThresholdSigned, and joinChannel collects it again once with the pending participant's countersignature and lands`: UNIT-TEST-JOIN-CHANNEL-FACET-1-VBJY1A.P11, UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P78, REQ-JOINSIG-1-D5P6WP.T1.P12, REQ-TJOIN-5-Q795M7.T1.P24
- `survives dispute on reduced fork`: none
- `should spectate successfully when joining at genesis state`: none
- `should spectate successfully when joining at block 0`: none
- `the source with the older final point answers after the other source's sync installed a later base → the local state is kept, no source is cut, and the next live blocks execute`: INV-SYNC-3-A7A2ED.T1.P33
- `an above-latest target can't be proven, so the responder blacklists the requester and the requester strikes the responder`: UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P3, UNIT-TEST-SPECTATE-METHODS-1-ZAB4YH.P2, REQ-SYNC-1-T2589H.T1.P6
- `serves the latest sync payload for minimum height 0 while ahead`: REQ-SYNC-1-T2589H.T1.P3, UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P2
- `serves a newer sync payload when the minimum is the leave-block height`: UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P7, REQ-SYNC-1-T2589H.T1.P17
- `serves a newer sync payload across a leave above the minimum height`: REQ-SYNC-1-T2589H.T1.P5
- `a joiner whose initial sync lands in an open kill period gets no verdict for the unreduced window → its channel aborts once at once: one request, no other participant asked, no blacklist`: REQ-SYNC-10-J8A5X2.T1.P13, UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P22
- `a fresh joiner whose served window is past its kill period but unreduced on chain recomputes it through the chain's reduction call and syncs: one request, no abort, no blacklist`: REQ-SYNC-4-AWHFPA.T1.P23
- `a joiner's responder cutting it while its initial sync request runs → the channel aborts once at once, with no internal error and no other participant asked`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P23
- `a participant's source probe while the tip fork's kill period is open proves nothing and gives no verdict: one request, no wait for the reduction, its honest responder kept`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P37
- `suppressed dispute event on the responder → the on-chain window is recovered and its successor is proved`: none
- `a spectator sees posted junk calldata → no forced timeout check and it stays synced`: REQ-BLOCK-PIPE-3-WW2SB7.T1.P19
