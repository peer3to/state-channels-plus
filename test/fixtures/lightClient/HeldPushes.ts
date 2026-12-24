// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import type {
    ContractAddress,
    LightClientSubscriptionListener,
    SubscriptionKey
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions";

/**
 * Takes every push the subscriptions hand on and holds its answer until the
 * test gives it, so that a test decides when and how each push is answered.
 * It serves no watch unless {@link isWatchServed} is set.
 */
export class HeldPushes implements LightClientSubscriptionListener {
    /** The messages handed over, in order. */
    readonly handed: unknown[] = [];
    /** How many subscriptions were opened again. */
    resubscriptions = 0;
    isWatchServed = false;
    private readonly answers: {
        resolve: (accepted: boolean) => void;
        reject: (error: Error) => void;
    }[] = [];

    subscribed(_key: SubscriptionKey, _contract: ContractAddress): void {}

    unsubscribed(): void {}

    pushed(_key: SubscriptionKey, message: unknown): Promise<boolean> {
        this.handed.push(message);
        return new Promise((resolve, reject) =>
            this.answers.push({ resolve, reject })
        );
    }

    resubscribed(): void {
        this.resubscriptions++;
    }

    async servesWatch(): Promise<boolean> {
        return this.isWatchServed;
    }

    /** Answers the handed message number `index`. */
    answer(index: number, accepted: boolean): void {
        this.answers[index].resolve(accepted);
    }

    /** Fails the handed message number `index`, as a listener that throws. */
    fail(index: number, error: Error): void {
        this.answers[index].reject(error);
    }
}
