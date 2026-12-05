# SyncedProofConflictStrategy.test.ts

Test file: [test/unit/SyncedProofConflictStrategy.test.ts](../../../../../../test/unit/SyncedProofConflictStrategy.test.ts)
Exercises: [BlockValidationStrategy.ts](../../../../implementation/source/src/stateManager/validationStrategy/BlockValidationStrategy.ts.md), [SpectatingValidationStrategy.ts](../../../../implementation/source/src/stateManager/validationStrategy/SpectatingValidationStrategy.ts.md), [DisputeValidationStrategy.ts](../../../../implementation/source/src/stateManager/validationStrategy/DisputeValidationStrategy.ts.md), [CalldataCommittedStrategy.ts](../../../../implementation/source/src/stateManager/validationStrategy/CalldataCommittedStrategy.ts.md)

## Overview

Drives the `syncedProofConflictDetected` hook of each validation pipeline through the validation
probe, with real signed blocks: a block the peer holds and a conflicting one that other signers of it
signed again (`test/fixtures/DoubleSignStaging.ts`). The live cases read the hook result, the stored
`BlockDoubleSign` proofs and the recorded dispute requests: a pair with other common signers gives one
proof per such signer and a dispute; no pair, or a pair whose only common signer is this peer, gives
SUCCESS with no proof and no dispute while the own history stands and no proof of conflicting final
histories is passed; a killed own history gives a dispute with no proof. The spectating cases check that a committed participant gets the live
handling and stays in the channel, and that a spectator aborts with no dispute and leaves. The
dispute replay and chain-committed pipelines throw.

## Tests

- `a pair whose two other signers signed both blocks → one BlockDoubleSign proof per signer over the held and the received block, the fork is disputed`: REQ-SYNC-5-M7W6JX.T3.P1, UNIT-TEST-BLOCKVALIDATION-STRATEGY-1-TXXZHH.P29
- `no pair, no proof of conflicting final histories and the own history stands → SUCCESS: no proof, no dispute`: REQ-SYNC-5-M7W6JX.T3.P2, UNIT-TEST-BLOCKVALIDATION-STRATEGY-1-TXXZHH.P30
- `a pair whose only common signer is this peer and the own history stands → SUCCESS: nobody to prove against, no dispute`: REQ-SYNC-5-M7W6JX.T3.P3, UNIT-TEST-BLOCKVALIDATION-STRATEGY-1-TXXZHH.P31
- `no pair and the own history killed → the fork is disputed without a double-sign proof`: REQ-SYNC-5-M7W6JX.T3.P4, UNIT-TEST-BLOCKVALIDATION-STRATEGY-1-TXXZHH.P32
- `a committed participant → the live handling: double-sign proofs, the fork is disputed, and it stays in the channel`: REQ-SYNC-5-M7W6JX.T3.P5, UNIT-TEST-SPECTATINGVALIDATION-STRATEGY-1-CTD8AH.P37
- `a spectator, even with no pair and its own history standing → it aborts: no dispute, it leaves the channel`: REQ-SYNC-5-M7W6JX.T3.P6, UNIT-TEST-SPECTATINGVALIDATION-STRATEGY-1-CTD8AH.P38
- `dispute replay → throws: it judges a posted proof, never a synced one`: REQ-SYNC-5-M7W6JX.T3.P7, UNIT-TEST-DISPUTEVALIDATION-STRATEGY-1-4TZTJ6.P36
- `a chain-committed block → throws: it is judged alone, never through a synced proof`: REQ-SYNC-5-M7W6JX.T3.P8, UNIT-TEST-CALLDATACOMMITTED-STRATEGY-1-24K7DZ.P24
