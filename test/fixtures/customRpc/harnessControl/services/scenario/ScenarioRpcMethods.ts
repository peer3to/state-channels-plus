// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import type { ScenarioService } from "./ScenarioService";
import Clock from "@/Clock";
import * as eventBusModule from "@/events/EventBus";
import { Block } from "@/models";
import ANetworkRpcMethods from "@/rpc/network/ANetworkRpcMethods";
import type NetworkTransport from "@/transport/NetworkTransport";
import { Codec } from "@/utils/Codec";
import { tryDecodeCustomError } from "@/utils/evmErrorHandler";
import { ethers } from "ethers";
import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Modules handed to an exec body: `new Function` rebuilds the body without
 * module scope, so imports a test body needs must be injected explicitly.
 */
export type HostExecModules = {
    AsyncLocalStorage: typeof AsyncLocalStorage;
    Block: typeof Block;
    Clock: typeof Clock;
    Codec: typeof Codec;
    ethers: typeof ethers;
    eventBus: typeof eventBusModule;
    tryDecodeCustomError: typeof tryDecodeCustomError;
};

/**
 * Host-side execution of a harness-supplied body. The only endpoint; the
 * accessor lives on {@link ScenarioService}.
 */
export class ScenarioRpcMethods extends ANetworkRpcMethods<ScenarioService> {
    constructor(transport: NetworkTransport, service: ScenarioService) {
        super(transport, service);
    }

    /**
     * Rebuild `(sm, args, modules) => result` from source and run it with the
     * live stateManager. Returns its (serializable) result.
     */
    public async exec(
        fnBody: string,
        args: Record<string, unknown>
    ): Promise<unknown> {
        const fn = new Function(`return (${fnBody})`)() as (
            sm: typeof this.service.sm,
            args: Record<string, unknown>,
            modules: HostExecModules
        ) => unknown;
        return await fn(this.service.sm, args, {
            AsyncLocalStorage,
            Block,
            Clock,
            Codec,
            ethers,
            eventBus: eventBusModule,
            tryDecodeCustomError
        });
    }
}

export default ScenarioRpcMethods;
