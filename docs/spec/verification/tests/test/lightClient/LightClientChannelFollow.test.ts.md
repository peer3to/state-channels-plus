# LightClientChannelFollow.test.ts

Test file: [test/lightClient/LightClientChannelFollow.test.ts](../../../../../../test/lightClient/LightClientChannelFollow.test.ts)
Exercises: [StateChannelEventListener.ts](../../../../implementation/source/src/StateChannelEventListener.ts.md), [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md), [LightClientSubscriptions.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions.ts.md)

## Overview

The suite runs two participants with the light client on over a peer3 slot node started with
`--light-client`, with a proxy in front of the node for one participant. The participant starts
reading the chain, then selects, clears, switches and disposes its channel listener through the
validation probe. The oracle is the subscribes and unsubscribes the proxy forwarded, in order, with
the contract address and channel key the participant reports and the state machine address the manager's own storage holds on chain: the participant holds one subscription
of its state channel manager, which names the state machine contract as a whole contract and the keys of the manager's fixed slots, and subscribes it again whenever the followed topics change. The last two tests keep new heads from the participant and hold its pushed blocks while another participant posts a snapshot; the oracles are that neither the event nor a read settles while the pushes are held, and the snapshot the read then answers. The suite runs only
with `--lc-tests --parachain` and `PEER3_NODE_LIGHT_CLIENT=1` (forwarded on a distributed run), and
fails at once otherwise.

## Tests

- `subscribes its state channel manager with no topic, and with it the whole state machine contract its audits run and the manager's fixed slots, when it starts reading the chain`: REQ-LC-8-BBYC51.T1.P5
- `subscribes the channel contract with the channel's id as topic when it selects the channel`: REQ-LC-8-BBYC51.T1.P1
- `ends the channel's subscription when the selection is cleared`: REQ-LC-8-BBYC51.T1.P2
- `ends the channel's subscription when the channel listener is disposed`: REQ-LC-8-BBYC51.T1.P3
- `ends the channel's subscription before it subscribes another channel it selects`: REQ-LC-8-BBYC51.T1.P4
- `handles a channel event only once its block was pushed, and a read made meanwhile answers from that block, though no new head arrived`: REQ-LC-1-JT5PKT.T1.P30, REQ-LC-25-4X9H5A.T1.P1
- `handles a channel event a reopened socket delivered only once its block was pushed, and a read made meanwhile answers from that block, though no new head arrived`: REQ-LC-1-JT5PKT.T1.P31, REQ-LC-25-4X9H5A.T1.P2
