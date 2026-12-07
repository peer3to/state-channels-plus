# E2E-ChainReadSiteFixes.test.ts

Test file: [test/e2e/E2E-ChainReadSiteFixes.test.ts](../../../../../../test/e2e/E2E-ChainReadSiteFixes.test.ts)

## Overview

Real harness sessions show the sites that read the chain and used to take a read that got no answer for a verdict. In the
first case three peers run; the first peer's channel listener is cleared and its next head read fails once through the harness's
chain-read control, so restoring the listener fails and leaves the subscription count at zero; restoring it again then
subscribes it (the subscription counts are the oracle), which shows the key and listener were undone. In the second, a
participating peer runs the removal check on a snapshot that lists no participant and that it never installed, called through
the host with the signer's chain read failing once through the stub; the stub's recorded answers show the check read again and
the chain listed the signer, no membership was dropped, and the peer is still `PARTICIPATING`. A further case stages a peer removed by a snapshot it never installed (the paused-tab cycle) and fails its first removal read once through the stub: the recorded answers show only "not listed" after the failed read, the membership is dropped, and the peer is `SYNCED` with one `onLeftChannel`. In the third, two peers meet in
a lobby while the lower peer's channel select head read fails once; both peers reach `PARTICIPATING` and neither has the other
blacklisted. In the fourth, three peers run with the third behind two proxied nodes; the first node stops pushing (its
subscription notifications are held), a join lands, and the proxied peer's watermark reaches the join event's block with the
event handled once. A read made through the host, pinned to the event's block past the first node's head, shows through the
proxies that no read pinned past the lag went to the first node and that the second node served them. The case pins one read
itself because the runtime reads of a peer that is not the joiner are all at the latest block
(`FIND-VERIFY-2-S3VET3`).

## Tests

- `a channel select whose head read fails leaves no listener set: the next select of the channel subscribes it`: REQ-MIRROR-7-W4ADP7.T1.P51
- `a removal check whose chain read got no answer reads again, and ends nothing while the chain still lists the signer`: REQ-MIRROR-7-W4ADP7.T1.P52
- `a peer removed by a snapshot it never installed, whose first removal check read got no answer, reads again, finds the chain no longer lists it and leaves`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P64, REQ-MIRROR-7-W4ADP7.T1.P55
- `an open negotiation whose own channel select read got no answer ends without blaming the counterparty: it is not blacklisted and the pair opens one channel`: REQ-MIRROR-7-W4ADP7.T1.P53
- `a peer whose first RPC node lags its own pushed head reads pinned blocks through the second node and takes a join's events: no event is dropped and the watermark follows`: REQ-CHAINOBS-5-CKK3ZN.T1.P11
