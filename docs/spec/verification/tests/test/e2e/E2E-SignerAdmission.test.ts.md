# E2E-SignerAdmission.test.ts

Test file: [test/e2e/E2E-SignerAdmission.test.ts](../../../../../../test/e2e/E2E-SignerAdmission.test.ts)

## Overview

Three real peers stage a joiner that joins and leaves; the leaver's snapshot posts are suppressed, so its exit never lands and the chain's anchor stays the fork genesis. One peer then loses the blocks that would make the join final, so its one hop from the genesis spans the join and the exit. That peer receives the joiner's signature on the block after its exit as a network delivery from another peer. The suite checks that the peer admits it without cutting the sender, that the other peer (whose final point is past the exit) strips it without cutting the re-gossiping peer, and that the chain contract's milestone walk from the genesis accepts the hop with that signature and does not prove it without that signature.

## Tests

- `a joiner added and removed in one hop signs the latest block above its exit → peers admit its relayed signature without cutting the sender, and the chain's milestone walk from the genesis proves the hop final only with that signature`: REQ-BLOCK-PIPE-11-DCHAJ2.T1.P13, REQ-FIN-7-RTZWQZ.T1.P21
