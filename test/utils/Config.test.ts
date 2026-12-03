import { createConfig } from "@/utils/config";
import { expect } from "chai";
import sinon from "sinon";

const ENV_KEYS = [
    "HOLEPUNCH_RELAYER_URLS",
    "DEBUG_LOCAL_TRANSPORT",
    "LOG_LEVEL",
    "RUN_SDK_IN_THREAD",
    "LIGHT_CLIENT_DEDICATED_THREAD"
] as const;

describe("config env parsing", () => {
    let originalEnv: Partial<
        Record<(typeof ENV_KEYS)[number], string | undefined>
    >;
    let consoleLogStub: sinon.SinonStub;

    beforeEach(() => {
        originalEnv = Object.fromEntries(
            ENV_KEYS.map((k) => [k, process.env[k]])
        ) as any;
        consoleLogStub = sinon.stub(console, "log");
    });

    afterEach(() => {
        consoleLogStub.restore();

        // Restore env
        for (const key of ENV_KEYS) {
            const value = originalEnv[key];
            if (value === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        }

        // Reset process-lifespan config back to baseline for other tests.
        createConfig({});
    });

    it("runs the sdk in a worker thread when nothing sets RUN_SDK_IN_THREAD", () => {
        delete process.env.RUN_SDK_IN_THREAD;

        const cfg = createConfig({}, {});
        expect(cfg.RUN_SDK_IN_THREAD).to.equal(true);
    });

    it("runs the light client in a worker thread when nothing sets LIGHT_CLIENT_DEDICATED_THREAD", () => {
        delete process.env.LIGHT_CLIENT_DEDICATED_THREAD;

        const cfg = createConfig({}, {});
        expect(cfg.LIGHT_CLIENT_DEDICATED_THREAD).to.equal(true);
    });

    it("runs the light client in the host thread when LIGHT_CLIENT_DEDICATED_THREAD is false", () => {
        process.env.LIGHT_CLIENT_DEDICATED_THREAD = "false";

        const cfg = createConfig({}, {});
        expect(cfg.LIGHT_CLIENT_DEDICATED_THREAD).to.equal(false);
    });

    it("applies peer3.config.ts as baseConfig", () => {
        // peer3.config.ts sets DEBUG_LOCAL_TRANSPORT=true (default is false)
        const cfg = createConfig({});
        expect(cfg.DEBUG_LOCAL_TRANSPORT).to.equal(true);
    });

    it("parses HOLEPUNCH_RELAYER_URLS from env JSON array", () => {
        process.env.HOLEPUNCH_RELAYER_URLS =
            '["wss://a.example/dht","wss://b.example/dht"]';

        const cfg = createConfig({});
        expect(cfg.HOLEPUNCH_RELAYER_URLS).to.deep.equal([
            "wss://a.example/dht",
            "wss://b.example/dht"
        ]);
    });

    it("parses HOLEPUNCH_RELAYER_URLS from env comma-separated list", () => {
        process.env.HOLEPUNCH_RELAYER_URLS =
            "wss://a.example/dht, wss://b.example/dht";

        const cfg = createConfig({});
        expect(cfg.HOLEPUNCH_RELAYER_URLS).to.deep.equal([
            "wss://a.example/dht",
            "wss://b.example/dht"
        ]);
    });

    it("manual overrides win over env for HOLEPUNCH_RELAYER_URLS", () => {
        process.env.HOLEPUNCH_RELAYER_URLS =
            '["wss://a.example/dht","wss://b.example/dht"]';

        const cfg = createConfig({
            HOLEPUNCH_RELAYER_URLS: ["wss://override.example/dht"]
        });

        expect(cfg.HOLEPUNCH_RELAYER_URLS).to.deep.equal([
            "wss://override.example/dht"
        ]);
    });
});
