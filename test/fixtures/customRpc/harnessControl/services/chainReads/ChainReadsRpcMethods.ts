// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import type {
    ChainReadsEvent,
    ObservableRead,
    ChainReadFault,
    ChainReadObservation,
    ChainReadsService,
    MembershipRead
} from "./ChainReadsService";
import ANetworkRpcMethods from "@/rpc/network/ANetworkRpcMethods";
import type NetworkTransport from "@/transport/NetworkTransport";

/**
 * Chain read observation and fault controls. Only public endpoints live here; the
 * patches and their state are on {@link ChainReadsService}.
 */
export class ChainReadsRpcMethods extends ANetworkRpcMethods<ChainReadsService> {
    constructor(transport: NetworkTransport, service: ChainReadsService) {
        super(transport, service);
    }

    public observeRead(read: ObservableRead): boolean {
        this.service.observe(read);
        return true;
    }

    public getReadObservation(read: ObservableRead): ChainReadObservation {
        return this.service.observation(read);
    }

    public restoreRead(read: ObservableRead): boolean {
        this.service.restore(read);
        return true;
    }

    public failNextChainRead(
        read: ObservableRead,
        fault: ChainReadFault,
        skipReads: number
    ): boolean {
        this.service.failNextChainRead(read, fault, skipReads);
        return true;
    }

    public failNextHeadRead(): boolean {
        this.service.failNextHeadRead();
        return true;
    }

    public failMembershipReads(read: MembershipRead, times: number): boolean {
        this.service.failMembershipReads(read, times);
        return true;
    }

    public restoreMembershipReads(): boolean {
        this.service.restoreMembershipReads();
        return true;
    }

    public countBlockNumberRequests(): boolean {
        this.service.countBlockNumberRequests();
        return true;
    }

    public getBlockNumberRequestCount(): number {
        return this.service.getBlockNumberRequestCount();
    }

    public restoreBlockNumberCount(): boolean {
        this.service.restoreBlockNumberCount();
        return true;
    }

    public servingNodeHead(): number | null {
        return this.service.servingNodeHead();
    }

    public pushedServingNodeHead(): number | null {
        return this.service.pushedServingNodeHead();
    }

    public askNodeHead(): Promise<number> {
        return this.service.askNodeHead();
    }

    public readAtHead(atLeast?: number): Promise<number> {
        return this.service.readAtHead(atLeast);
    }

    public readAtHeadReaching(target: number): Promise<number> {
        return this.service.readAtHeadReaching(target);
    }

    public endServingSocket(): boolean {
        this.service.endServingSocket();
        return true;
    }

    public serveChainReadsBefore(
        read: ObservableRead,
        event: ChainReadsEvent
    ): Promise<number> {
        return this.service.serveChainReadsBefore(read, event);
    }
}

export default ChainReadsRpcMethods;
