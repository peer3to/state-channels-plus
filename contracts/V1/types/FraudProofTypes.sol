pragma solidity ^0.8.8;

import "./DataTypes.sol";

contract FraudProofTypes {
    constructor(
        BlockInvalidStateTransitionProof memory a,
        BlockDoubleSignProof memory b,
        InvalidTimestampProof memory c,
        WrongGenesisProof memory d,
        ForgedInboundMessageBlockProof memory e,
        ConflictingHistoriesProof memory f
    ) {}
}
// ========================== Block related fraud proofs ==========================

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
    /// @dev for block one, block zero (no signature)
    SignedBlock previousBlock;
    bytes participantSignatureOnPreviousBlock;
    uint256 previousBlockOnChainTimestamp;
}

/// @dev Block one (`invalidBlock`) does not link to block zero of the fork genesis `genesisSnapshot`.
struct WrongGenesisProof {
    SignedBlock invalidBlock;
    StateSnapshot genesisSnapshot;
}

struct ForgedInboundMessageBlockProof {
    SignedBlock invalidBlock;
    MessageBlock forgedInboundMessageBlock;
}

/// @dev Two linked runs of the same channel and fork whose first blocks have the same height and differ. Whoever
/// supports both runs (authors and confirmation signers of any of their blocks) signed conflicting histories.
struct ConflictingHistoriesProof {
    BlockConfirmation[] historyA;
    BlockConfirmation[] historyB;
}
