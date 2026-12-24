import { Address, Bytes, ForkId } from "./types/types";

import type { LocalDisputeExecutor, UtilityFacet } from "@typechain-types";
import {
    BalanceStruct,
    MessageStruct,
    StateSnapshotStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
/**
 * The pure checks the runtime calls on its local UtilityFacet. The binding
 * offers only these: every other UtilityFacet function reads storage that the
 * local copy does not hold.
 */
export const LOCAL_UTILITY_CHECKS = [
    "hasDisputeReason",
    "isDisputeInboundAnchorBehindLatestState",
    "isBlockAuthorParticipant",
    "isGenesisSnapshotWithoutTimeCheck",
    "pruneOutboundMessageBlocks"
] as const satisfies readonly (keyof UtilityFacet)[];
export type LocalUtilityChecks = Pick<
    UtilityFacet,
    (typeof LOCAL_UTILITY_CHECKS)[number]
>;

/** `successCallback` publishes the call's contract events */
export type InboundResponse = {
    success: boolean;
    successCallback: () => void;
};

type TransitionResponse = InboundResponse & {
    outboundMessages: MessageStruct[];
};

abstract class ADiamondStateMachine {
    localDisputeExecutor: LocalDisputeExecutor;
    localUtilityChecks: LocalUtilityChecks;

    constructor(
        localDisputeExecutor: LocalDisputeExecutor,
        localUtilityChecks: LocalUtilityChecks
    ) {
        this.localDisputeExecutor = localDisputeExecutor;
        this.localUtilityChecks = localUtilityChecks;
    }

    public abstract stateTransition(tx: any): Promise<TransitionResponse>;
    public abstract runView(tx: any): Promise<any>;
    public abstract getParticipants(): Promise<Address[]>;
    public abstract getNextToWrite(): Promise<Address>;
    public abstract peekNextToWrite(serializedState: Bytes): Promise<Address>;
    public abstract setState(serializedState: Bytes): Promise<any>;
    public abstract getState(): Promise<Bytes>;
    public abstract addBalance(
        balance1: BalanceStruct,
        balance2: BalanceStruct
    ): Promise<BalanceStruct>;
    public abstract subtractBalance(
        balance1: BalanceStruct,
        balance2: BalanceStruct
    ): Promise<BalanceStruct>;

    public abstract areBalancesEqual(
        balance1: BalanceStruct,
        balance2: BalanceStruct
    ): Promise<boolean>;

    public abstract isBalanceLesserThan(
        balance1: BalanceStruct,
        balance2: BalanceStruct
    ): Promise<boolean>;

    public abstract processInboundMessage(
        message: MessageStruct
    ): Promise<InboundResponse>;

    public abstract getTotalStateBalance(): Promise<BalanceStruct>;

    public abstract getZeroBalance(): Promise<BalanceStruct>;

    public async requirePositiveBalance(
        balance: BalanceStruct,
        label: string
    ): Promise<void> {
        const zeroBalance = await this.getZeroBalance();
        if (!(await this.isBalanceLesserThan(zeroBalance, balance))) {
            throw new Error(`${label} must be greater than zero`);
        }
    }

    /**
     * `chainSnapshot`, the channel's on-chain snapshot, is on `forkId` past its genesis by the contract's own genesis
     * predicate: the chain no longer judges that fork's block one against its block zero.
     */
    public async isForkPastGenesis(
        chainSnapshot: StateSnapshotStruct,
        forkId: ForkId
    ): Promise<boolean> {
        return (
            String(chainSnapshot.forkId) === forkId &&
            !(await this.localUtilityChecks.isGenesisSnapshotWithoutTimeCheck(
                chainSnapshot
            ))
        );
    }

    /** The state machine's address in its executing EVM. */
    public abstract getStateMachineAddress(): Address;
}

export default ADiamondStateMachine;
