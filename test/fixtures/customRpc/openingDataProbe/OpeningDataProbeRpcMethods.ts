// @spec-test-coverage-ignore: loopback endpoints for mapped opening-data component cases
import type {
    CountersignFailureProbe,
    DerivationFailureProbe,
    ForeignMatchOpenProbe,
    ForeignOpenProbe,
    NegotiationRole,
    OpeningDataProbe,
    OpeningDataProbeService,
    OpeningDataSource,
    ProposalAlteration,
    ProposalAlterationProbe,
    StaleDerivationProbe,
    StalePoint,
    StaleSettlement
} from "./OpeningDataProbeService";
import ANetworkRpcMethods from "@/rpc/network/ANetworkRpcMethods";
import type { NegotiationMode } from "@/rpc/network/services/openChannelNegotiation/OpenChannelNegotiationService";
import type NetworkTransport from "@/transport/NetworkTransport";

export class OpeningDataProbeRpcMethods extends ANetworkRpcMethods<OpeningDataProbeService> {
    constructor(transport: NetworkTransport, service: OpeningDataProbeService) {
        super(transport, service);
    }

    public probeOpeningData(
        role: NegotiationRole,
        source: OpeningDataSource
    ): Promise<OpeningDataProbe> {
        return this.service.probeOpeningData(role, source);
    }

    public probeDerivationFailure(
        role: NegotiationRole
    ): Promise<DerivationFailureProbe> {
        return this.service.probeDerivationFailure(role);
    }

    public probeGenesisFailure(
        role: NegotiationRole,
        mode: NegotiationMode = "ordinary"
    ): Promise<DerivationFailureProbe> {
        return this.service.probeGenesisFailure(role, mode);
    }

    public probeGenesisExecutorFailure(
        role: NegotiationRole,
        message: string
    ): Promise<DerivationFailureProbe> {
        return this.service.probeGenesisExecutorFailure(role, message);
    }

    public probeCountersignFailure(): Promise<CountersignFailureProbe> {
        return this.service.probeCountersignFailure();
    }

    public probeAlteredProposal(
        alteration: ProposalAlteration
    ): Promise<ProposalAlterationProbe> {
        return this.service.probeAlteredProposal(alteration);
    }

    public probeForeignTargetOpen(): Promise<ForeignOpenProbe> {
        return this.service.probeForeignTargetOpen();
    }

    public probeForeignMatchOpen(): Promise<ForeignMatchOpenProbe> {
        return this.service.probeForeignMatchOpen();
    }

    public probeStaleDerivation(
        role: NegotiationRole,
        settlement: StaleSettlement,
        point?: StalePoint
    ): Promise<StaleDerivationProbe> {
        return this.service.probeStaleDerivation(role, settlement, point);
    }
}
