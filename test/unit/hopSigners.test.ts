import { getJoiners } from "@/stateProof/hopSigners";
import * as factory from "@test/factory";
import { expect } from "chai";
import { ethers } from "ethers";

describe("getJoiners", function () {
    it("JOIN messages over several blocks → each joiner in order", function () {
        const [first, second, third] = [
            factory.randomAddress(),
            factory.randomAddress(),
            factory.randomAddress()
        ];

        const joiners = getJoiners([
            factory.messageBlock({
                messages: [
                    factory.joinMessage(first),
                    factory.joinMessage(second)
                ]
            }),
            factory.messageBlock({ messages: [factory.joinMessage(third)] })
        ]);

        expect(joiners).to.deep.equal([first, second, third]);
    });

    it("a message of another type with the same payload → not a joiner", function () {
        const joiner = factory.randomAddress();

        const joiners = getJoiners([
            factory.messageBlock({
                messages: [
                    {
                        ...factory.joinMessage(factory.randomAddress()),
                        messageType: ethers.id("EXIT_CHANNEL_MESSAGE")
                    },
                    factory.joinMessage(joiner)
                ]
            })
        ]);

        expect(joiners).to.deep.equal([joiner]);
    });
});
