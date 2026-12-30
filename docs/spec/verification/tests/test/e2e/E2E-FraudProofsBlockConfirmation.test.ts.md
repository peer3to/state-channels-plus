# E2E-FraudProofsBlockConfirmation.test.ts

Test file: [test/e2e/E2E-FraudProofsBlockConfirmation.test.ts](../../../../../../test/e2e/E2E-FraudProofsBlockConfirmation.test.ts)

## Overview

The suite drives `onBlockConfirmation` under the live `BlockValidationStrategy` on real
multi-peer sessions, feeding blocks through the harness ingest RPC
(`ingestBlockConfirmationWait`) or through byzantine helpers that craft and gossip invalid blocks
from a real peer. One arm covers non-fault flows: a queued future block that is recovered through
the on-chain calldata path and executes only after its predecessor, queued and stored duplicates
(no double sign, trusted-timestamp merge without replaying the transition), and stray
non-participant signatures that are stripped with the supplying peer blacklisted while the block
itself survives. The other arm drives each objective fault class — double sign, wrong genesis,
unexpected next leader, invalid timestamp, broken inbound message chain, forged inbound message,
`applyTransaction` failure, a block that calls a view and commits the snapshot of its unchanged state,
and stateSnapshotHash mismatch — and asserts the dispute is initiated
and committed, every honest peer stored a fraud proof of the exact `FraudProofType` against the
malicious peer, and after on-chain dispute resolution only the honest peers remain in sync; the
snapshot-hash case additionally proves the honest VMs roll back the aborted transition. A final
declaration proves one adversarial encoding shape end to end: the real next block with a trailing
zero word appended is author-signed over the raw bytes, relayed as a confirmation through the real
state-transition RPC to an isolated observer, then posted on-chain. The relay is rejected at the
intake boundary (no history entry under either hash, head and app state unchanged) and the post
reverts on canonicality with no commitment stored. The title names the boundary generally but the
scenario proves this trailing-word shape specifically, not every Byzantine relay class. Oracles
are query-RPC reads of storage/queue/blacklist state, contract-instance state sums, event spies,
and the shared dispute/storage assertion helpers. Contract-side proof adjudication internals and
the validation predicate chain (unit `ValidationService` suite) are out of scope. Fault paths with
distinct executable oracles have declaration-sized permutations under
`REQ-BLOCK-PIPE-8-N529VH.T1`. Fault-class tests whose dispute resolution
removes the offender on-chain may also carry valid-application permutations from the
`UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG` proof families (the predicate-only Foundry suite never
applies a proof); the remaining contract-side handler permutations (`REQ-FP-2-CH4DA1.T1`._`,
`REQ-ENFFP-_`) remain with the contract suites.

One wrong-genesis case first posts a snapshot that moves the fork past its genesis. The forger also
signed the stored block one, so its forged block gives a conflicting-histories proof, and the honest
peers resolve without it.

One case attacks an honest author: the attacker signs block one as far ahead as allowed and posts it at
once, more than `p2pTime` before its signed time. The next writer answers with the unmodified SDK, the
other honest peer accepts the answer without a dispute, and the attacker's invalid-timestamp proof
against the answer slashes only the attacker.

## Tests

- `queued future block accepts later calldata event and executes after predecessor`: REQ-BLOCK-PIPE-4-CF52J6.T1.P1, REQ-RPC-4-9VX0B9.T1.P2, REQ-GOSSIP-4-J5Z4DF.T1.P23, REQ-BLOCK-PIPE-1-SS24D1.T1.P6
- `queued duplicate block does not fall through to double sign`: INV-FIN-2-MK27J6.T1.P7
- `stored duplicate merges trusted timestamp without replaying transition`: REQ-BLOCK-PIPE-1-SS24D1.T1.P2, REQ-RPC-4-9VX0B9.T1.P1, REQ-RPC-4-9VX0B9.T1.P5
- `stored duplicate drops a new signature from a non-participant without dropping or replaying the block`: REQ-BLOCK-PIPE-1-SS24D1.T1.P5, INTEGRATION-TEST-RPC-6-009EGG.P6, INTEGRATION-TEST-RPC-6-009EGG.P8
- `fresh block with a non-participant signature applies after dropping it`: REQ-BLOCK-PIPE-11-DCHAJ2.T1.P2, REQ-BLOCK-PIPE-11-DCHAJ2.T1.P3
- `canonical block encoding rejects Byzantine relay and calldata posting`: REQ-BLOCK-PIPE-2-PCXNT6.T1.P11
- `double sign → BlockDoubleSign`: REQ-BLOCK-PIPE-8-N529VH.T1.P1, INV-FIN-2-MK27J6.T1.P4, UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P1
- `wrong genesis → WrongGenesis`: REQ-BLOCK-PIPE-8-N529VH.T1.P5, UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P7
- `wrong genesis after a snapshot moved the fork past genesis → ConflictingHistories: the forger, a signer of the stored block one, is slashed`: INV-ENFFP-1-BGVZN4.T1.P22
- `unexpected next leader → BlockInvalidStateTransition`: REQ-FIN-5-DH29VZ.T1.P4
- `invalid timestamp → InvalidTimestamp`: REQ-BLOCK-PIPE-8-N529VH.T1.P6, UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P8
- `an attacker posts a turn signed as far ahead as allowed → an honest peer accepts the honest answer, and the attacker's invalid-timestamp proof against it slashes only the attacker`: REQ-TIME-4-83V27Z.T1.P18, UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P12
- `broken inbound chain → BlockInvalidStateTransition`: REQ-BLOCK-PIPE-8-N529VH.T1.P8
- `forged inbound message → ForgedInboundMessageBlock`: REQ-BLOCK-PIPE-8-N529VH.T1.P7, UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P9
- `applyTransaction failure → BlockInvalidStateTransition`: REQ-BLOCK-PIPE-8-N529VH.T1.P9
- `a block that leaves the state unchanged → BlockInvalidStateTransition`: REQ-SM-13-GMM7D1.T1.P1
- `stateSnapshotHash mismatch → BlockInvalidStateTransition`: REQ-BLOCK-PIPE-8-N529VH.T1.P4, INV-BLOCK-PIPE-1-1AB2ME.T1.P12
