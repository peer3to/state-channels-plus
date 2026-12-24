# lightClient.ts

> **Source:** [src/types/lightClient.ts](../../../../../../src/types/lightClient.ts)

## Requirements

- [`REQ-LC-13-A4P3HJ` (The light client runs in a root of its own, one per participant, in the thread…)](../../../../specification/runtime/light-client.md#req-lc-13-a4p3hj)

The ABI shapes in which a light client call or estimate request and a quantity cross between the chain access and the
light client root, encoded with the SDK's codec. Each optional field of a request carries a presence flag, so that a
field the request leaves out stays out and one set to zero stays set.
