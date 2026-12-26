pragma solidity ^0.8.8;

import "./StateChannelCommon.sol";
import "./DisputeVerificationFacet.sol";
import "./StateProofFacet.sol";
import "./UtilityFacet.sol";
import "../types/DataTypes.sol";
import "../types/DisputeTypes.sol";
import "./utils/GeneralUtils.sol";

/**
 * @title LocalDisputeExecutor
 * @dev Local-only executor of the checks that run the state machine: the canonical local transition, the dispute
 * computations and the outbound and block-structure verifications. It runs the facets' code over supplied data
 * against its own state machine instance (the canonical transition, against the replicated machine it is given);
 * it holds no copy of the chain's channel state and is never deployed on chain.
 * It has no routes, no fallback and no chain getters; the SDK binds it with its own ABI.
 */
contract LocalDisputeExecutor is StateChannelCommon {
    /// Marks where the transition of `replayStateTransition` starts, after its state was set.
    event StateTransitionStarted();

    constructor(
        address _stateMachineImplementation,
        address _disputeVerificationFacet,
        address _stateProofFacet,
        address _utilityFacet,
        uint256 _disputeExecutionGasLimit
    ) {
        stateMachineImplementation = AStateMachine(_stateMachineImplementation);
        disputeVerificationFacetAddress = _disputeVerificationFacet;
        stateProofFacetAddress = _stateProofFacet;
        utilityFacetAddress = _utilityFacet;
        gasLimit = _disputeExecutionGasLimitOrDefault(_disputeExecutionGasLimit);
    }

    /// The local transition of every block, on `stateMachine`'s current state.
    function runStateTransition(AStateMachine stateMachine, Transaction memory _tx)
        external
        returns (bool, Message[] memory)
    {
        return _runStateTransition(stateMachine, _tx);
    }

    /// Double-checks a transition that failed in `runStateTransition`: runs it as the chain's fraud
    /// proof does, after `setState` in the same call. The slots `setState` touches are then cheaper
    /// to access, so a transition close to its gas limit can pass here and on chain, and fail in a
    /// plain run. The logs after `StateTransitionStarted` are the transition's own.
    function replayStateTransition(AStateMachine stateMachine, Transaction memory _tx)
        external
        returns (bool, Message[] memory)
    {
        stateMachine.setState(stateMachine.getState());
        emit StateTransitionStarted();
        return _runStateTransition(stateMachine, _tx);
    }

    function computeDisputeOutputSnapshotData(
        DisputeInput memory disputeInput,
        StateSnapshot memory latestStateSnapshot,
        bytes memory latestStateMachineState,
        MessageBlock[] memory inboundMessageBlocks
    ) public returns (SnapshotData memory outputSnapshotData) {
        // Encode the function selector and arguments
        bytes memory data = abi.encodeCall(
            DisputeVerificationFacet.computeDisputeOutputSnapshotData,
            (disputeInput, latestStateSnapshot, latestStateMachineState, inboundMessageBlocks)
        );

        outputSnapshotData = abi.decode(_delegateDisputeExecution(data), (SnapshotData));
    }

    function computeDisputeOutputState(
        DisputeInput memory disputeInput,
        StateSnapshot memory latestStateSnapshot,
        bytes memory latestStateMachineState,
        MessageBlock[] memory inboundMessageBlocks
    ) public returns (DisputeOutputState memory outputState) {
        bytes memory data = abi.encodeCall(
            DisputeVerificationFacet.computeDisputeOutputState,
            (disputeInput, latestStateSnapshot, latestStateMachineState, inboundMessageBlocks)
        );

        outputState = abi.decode(_delegateDisputeExecution(data), (DisputeOutputState));
    }

    function isDisputeOutputCorrect(
        Dispute memory dispute,
        StateSnapshot memory latestStateSnapshot,
        bytes memory latestFinalizedStateStateMachineState,
        MessageBlock[] memory inboundMessageBlocks
    ) public returns (bool) {
        // Encode the function selector and arguments
        bytes memory data = abi.encodeCall(
            DisputeVerificationFacet.isDisputeOutputCorrect,
            (dispute, latestStateSnapshot, latestFinalizedStateStateMachineState, inboundMessageBlocks)
        );
        return abi.decode(_delegateDisputeExecution(data), (bool));
    }

    /// Plain delegatecall to the facet (no gas budget), as the proxy's fallback does; revert data bubbles unchanged.
    /// Not `view` (a delegatecall cannot be); callers use `staticCall`.
    function reduceOutputToSnapshotData(
        bytes32 forkId,
        ReduceOutput memory reducedOutput,
        StateSnapshot memory latestStateSnapshot,
        bytes memory encodedStateMachineState,
        MessageBlock[] memory inboundMessageBlocks
    ) public returns (SnapshotData memory outputSnapshotData, bytes memory, MessageBlock memory) {
        return abi.decode(
            _delegatecall(
                disputeVerificationFacetAddress,
                abi.encodeCall(
                    DisputeVerificationFacet.reduceOutputToSnapshotData,
                    (forkId, reducedOutput, latestStateSnapshot, encodedStateMachineState, inboundMessageBlocks)
                )
            ),
            (SnapshotData, bytes, MessageBlock)
        );
    }

    /// Plain delegatecall to the facet, like `reduceOutputToSnapshotData`.
    function verifyOutboundMessageBlocks(
        MessageBlock[] memory outboundMessageBlocks,
        SnapshotData memory lowerSnapshot,
        SnapshotData memory upperSnapshot
    ) public returns (bool) {
        return abi.decode(
            _delegatecall(
                utilityFacetAddress,
                abi.encodeCall(
                    UtilityFacet.verifyOutboundMessageBlocks, (outboundMessageBlocks, lowerSnapshot, upperSnapshot)
                )
            ),
            (bool)
        );
    }

    /// Plain delegatecall to the facet, like `reduceOutputToSnapshotData`.
    function verifyOutboundRunAboveAnchor(
        MessageBlock[] memory run,
        SnapshotData memory anchorData,
        SnapshotData memory latestData
    ) public returns (bool isValid, MessageBlock[] memory aboveAnchor) {
        return abi.decode(
            _delegatecall(
                utilityFacetAddress,
                abi.encodeCall(UtilityFacet.verifyOutboundRunAboveAnchor, (run, anchorData, latestData))
            ),
            (bool, MessageBlock[])
        );
    }

    /// Plain delegatecall to the facet, like `reduceOutputToSnapshotData`.
    function isInvalidBlockStructureInStateProof(StateProof memory stateProof, uint256 blockIndex)
        public
        returns (bool)
    {
        return abi.decode(
            _delegatecall(
                stateProofFacetAddress,
                abi.encodeCall(StateProofFacet.isInvalidBlockStructureInStateProof, (stateProof, blockIndex))
            ),
            (bool)
        );
    }

    /**
     * Runs `data` on the dispute verification facet within the dispute
     * execution gas limit and returns its result. A frame that used up the
     * forwarded budget (all but the 1/64 a nested call leaves it) without
     * return data reverts with
     * ErrorDisputeExecutionOutOfGas; any other failure is re-thrown as is.
     */
    function _delegateDisputeExecution(bytes memory data) internal returns (bytes memory returnData) {
        uint256 gasLimit = _getGasLimit();
        address target = disputeVerificationFacetAddress;
        bool success;
        uint256 gasBefore;
        uint256 gasAfter;
        uint256 returnSize;
        assembly ("memory-safe") {
            gasBefore := gas()
            success := delegatecall(gasLimit, target, add(data, 0x20), mload(data), 0, 0)
            gasAfter := gas()
            returnSize := returndatasize()
        }
        returnData = new bytes(returnSize);
        assembly ("memory-safe") {
            returndatacopy(add(returnData, 0x20), 0, returndatasize())
        }
        if (success) return returnData;
        uint256 gasUsed = gasBefore - gasAfter;
        // The frame receives at most all but 1/64 of the remaining gas (EIP-150).
        // An out-of-gas inside a nested call (e.g. a state machine call) leaves
        // the facet the 1/64 it kept; `forwarded / 64` covers it, and 5_000 covers
        // the call's own cost before the frame starts.
        uint256 forwarded = gasLimit < gasBefore - gasBefore / 64 ? gasLimit : gasBefore - gasBefore / 64;
        if (returnData.length == 0 && gasUsed + forwarded / 64 + 5_000 >= forwarded) {
            revert ErrorDisputeExecutionOutOfGas(gasLimit, gasUsed);
        }
        assembly ("memory-safe") {
            revert(add(returnData, 0x20), mload(returnData))
        }
    }
}
