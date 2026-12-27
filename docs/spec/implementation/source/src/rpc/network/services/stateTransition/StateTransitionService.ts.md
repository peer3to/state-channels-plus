# StateTransitionService.ts

> **Source:** [src/rpc/network/services/stateTransition/StateTransitionService.ts](../../../../../../../../../src/rpc/network/services/stateTransition/StateTransitionService.ts)

## Requirements

- [`REQ-GOSSIP-1-HTK3NX` (Thin attributed ingress)](../../../../../../../specification/peer-communication/block-gossip.md#req-gossip-1-htk3nx)
- [`REQ-GOSSIP-5-2EQ7P6` (Live gossip waits for the initial sync)](../../../../../../../specification/peer-communication/block-gossip.md#req-gossip-5-2eq7p6)
- [`REQ-BLOCK-PIPE-14-64VHKK` (Blocks before the observed opening)](../../../../../../../specification/block-progression/block-processing.md#req-block-pipe-14-64vhkk)

## UNIT-TEST-STATE-TRANSITION-SERVICE-1-W4MKDS

Gating

- Setup: Dispatch pre/post handshake
- Oracle: Only authenticated senders reach the endpoint

- [ ] `UNIT-TEST-STATE-TRANSITION-SERVICE-1-W4MKDS.P1` — gated pre-auth
- [ ] `UNIT-TEST-STATE-TRANSITION-SERVICE-1-W4MKDS.P2` — authenticated pass
