import type JoinChannelService from "./JoinChannelService";
import type { JoinCountersignature } from "./JoinChannelService";
import ANetworkRpcMethods from "@/rpc/network/ANetworkRpcMethods";
import type NetworkTransport from "@/transport/NetworkTransport";

export default class JoinChannelRpcMethods extends ANetworkRpcMethods<JoinChannelService> {
    constructor(transport: NetworkTransport, service: JoinChannelService) {
        super(transport, service);
    }

    public async requestJoinSignature(
        encodedSignedJoinChannel: string
    ): Promise<JoinCountersignature> {
        return this.service.signJoinRequest(
            this.senderTransport,
            encodedSignedJoinChannel
        );
    }
}
