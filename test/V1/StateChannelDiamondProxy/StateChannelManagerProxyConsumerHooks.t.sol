pragma solidity ^0.8.8;

import {DiamondHarness} from "../harness/DiamondHarness.sol";
import {CustodyToken, TokenCustodyConsumerFacet} from "../harness/TokenCustodyConsumerFacet.sol";
import {AConsumerFacet} from "../../../contracts/V1/StateChannelDiamondProxy/AConsumerFacet.sol";
import {StateChannelManagerEvents} from "../../../contracts/V1/StateChannelManagerEvents.sol";
import {StateChannelManagerInterface} from "../../../contracts/V1/StateChannelManagerInterface.sol";
import {MathState} from "../../../contracts/V1/examples/MathStateMachine/MathStateMachine.sol";
import {MESSAGE_TYPE_EXIT} from "../../../contracts/V1/types/MessageTypeHashes.sol";
import "../../../contracts/V1/types/DataTypes.sol";
import "../../../contracts/V1/types/ProofTypes.sol";

/// The consumer hooks hold the channel's custody, so the proxy must keep them
/// off its external surface while the manager's own paths still reach them.
/// A token-custody consumer is etched over the deployed one, so every check
/// below is on real token balances.
// test naming: test_<targetFunction>_<property>
contract StateChannelManagerProxyConsumerHooksTest is DiamondHarness {
    StateChannelManagerInterface internal diamond;
    CustodyToken internal token;
    TokenCustodyConsumerFacet internal hooks;

    bytes32 internal constant CHANNEL_ID = keccak256("consumer-hooks");
    uint256 internal constant ALICE_PK = 0xA11CE;
    uint256 internal constant BOB_PK = 0xB0B;
    uint256 internal constant JOINER_PK = 0xCAFE;
    address internal constant OUTSIDER = address(0xBAD);
    uint256 internal constant ALICE_DEPOSIT = 100;
    uint256 internal constant BOB_DEPOSIT = 50;
    uint256 internal constant WALLET = 1_000;
    string internal constant ONLY_SELF = "Only self (facet) can call this (diamond) function";

    function setUp() public {
        diamond = deployDiamond();
        token = new CustodyToken();
        vm.etch(address(consumerFacet), address(new TokenCustodyConsumerFacet(token)).code);
        // the consumer's own functions are reached on the diamond, in its storage and balance
        hooks = TokenCustodyConsumerFacet(address(diamond));

        uint256[] memory pks = new uint256[](3);
        pks[0] = ALICE_PK;
        pks[1] = BOB_PK;
        pks[2] = JOINER_PK;
        for (uint256 i = 0; i < pks.length; i++) {
            token.mint(vm.addr(pks[i]), WALLET);
            // the standing approval an integrator's join flow asks its users for
            vm.prank(vm.addr(pks[i]));
            token.approve(address(diamond), type(uint256).max);
        }

        uint256[] memory amounts = new uint256[](2);
        amounts[0] = ALICE_DEPOSIT;
        amounts[1] = BOB_DEPOSIT;
        diamond.open(_openChannelConfirmation(CHANNEL_ID, _twoPartyPrivateKeys(), amounts, true));
    }

    function test_open_depositHookPullsEveryOpeningDeposit() public view {
        assertEq(token.balanceOf(address(diamond)), ALICE_DEPOSIT + BOB_DEPOSIT, "custody");
        assertEq(token.balanceOf(vm.addr(ALICE_PK)), WALLET - ALICE_DEPOSIT, "alice");
        assertEq(token.balanceOf(vm.addr(BOB_PK)), WALLET - BOB_DEPOSIT, "bob");
    }

    function test_joinChannel_depositHookPullsTheJoinDeposit() public {
        JoinChannel memory join = JoinChannel({
            channelId: CHANNEL_ID,
            participant: vm.addr(JOINER_PK),
            deadlineTimestamp: block.timestamp + 120,
            balance: Balance({amount: 70, data: ""})
        });
        StateSnapshot memory snapshot = diamond.getStateSnapshot(CHANNEL_ID);
        vm.prank(join.participant);
        diamond.joinChannel(
            _joinConfirmation(join, JOINER_PK, _twoPartyPrivateKeys()), keccak256(abi.encode(snapshot)), snapshot.forkId
        );

        assertEq(token.balanceOf(address(diamond)), ALICE_DEPOSIT + BOB_DEPOSIT + 70, "custody");
        assertEq(token.balanceOf(join.participant), WALLET - 70, "joiner");
    }

    function test_updateStateSnapshotSameFork_exitPaysTheExitingParticipant() public {
        address[] memory remaining = new address[](1);
        remaining[0] = vm.addr(BOB_PK);
        uint256[] memory remainingBalances = new uint256[](1);
        remainingBalances[0] = BOB_DEPOSIT;
        Message[] memory exits = new Message[](1);
        exits[0] = _exit(ALICE_PK, ALICE_DEPOSIT);
        _settle(remaining, remainingBalances, exits);

        assertEq(token.balanceOf(vm.addr(ALICE_PK)), WALLET, "alice paid out");
        assertEq(token.balanceOf(address(diamond)), BOB_DEPOSIT, "bob's deposit stays in custody");
        (bool open,) = diamond.isChannelOpen(CHANNEL_ID);
        assertTrue(open, "channel still open");
    }

    function test_updateStateSnapshotSameFork_finalClosePaysEveryParticipant() public {
        Message[] memory exits = new Message[](2);
        exits[0] = _exit(ALICE_PK, ALICE_DEPOSIT);
        exits[1] = _exit(BOB_PK, BOB_DEPOSIT);
        _settle(new address[](0), new uint256[](0), exits);

        assertEq(token.balanceOf(vm.addr(ALICE_PK)), WALLET, "alice paid out");
        assertEq(token.balanceOf(vm.addr(BOB_PK)), WALLET, "bob paid out");
        assertEq(token.balanceOf(address(diamond)), 0, "custody emptied");
        (bool open,) = diamond.isChannelOpen(CHANNEL_ID);
        assertFalse(open, "channel closed");
    }

    // every AConsumerFacet hook, called by an outsider through the proxy
    function test_fallback_outsiderCallToEveryConsumerHookRevertsAndMovesNoFunds() public {
        ExitChannel memory payout =
            ExitChannel({participant: OUTSIDER, balance: Balance({amount: ALICE_DEPOSIT + BOB_DEPOSIT, data: ""})});
        vm.expectRevert(bytes(ONLY_SELF));
        vm.prank(OUTSIDER);
        hooks.withdraw(payout);

        // the joiner's standing approval would let the hook pull without crediting them
        JoinChannel memory pull = JoinChannel({
            channelId: CHANNEL_ID,
            participant: vm.addr(JOINER_PK),
            deadlineTimestamp: block.timestamp + 120,
            balance: Balance({amount: WALLET, data: ""})
        });
        vm.expectRevert(bytes(ONLY_SELF));
        vm.prank(OUTSIDER);
        hooks.deposit(pull);

        vm.expectRevert(bytes(ONLY_SELF));
        vm.prank(OUTSIDER);
        hooks.openChannelGenesis(new JoinChannel[](0), "");

        assertEq(token.balanceOf(vm.addr(JOINER_PK)), WALLET, "joiner wallet");
        _assertCustodyUntouched();
    }

    function test_multicall_withdrawLegFromAnOutsiderRevertsAndMovesNoFunds() public {
        bytes[] memory calls = new bytes[](1);
        calls[0] = _outsiderPayoutCall();

        vm.expectRevert(bytes(ONLY_SELF));
        vm.prank(OUTSIDER);
        diamond.multicall(calls);

        _assertCustodyUntouched();
    }

    function test_multicallBestEffortLast_withdrawLegFromAnOutsiderFailsAndMovesNoFunds() public {
        bytes[] memory calls = new bytes[](1);
        calls[0] = _outsiderPayoutCall();

        // the best-effort leg swallows its revert, so the refusal must still have stopped the payout
        vm.expectEmit(address(diamond));
        emit StateChannelManagerEvents.MulticallLastCallFailed(abi.encodeWithSignature("Error(string)", ONLY_SELF));
        vm.prank(OUTSIDER);
        diamond.multicallBestEffortLast(calls);

        _assertCustodyUntouched();
    }

    // the manager calling itself is the one caller the fallback lets reach a hook
    function test_fallback_selfCallReachesTheWithdrawHook() public {
        ExitChannel memory payout =
            ExitChannel({participant: vm.addr(ALICE_PK), balance: Balance({amount: ALICE_DEPOSIT, data: ""})});
        vm.prank(OUTSIDER);
        assertTrue(hooks.withdrawThroughSelf(payout), "self-called hook result");

        assertEq(token.balanceOf(vm.addr(ALICE_PK)), WALLET, "paid through the self-call");
        assertEq(token.balanceOf(address(diamond)), BOB_DEPOSIT, "custody");
    }

    function test_fallback_consumerDefinedSelectorStillRoutesToTheConsumer() public {
        vm.prank(OUTSIDER);
        assertEq(address(hooks.custodyToken()), address(token));
    }

    function _assertCustodyUntouched() internal view {
        assertEq(token.balanceOf(address(diamond)), ALICE_DEPOSIT + BOB_DEPOSIT, "custody");
        assertEq(token.balanceOf(OUTSIDER), 0, "outsider");
    }

    function _outsiderPayoutCall() internal pure returns (bytes memory) {
        return abi.encodeCall(
            AConsumerFacet.withdraw,
            (ExitChannel({participant: OUTSIDER, balance: Balance({amount: ALICE_DEPOSIT + BOB_DEPOSIT, data: ""})}))
        );
    }

    function _exit(uint256 pk, uint256 amount) internal pure returns (Message memory) {
        ExitChannel memory exitChannel =
            ExitChannel({participant: vm.addr(pk), balance: Balance({amount: amount, data: ""})});
        return Message({
            messageType: MESSAGE_TYPE_EXIT,
            participant: exitChannel.participant,
            balance: exitChannel.balance,
            data: abi.encode(exitChannel)
        });
    }

    /// a threshold-signed same-fork successor whose Math state keeps `nextParticipants` with `remainingBalances`
    /// and whose first outbound block carries `exits`; the channel's deposits equal its withdrawals plus that state
    function _settle(address[] memory nextParticipants, uint256[] memory remainingBalances, Message[] memory exits)
        internal
    {
        MessageBlock[] memory outbound = new MessageBlock[](1);
        outbound[0].blockHeight = 1;
        outbound[0].messages = exits;
        MathState memory nextState;
        nextState.participants = nextParticipants;
        nextState.balances = remainingBalances;
        uint256 withdrawn;
        for (uint256 i = 0; i < remainingBalances.length; i++) {
            nextState.number += remainingBalances[i];
        }
        for (uint256 i = 0; i < exits.length; i++) {
            withdrawn += exits[i].balance.amount;
        }
        assertEq(ALICE_DEPOSIT + BOB_DEPOSIT, withdrawn + nextState.number, "balance invariant premise");
        (MilestoneProof[] memory proofs, StateSnapshot[] memory snapshots) = _makeSameForkSnapshot(
            CHANNEL_ID, nextParticipants, _twoPartyPrivateKeys(), outbound, keccak256(abi.encode(nextState))
        );
        diamond.updateStateSnapshotSameFork(CHANNEL_ID, proofs, snapshots, outbound);
    }
}
