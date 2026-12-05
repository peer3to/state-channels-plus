# E2E-SyncInstallDecision.test.ts

Test file: [test/e2e/E2E-SyncInstallDecision.test.ts](../../../../../../test/e2e/E2E-SyncInstallDecision.test.ts)

## Overview

Seven workflows run the real sync request between live peers. In the first, three participants
post an anchor and finalize two blocks; a relay that signed neither block answers a participant's
pinned request with a crafted side chain whose tail block at that participant's final height only its
author signed besides the author's own final block. The request fails with no rejection or blacklist,
the participant's final point stays, its dispute is committed and the chain slashes exactly the
author, and the relay stays connected. In the second, an observer present at the opening follows
three final blocks, then its gossip is dropped and its local diamond misses a consumed top-up; its
first request to peer 0 installs nothing and records no rejection or blacklist, and after the missed
log is released its next request to the same peer installs peer 0's head. In the third, a
spectator's JOIN is posted and observed but not consumed, and a relay answers participant 2's request
with a threshold-final block at participant 2's final height that consumes that JOIN. The request
fails with no rejection or blacklist, nothing is installed, participant 2's dispute is committed, and
it signs no block on the fork while it disputes. In the fourth, the same history is served with that
threshold-final block one below participant 2's final point: the proof ends below the final point,
is walked from the anchor, and only the reverse regression kill holds, with the same outcome. In the
fifth, Alice and Bob post the chain anchor and seat Charlie through his JOIN; a spectator relay that
signed neither history answers Charlie's request with Alice and Bob's one-hop side chain above his
final point that never consumes his JOIN. The request fails with no rejection or blacklist, Charlie
keeps his final point and nothing of the side chain is kept. With no block pair, Charlie acts at once:
his one dispute transaction applies the proof of the two conflicting final histories, which slashes
exactly Alice and Bob, and uploads his dispute; the reduced fork continues Charlie's history, and the
relay is not blacklisted. A variant of the fifth holds Charlie's upload construction after it read
the stored proof and sets his per-transaction calldata limit to that proof's `applyFraudProofs`
alone, so the proof and the upload do not fit one transaction: the proof is mined alone first,
slashing exactly Alice and Bob, and his dispute is uploaded alone in a later transaction that lists
both slashes; the lone call carries exactly one proof, of the conflicting-final-histories type. The
calldata limit is lowered through the peer's configuration (`maxTransactionBytes`) to that proof's
size; a lone transaction near the real default limit (about 40 KB) is not exercised. In the sixth and
seventh, a spectator first synced that side chain. In the sixth it joins and, as a pending joiner,
asks Charlie: the request blames Charlie for nothing and the joiner disputes at once; Charlie, whose history now has a final block at the side chain's final height, kills that dispute with one final-history kill (`DisputeConflictsWithFinalState` or `DisputeFinalPointRegression`), exactly Alice and Bob are slashed, and the reduced
fork continues Charlie's history with the joiner seated. In the seventh it asks Charlie as a
spectator: the request blames Charlie for nothing, nothing is installed, and the spectator aborts.

## Tests

- `a participant asks a peer that serves a side chain conflicting with its own final point, whose block there only its author signed besides the author's own final block → the sync request fails, nothing is installed, the participant disputes the fork at once with a double-sign proof that slashes exactly the author, and the relaying peer, which signed neither block, stays connected and unblacklisted`: REQ-SYNC-5-M7W6JX.T1.P7
- `an observer asks for an honest continuation it cannot check from its own final point (its local diamond missed a consumed top-up) → the first request installs nothing and blames nobody; once its local diamond holds the run the next request to the same peer installs the served head`: REQ-SYNC-5-M7W6JX.T1.P8
- `a participant asks a relay that serves the history its own final point loses to (a joiner's JOIN more consumed at that height) → the request fails and blames the relay for nothing, nothing is installed, and the participant disputes the fork at once: its dispute is committed and it signs no block on the fork while it disputes`: REQ-SYNC-5-M7W6JX.T2.P6
- `a participant asks a relay that serves a proof ending one below its own final point, whose final block there has consumed a joiner's JOIN its own final point lacks → the request fails and blames the relay for nothing, nothing is installed, and the participant disputes the fork at once: its dispute is committed and it signs no block on the fork while it disputes`: REQ-SYNC-5-M7W6JX.T2.P8
- `seated Charlie asks a relay that serves the colluders' side chain past his JOIN → nothing is installed and the relay is blamed for nothing; Charlie acts at once: one transaction applies the proof of the two conflicting final histories, which slashes exactly Alice and Bob, who signed both, and uploads his dispute, and the fork reduces to Charlie's history`: REQ-SYNC-5-M7W6JX.T1.P14
- `seated Charlie is served the colluders' side chain past his JOIN, and the proof of the two conflicting final histories with his upload is over his calldata limit → the proof goes alone and is mined first, slashing exactly Alice and Bob; then his dispute is uploaded alone in a later transaction and lists both slashes`: REQ-FP-5-ZXW0J5.T2.P7
- `a spectator that synced the colluders' side chain past seated Charlie's JOIN joins the channel and then asks Charlie, whose final history kills its own → the request blames Charlie for nothing and the pending joiner disputes at once; Charlie kills that dispute with one final-history kill, which slashes exactly Alice and Bob and not the joiner, and the reduction continues Charlie's history with the joiner seated, and the joiner reduces onto that fork`: REQ-SYNC-5-M7W6JX.T1.P16
- `a spectator that synced the colluders' side chain past seated Charlie's JOIN asks Charlie, whose final history kills its own → the request blames Charlie for nothing, nothing is installed, and the spectator aborts: it leaves the channel`: REQ-SYNC-5-M7W6JX.T1.P17
