import { Address, Bytes, ForkId } from "./types/types";

import type { LocalDisputeExecutor, UtilityFacet } from "@typechain-types";
import {
    BalanceStruct,
    MessageStruct,
    StateSnapshotStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
type TransitionResponse = {
    success: boolean;
    outboundMessages: MessageStruct[];
    successCallback: () => void;
};

abstract class ADiamondStateMachine {
    localDisputeExecutor: LocalDisputeExecutor;
    localUtilityFacet: UtilityFacet;

    constructor(
        localDisputeExecutor: LocalDisputeExecutor,
        localUtilityFacet: UtilityFacet
    ) {
        this.localDisputeExecutor = localDisputeExecutor;
        this.localUtilityFacet = localUtilityFacet;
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
    ): Promise<boolean>;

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
     * predicate: the chain no longer judges that fork's block 0.
     */
    public async isForkPastGenesis(
        chainSnapshot: StateSnapshotStruct,
        forkId: ForkId
    ): Promise<boolean> {
        return (
            String(chainSnapshot.forkId) === forkId &&
            !(await this.localUtilityFacet.isGenesisSnapshotWithoutTimeCheck(
                chainSnapshot
            ))
        );
    }

    /** The state machine's address in its executing EVM. */
    public abstract getStateMachineAddress(): Address;
}

export default ADiamondStateMachine;
