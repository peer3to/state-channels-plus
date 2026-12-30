import { LightClientSubscriptions } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions";
import {
    LIGHT_CLIENT_METHODS,
    MAX_WATCHED_KEYS_PER_CALL
} from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import RpcNodeProvider from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import { HeldPushes } from "@test/fixtures/lightClient/HeldPushes";
import { ScriptedLightClientNode } from "@test/fixtures/lightClient/node/ScriptedLightClientNode";
import { peer3CallProof } from "@test/fixtures/lightClient/peer3CallProof";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { toBeHex } from "ethers";

const CONTRACT = "0x5fbdb2315678afecb367f032d93f642f64180aa3";

describe("LightClientSubscriptions watch", function () {
    it("asks for a watch of as many keys as one call takes, and for none of one key more or before the subscription's first message", async function () {
        const node = await ScriptedLightClientNode.start();
        const { logger } = recordingLogger("error");
        const provider = new RpcNodeProvider(node.url, logger);
        const listener = new HeldPushes();
        listener.isWatchServed = true;
        const subscriptions = new LightClientSubscriptions(
            [provider],
            logger,
            listener
        );
        try {
            await provider.firstAttempt;
            subscriptions.followContract(CONTRACT, [], []);
            subscriptions.serve(provider);
            await waitFor(() => node.subscribes.length === 1);
            const { number, hash, header } = peer3CallProof;
            const block = {
                number,
                hash,
                ethereumBlockHash: hash,
                stateRoot: header.stateRoot
            };
            const keys = Array.from(
                { length: MAX_WATCHED_KEYS_PER_CALL + 1 },
                (_, key) => toBeHex(key, 32)
            );
            node.answerRequests(LIGHT_CLIENT_METHODS.watch, {
                result: { at: hash, watched: [], proof: ["0x01"] }
            });
            node.subscribes[0].reply("held");
            node.notify("held", "first");
            await waitFor(() => listener.handed.length === 1);

            expect(
                await subscriptions.watchKeys(provider, keys.slice(1), block)
            ).to.equal(undefined);
            listener.answer(0, true);
            // asked once the listener's answer reached the subscriptions
            let watched: { proof: unknown } | undefined;
            await waitFor(async () => {
                watched = await subscriptions.watchKeys(
                    provider,
                    keys.slice(1),
                    block
                );
                return watched !== undefined;
            });
            expect(watched).to.deep.equal({ proof: ["0x01"] });
            expect(node.requestCount(LIGHT_CLIENT_METHODS.watch)).to.equal(1);

            expect(
                await subscriptions.watchKeys(provider, keys, block)
            ).to.equal(undefined);
            expect(node.requestCount(LIGHT_CLIENT_METHODS.watch)).to.equal(1);
        } finally {
            subscriptions.close();
            provider.destroy();
            await node.close();
        }
    });
});
