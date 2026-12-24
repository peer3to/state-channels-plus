# E2E-ChainReadSiteFixes.test.ts

Test file: [test/e2e/E2E-ChainReadSiteFixes.test.ts](../../../../../../test/e2e/E2E-ChainReadSiteFixes.test.ts)

## Overview

Real harness sessions fail one chain read at a named site. In the first case three peers run; the first
peer's channel listener is cleared and its next head read fails, so the select rejects, the failure is
reported as fatal, and the subscription count stays zero. A second select then subscribes, which shows
that the key and the listener were undone. In the second case a peer that was away is removed by a
snapshot it never installed, and its removal check read fails; the oracle is the host error with that
failure. The case does not read the peer's membership afterwards. In the third case two peers meet in a
lobby while the lower peer's channel select head read fails; the oracles are the host error at that
peer and that neither peer has the other blacklisted. In the fourth case the third of three peers runs
behind two proxied nodes; the first node stops pushing, a join lands, and the proxied peer's watermark
reaches the join event's block with the event handled once. A read made through the host, pinned to the
event's block past the first node's head, shows through the proxies that no read pinned past the lag
went to the first node and that the second node served them. The case pins one read itself because the
runtime reads of a peer that is not the joiner are all at the latest block
(`FIND-VERIFY-2-S3VET3`).

## Tests

- `a channel select whose head read fails leaves no listener set: the next select of the channel subscribes it`: REQ-MIRROR-7-W4ADP7.T1.P51
- `a peer removed by a snapshot it never installed, whose removal check read no RPC provider answers, is fatal: the runtime's error funnel reports the chain read failure`: none
- `an open negotiation whose own channel select read no RPC provider answers is fatal at that peer: the runtime's error funnel reports the chain read failure and neither peer blacklists the other`: REQ-MIRROR-7-W4ADP7.T1.P53
- `a peer whose first RPC node lags its own pushed head reads pinned blocks through the second node and takes a join's events: no event is dropped and the watermark follows`: REQ-CHAINOBS-5-CKK3ZN.T1.P11
