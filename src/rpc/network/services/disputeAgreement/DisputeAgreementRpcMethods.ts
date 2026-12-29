import DisputeAgreementService from "./DisputeAgreementService";
import ANetworkRpcMethods from "@/rpc/network/ANetworkRpcMethods";
import { NetworkTransport } from "@/transport";
import { Bytes, ForkId, Hash, Signature } from "@/types/types";

/** The two messages of a dispute round. Only required members are heard; no bad message is punished. */
class DisputeAgreementRpcMethods extends ANetworkRpcMethods<DisputeAgreementService> {
    constructor(transport: NetworkTransport, service: DisputeAgreementService) {
        super(transport, service);
    }

    /** The sender's view of `forkId` with its full auditing data. */
    public async shareView(forkId: ForkId, encodedView: Bytes): Promise<void> {
        const sender = this.senderTransport.peerAddress;
        if (sender) await this.service.takeView(sender, forkId, encodedView);
    }

    /** The sender's signature on the merged dispute it built. */
    public async shareSignature(
        forkId: ForkId,
        disputeHash: Hash,
        signature: Signature
    ): Promise<void> {
        const sender = this.senderTransport.peerAddress;
        if (sender)
            await this.service.takeSignature(sender, forkId, {
                disputeHash,
                signature
            });
    }
}

export default DisputeAgreementRpcMethods;
