# E2E-ChainReadFailure.test.ts

Test file: [test/e2e/E2E-ChainReadFailure.test.ts](../../../../../../test/e2e/E2E-ChainReadFailure.test.ts)

## Overview

Real sessions show that a chain read that gets no answer costs no work. In the first case two peers run; the
receiving peer's next timestamp check is refused at the transport. The next writer's block reaches it, its
validation puts the dequeued block back under its queue timeout, and the block is applied from that queue:
both peers store it, no calldata is posted as a fallback, and a further block is applied too. With two peers
no third peer can relay a second copy, so the queue is the only way the block is applied.

In the second case a peer's read of the posted snapshot, pinned at the update's block, fails once. The
handler waits and reads again, membership receives the snapshot the chain holds, and the peer's completed-block
marker passes the update's block and a later update's block, so later events are handled.

## Tests

- `a block whose timestamp read fails once at its only receiver is still applied from the queue and the channel progresses`: REQ-MIRROR-7-W4ADP7.T1.P9
- `a snapshot update whose read fails once at a peer is still published there and the peer handles the later snapshot update`: REQ-MIRROR-7-W4ADP7.T1.P13
