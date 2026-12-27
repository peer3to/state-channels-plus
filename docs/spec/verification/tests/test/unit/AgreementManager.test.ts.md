# AgreementManager.test.ts

Test file: [test/unit/AgreementManager.test.ts](../../../../../../test/unit/AgreementManager.test.ts)

## Overview

The suite drives AgreementManager through harness queries and its public methods on live channels. It checks latest signer evidence, everyone-signed predicates, the maintained state proof, final and latest snapshot selection, and reduction inputs. The chain verifier checks the maintained proofs, also while blocks are produced. The genesis cases check that the genesis proof is block zero alone, and that an unfinalized run stays in one genesis-linked milestone. Other cases cover membership changes, missing signatures, unknown forks, an anchor above older history, and inbound recovery for a reduction.

Reduce data that the node cannot supply (a reduced head it never received, an unrecoverable inbound run) is returned as `undefined`, not thrown. Skipped declarations record inputs that the public surface cannot supply; they are not passing evidence.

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
- `fully-signed latest block → milestones-only proof, verifyMilestones passes`: UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P5
- `U22 (genesis): latest block missing a signature → one unfinalized genesis-linked milestone, the chain walk accepts it`: UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P58
- `unknown fork → the state-proof module holds no proof, the verification projection → null`: none
- `a leave the exits' snapshot covers below the on-chain anchor → the maintained proof starts at that anchor, no proof from history below it`: none
- `proofs sampled while 10 blocks are produced → each verifies on-chain at its sampled height`: none
- `empty milestone throws`: none
- `multi-milestone proof → snapshot per milestone tracks its first block; finalized + latest select the LAST`: none
- `Unit: AgreementManager > buildStateProof final point > block zero alone (the genesis proof) → genesis`: none
- `unfinalized genesis-linked milestone (no provable finality) → stays genesis`: none
- `Unit: AgreementManager > getLatestSnapshotFromStateProof > block zero alone (the genesis proof) → genesis`: none
- `milestone carrier → the latest block's snapshot, not genesis`: none
- `unfinalized genesis-linked milestone → still the latest block's snapshot`: none
- `empty milestone → undefined`: none
- `block zero alone (the genesis proof) → height 0`: none
- `[a] -> [a,b] -> [c] -> [d] → milestone [2..4] final at block 2, block 1 excluded`: UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P2
- `hostile reducedOutput / dispute commitment`: none
- `getForkDisputes / getForkDisputeConfirmations on a fork with no dispute window → empty, not a throw`: none
- `reduced head the node never received → undefined, not a throw`: UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P4
- `reduced head snapshot held without its state → undefined, not a throw (needs a synced proof hop that is the reduced head)`: none
- `unrecoverable reduce run → undefined, not a throw`: UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P3
- `recoverable reduce run → the full applied run`: UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P2
- `reduce to block zero → getReduceData resolves the genesis snapshot`: none
