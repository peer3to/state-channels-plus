# AConsumerFacet.sol

> **Source:** [contracts/V1/StateChannelDiamondProxy/AConsumerFacet.sol](../../../../../../../contracts/V1/StateChannelDiamondProxy/AConsumerFacet.sol)

## Requirements

- [`REQ-ENFSM-3-JZK0FB` (Genesis derivation)](../../../../../specification/enforcement/execution-and-consumer.md#req-enfsm-3-jzk0fb)
  Partial: `openChannelGenesis` is `view` by signature and returns only the encoded state; the manager never runs it and records the hash the signers agreed, so the balance total and the seated participants of the genesis are integrator-owned and checked by no party ([`OQ-19-Y8FDQX` (Channel-balance invariant enforcement points)](../../../../open-questions.md#oq-19-y8fdqx)). Self-containment is integrator-owned too: the SDK runs the hook on a local copy of this facet's code, so a hook that calls another contract, an external linked library included, fails there.
- [`REQ-ENFSM-2-G4HBKG` (Adapter confinement)](../../../../../specification/enforcement/execution-and-consumer.md#req-enfsm-2-g4hbkg)
- [`REQ-ENFSNAP-5-WY8M4P` (Close-out of a channel's residual)](../../../../../specification/enforcement/snapshot-adoption.md#req-enfsnap-5-wy8m4p)
  Partial: `withdraw` receives the residual as an exit to the zero address; routing it to a destination the consumer owns is integrator-owned and the abstract facet cannot enforce it ([`OQ-IMPL-CLOSE-RESIDUAL-1-W05638` (Resolved residual funds when a channel closes)](../../../../open-questions.md#oq-impl-close-residual-1-w05638)).
