// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import type {
    ContractAddress,
    LightClientSubscriptionListener,
    SubscriptionKey
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions";

/**
 * Takes every push the subscriptions hand on and records which contract's
 * subscription it was delivered to. It serves no watch.
 */
export class DeliveredPushes implements LightClientSubscriptionListener {
    private readonly contracts = new Map<SubscriptionKey, ContractAddress>();
    private readonly delivered: {
        contract: ContractAddress;
        message: unknown;
    }[] = [];

    subscribed(key: SubscriptionKey, contract: ContractAddress): void {
        this.contracts.set(key, contract);
    }

    unsubscribed(): void {}

    async pushed(key: SubscriptionKey, message: unknown): Promise<boolean> {
        this.delivered.push({
            contract: this.contracts.get(key)!,
            message
        });
        return true;
    }

    resubscribed(): void {}

    async servesWatch(): Promise<boolean> {
        return false;
    }

    /** What the subscription of `contract` was handed, in order. */
    messagesOf(contract: ContractAddress): unknown[] {
        return this.delivered
            .filter((push) => push.contract === contract)
            .map(({ message }) => message);
    }
}
