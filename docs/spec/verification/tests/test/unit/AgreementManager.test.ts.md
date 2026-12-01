# AgreementManager.test.ts

Test file: [test/unit/AgreementManager.test.ts](../../../../../../test/unit/AgreementManager.test.ts)

## Overview

The suite drives AgreementManager and StateProofModule through harness queries and its public methods on live channels.
It checks latest signer evidence, everyone-signed predicates, milestone-only `buildStateProof`,
final and latest snapshot selection, and reduction inputs. Built proofs are checked by the chain
verifier. The genesis case keeps an unfinalized block-zero run in one milestone and checks the
replay index and genesis final snapshot. Other cases cover membership changes, missing signatures,
unknown forks, a height below the anchor (`buildStateProof` throws, `tryBuildStateProof` returns no proof), concurrent construction, and inbound recovery for reduction. One `getSignerAdmission` case judges the same stored block at two peers of a join-then-leave channel whose final points sit on either side of the exit. Two more judge a never-member signature on the block at a peer's final point, with hop ends whose upper inbound hash names a run the chain never held, and count the chain log queries: a miss remembered on one fork is scanned again on another fork and again on the first fork after that, and of 257 misses on one fork the oldest is scanned again while the second oldest is not. Skipped declarations
record inputs unavailable through the public surface; they are not passing evidence.

The reduced-head case reads reduce data on a spectator that never received the window's reduced head: it returns unavailable, not a throw. Two `dropLeftForkEvidence` cases follow the chain anchor off a fork: a pending auditor that still executes the fork gets the anchor events by direct calls and still finds reduce data for a head it holds only as audit evidence; in a real dispute an honest peer whose reduction is held gets the adoption while still on the fork, keeps its proof evidence, and loses it at the next snapshot adoption after it followed the reduced fork. The snapshot-without-state variant is skipped: only a verified proof hop is stored without its state, and no staging makes such a hop the window's reduced head.

## Tests

- `malformed participant address`: none
- `corrupt signature on a stored block`: none
- `a participant signing every block → their latest block, signature recovers to them`: none
- `a participant who stopped signing → returns their last signed block, not the latest block`: none
- `a participant that never signed this fork → null`: none
- `attacker-supplied unknown forkId walks empty → null, not a throw`: none
- `a fully-signed block → true`: none
- `a block missing a participant's signature → false`: none
- `out-of-range blockHeight from a sync request`: none
- `fully-signed latest block → milestones-only proof, verifyMilestones passes`: none
- `U22 (genesis): latest block missing a signature → one unfinalized genesis-linked milestone, the chain walk accepts it`: REQ-SP-8-9ZCCEJ.T6.P1, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P58
- `unknown fork → buildStateProof throws 'Fork not found', the verification projection → null`: none
- `proof requested below the on-chain anchor (a leave the exits' snapshot covers) → buildStateProof throws, no proof from history below the anchor`: none
- `proof requested below the on-chain anchor (a leave the exits' snapshot covers) → tryBuildStateProof returns undefined, no proof from history below the anchor`: UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P66
- `proof requested below a participant join → tops out at the requested height`: none
- `proof requested at the on-chain anchor height → the anchor block alone, reports that height, verifies`: none
- `proof requested at the exact join-block height, raised threshold completed only above it → tops out at the requested height`: none
- `proofs sampled while 10 blocks are produced → each verifies on-chain at its sampled height`: none
- `empty milestone throws`: none
- `multi-milestone proof → snapshot per milestone tracks its first block; finalized + latest select the LAST`: UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P1
- `no milestone (empty proof) → genesis`: none
- `unfinalized genesis-linked milestone (no provable finality) → stays genesis`: none
- `empty proof → genesis`: none
- `milestone carrier → the latest block's snapshot, not genesis`: none
- `unfinalized genesis-linked milestone → still the latest block's snapshot`: none
- `empty milestone → undefined`: none
- `empty proof → null`: none
- `[a] -> [a,b] -> [c] -> [d] → milestone [1..3] final at block 1, block 0 excluded`: UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P2
- `hostile reducedOutput / dispute commitment`: none
- `getForkDisputes / getForkDisputeConfirmations on a fork with no dispute window → empty, not a throw`: none
- `unrecoverable reduce run → undefined, not a throw`: none
- `recoverable reduce run → the full applied run`: none
- `reduce-to-genesis → getReduceData resolves the genesis snapshot`: none
- `reduced head the node never received → undefined, not a throw`: UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P4
- `reduced head snapshot held without its state → undefined, not a throw (needs a synced proof hop that is the reduced head)`: none
- `a stored block above an exit, every run it needs stored → the leaver is admitted at the peer whose departure hop is not final and view-dependent at the peer past the exit; a never-member key is foreign at both`: REQ-BLOCK-PIPE-11-DCHAJ2.T1.P16
- `a genesis-hop miss remembered on one fork, then a miss of the same hop on another fork → the other fork scans the chain logs for it, and the first fork scans them again`: UNIT-TEST-AGREEMENT-MANAGER-3-ZBC869.P2
- `257 genesis-hop misses on one fork, one more than it remembers → the oldest is forgotten and scanned again, the second oldest is still stripped without a scan`: UNIT-TEST-AGREEMENT-MANAGER-3-ZBC869.P3
- `the chain anchor leaves the fork while the auditor still executes it → the head it kept only as audit evidence stays: its reduce data is found`: REQ-PROOFSTORE-7-B5PW2P.T1.P10, UNIT-TEST-AGREEMENT-MANAGER-7-GJPZDX.P1
- `a dispute moves the chain anchor to the reduced fork while an honest peer's reduction is held → that peer keeps the left fork's proof evidence; once it follows the reduced fork, the next anchor event drops it`: REQ-PROOFSTORE-7-B5PW2P.T1.P11, UNIT-TEST-AGREEMENT-MANAGER-7-GJPZDX.P2
