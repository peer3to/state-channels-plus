pragma solidity ^0.8.8;

import "../../types/DisputeTypes.sol";
import "../Errors.sol";

// The reason `_delegatecall` reverts with when the target failed without return data, as it does out of gas.
string constant DELEGATECALL_FAILED = "StateChannelManagerProxy - Delegatecall failed";

function _delegatecall(address target, bytes memory data) returns (bytes memory) {
    (bool success, bytes memory result) = target.delegatecall(data);
    if (!success) {
        if (result.length == 0) {
            revert(DELEGATECALL_FAILED);
        }
        assembly ("memory-safe") {
            let returndata_size := mload(result)
            revert(add(32, result), returndata_size)
        }
    }
    return result;
}

function _isAddressInArray(address[] memory array, address adr) pure returns (bool) {
    for (uint256 i = 0; i < array.length; i++) {
        if (array[i] == adr) return true;
    }
    return false;
}

/// Whether `a` and `b` hold the same addresses; both must be free of duplicates.
function _isSameAddressSet(address[] memory a, address[] memory b) pure returns (bool) {
    if (a.length != b.length) return false;
    for (uint256 i = 0; i < a.length; i++) {
        if (!_isAddressInArray(b, a[i])) return false;
    }
    return true;
}

/// @dev In-place length truncation of a memory array is safe when shrinking:
/// the tail elements become unreachable waste; the allocator never reclaims them.
/// Callers must not read the array again through a still-full-length reference.
function _shrinkAddressArray(address[] memory arr, uint256 newLength) pure returns (address[] memory) {
    assembly ("memory-safe") {
        mstore(arr, newLength)
    }
    return arr;
}

function _shrinkExitChannelArray(ExitChannel[] memory arr, uint256 newLength) pure returns (ExitChannel[] memory) {
    assembly ("memory-safe") {
        mstore(arr, newLength)
    }
    return arr;
}

function _shrinkJoinChannelArray(JoinChannel[] memory arr, uint256 newLength) pure returns (JoinChannel[] memory) {
    assembly ("memory-safe") {
        mstore(arr, newLength)
    }
    return arr;
}
