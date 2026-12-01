import { getJoiners } from "@/stateProof/hopSigners";
import type { Address } from "@/types/types";
import { Codec, Type } from "@/utils";
import * as factory from "@test/factory";
import type { MessageStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import { expect } from "chai";
import { ethers } from "ethers";

function joinMessage(participant: Address): MessageStruct {
    const join = factory.joinChannel({ participant });
    return {
        messageType: ethers.id("JOIN_CHANNEL_MESSAGE"),
        participant,
        balance: join.balance,
        data: Codec.encode(join, Type.JoinChannel)
    };
}

describe("getJoiners", function () {
    it("JOIN messages over several blocks → each joiner in order", function () {
        const [first, second, third] = [
            factory.randomAddress(),
            factory.randomAddress(),
            factory.randomAddress()
        ];

        const joiners = getJoiners([
            factory.messageBlock({
                messages: [joinMessage(first), joinMessage(second)]
            }),
            factory.messageBlock({ messages: [joinMessage(third)] })
        ]);

        expect(joiners).to.deep.equal([first, second, third]);
    });

    it("a message of another type with the same payload → not a joiner", function () {
        const joiner = factory.randomAddress();

        const joiners = getJoiners([
            factory.messageBlock({
                messages: [
                    {
                        ...joinMessage(factory.randomAddress()),
                        messageType: ethers.id("EXIT_CHANNEL_MESSAGE")
                    },
                    joinMessage(joiner)
                ]
            })
        ]);

        expect(joiners).to.deep.equal([joiner]);
    });
});
