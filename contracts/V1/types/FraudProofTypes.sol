pragma solidity ^0.8.8;

import "./DataTypes.sol";

contract FraudProofTypes {
    constructor(
        BlockEmptyProof memory a,
        BlockInvalidStateTransitionProof memory b,
        BlockDoubleSignProof memory c,
        InvalidTimestampProof memory d,
        WrongGenesisProof memory e,
        ForgedInboundMessageBlockProof memory f,
        ConflictingFinalHistoriesProof memory g
    ) {}
}
// ========================== Block related fraud proofs ==========================

struct BlockEmptyProof {
    // TODO - remove this and make sure that a valid stateTranistion actually tansitions the state
    SignedBlock emptyBlock;
    SignedBlock previousBlock;
}

struct BlockInvalidStateTransitionProof {
    SignedBlock invalidBlock;
    SignedBlock previousBlock;
    StateSnapshot previousBlockStateSnapshot;
    bytes previousStateStateMachineState;
}

struct BlockDoubleSignProof {
    SignedBlock block1;
    SignedBlock block2;
}

struct InvalidTimestampProof {
    SignedBlock invalidBlock;
    SignedBlock previousBlock;
    StateSnapshot previousStateSnapshot;
    bytes participantSignatureOnPreviousBlock;
    uint256 previousBlockOnChainTimestamp;
}

struct WrongGenesisProof {
    SignedBlock invalidBlock;
    StateSnapshot genesisSnapshot;
}

struct ForgedInboundMessageBlockProof {
    SignedBlock invalidBlock;
    MessageBlock forgedInboundMessageBlock;
}

/// Two threshold-final histories of one fork conflict, with no dispute on chain. `history` is judged as the state proof
/// of a dispute of its channel and fork: it must walk from the chain's start to a final point above the fork genesis,
/// and the final-history kill `encodedKill` of type `killType` (`DisputeConflictsWithFinalState` or
/// `DisputeFinalPointRegression`, holding the other history's final proof F) must hold against it. The kill's slash
/// set is slashed.
struct ConflictingFinalHistoriesProof {
    ProofWalkInput history;
    DisputeFraudProofType killType;
    bytes encodedKill;
    /// the hash of the chain's snapshot both histories were walked from; another snapshot is a race, not fraud
    bytes32 anchorSnapshotHash;
    /// the addresses the proof slashes: a proof whose addresses are all slashed on chain is a repeat and is skipped
    address[] slashes;
}
