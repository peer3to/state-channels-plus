# E2E-HiddenPredecessorTimeout.test.ts

Test file: [test/e2e/E2E-HiddenPredecessorTimeout.test.ts](../../../../../../test/e2e/E2E-HiddenPredecessorTimeout.test.ts)

## Overview

Alice hides her block from one peer, so Bob times out Alice while Charlie times out Bob at the next height. Both dispute upload orders are tested, also with equal timestamps of the hidden block and its predecessor: the reduction takes Bob's timeout, removes Alice and slashes nobody. Other cases post the hidden block on chain before her deadline, after her deadline (the chain refuses it), and, with a timestamp after her turn, while the plain timeouts are in flight and after them. The last two cases have a side block that consumes a JOIN at a finalized height, and one author that signs two different blocks for two readers; the second is slashed from her two signatures. The oracles are the final participants, the slashes, the kills and the recorded uploads with their refusals.

## Tests

- `Charlie's timeout of Bob lands before Bob's timeout of Alice → the reduction takes Bob's: Alice is removed, Bob and Charlie stay, nobody is slashed`: INV-DIS-8-1GY6Q5.T1.P39
- `Bob's timeout of Alice lands before Charlie's timeout of Bob → the reduction takes Bob's: Alice is removed, Bob and Charlie stay, nobody is slashed`: INV-DIS-8-1GY6Q5.T1.P42
- `the hidden block has the timestamp of its predecessor and Charlie's timeout of Bob lands first → Bob's timeout of Alice still wins`: none
- `the hidden block has the timestamp of its predecessor and Bob's timeout of Alice lands first → Bob's timeout of Alice still wins`: none
- `Alice posts the hidden block before her deadline → Bob learns it from the chain, his response time counts from the post, and his next block is accepted with no dispute`: none
- `Alice posts the hidden block after her deadline → the chain refuses the post and Bob's plain timeout goes through: the reduction removes her, Bob and Charlie stay, nobody is slashed`: REQ-DISPUTE-PIPE-10-BT8YAR.T1.P31
- `Alice's block has a timestamp after her turn and she posts it while the plain timeout uploads of Bob and Charlie are in flight → the chain refuses both, and both upload forced ones: the reduction removes her, Bob and Charlie stay and are not slashed`: REQ-DISPUTE-PIPE-11-HRGJ43.T1.P3
- `Alice's block has a timestamp after her turn and she posts it after the plain timeouts of Bob and Charlie → an audit still accepts Bob's dispute: the reduction removes her, Bob and Charlie stay and are not slashed`: none
- `old branch: Alice's side block consumes the JOIN at a height Bob finalized and pruned, and Charlie times Bob out right after it → the reduction continues Bob's final history without Charlie's timeout: Alice, Bob and Charlie stay, and nobody is killed or slashed`: INV-DIS-8-1GY6Q5.T1.P34
- `both histories share the final block: Alice signs one block for Bob, who writes the next, and another for Charlie, who times Bob out → the timeout is selected, but the audit proves Alice's two signatures: she is slashed, Bob and Charlie stay`: none
