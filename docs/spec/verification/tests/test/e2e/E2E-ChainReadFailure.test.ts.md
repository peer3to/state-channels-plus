# E2E-ChainReadFailure.test.ts

Test file: [test/e2e/E2E-ChainReadFailure.test.ts](../../../../../../test/e2e/E2E-ChainReadFailure.test.ts)

## Overview

Real sessions show that a chain read no RPC provider answers is fatal at its peer. In the first case two
peers run and the receiver's next timestamp check is refused at the transport. The writer's block
reaches it. The oracles are the reported `ChainReadFailedError`, one refused read that is not made
again, and the receiver's next block height, which stays below the block. With two peers no third peer
can relay a second copy.

In the second case one peer's next read of the chain's snapshot fails when a snapshot update arrives.
The oracles are the reported failure, one failed read with no later one, and the peer's last published
snapshot, which does not change.

## Tests

- `a block whose timestamp read no RPC provider answers at its only receiver is fatal there through the runtime's error funnel: the receiver does not apply it`: REQ-MIRROR-7-W4ADP7.T1.P9
- `a snapshot update whose read no RPC provider answers at a peer fails its event there, which is fatal through the runtime's error funnel: the snapshot is not published`: REQ-MIRROR-7-W4ADP7.T1.P13
