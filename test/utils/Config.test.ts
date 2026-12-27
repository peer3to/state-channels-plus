import { createConfig, resolveMaxBlockBytes } from "@/utils/config";
import { expect } from "chai";
import sinon from "sinon";

const ENV_KEYS = [
    "HOLEPUNCH_RELAYER_URLS",
    "DEBUG_LOCAL_TRANSPORT",
    "LOG_LEVEL",
    "RUN_SDK_IN_THREAD",
    "LIGHT_CLIENT_DEDICATED_THREAD",
    "MAX_BLOCK_BYTES"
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

    it("runs the light client in a worker thread when nothing sets LIGHT_CLIENT_DEDICATED_THREAD, and in the host thread when it is false", () => {
        delete process.env.LIGHT_CLIENT_DEDICATED_THREAD;

        const unset = createConfig({}, {});
        expect(unset.LIGHT_CLIENT_DEDICATED_THREAD, "unset").to.equal(true);

        process.env.LIGHT_CLIENT_DEDICATED_THREAD = "false";

        const disabled = createConfig({}, {});
        expect(disabled.LIGHT_CLIENT_DEDICATED_THREAD, "false").to.equal(false);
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

    it("MAX_BLOCK_BYTES from env is the block limit; by default the chain's dispute cap is", () => {
        const chainCap = 50_016;
        expect(
            resolveMaxBlockBytes(createConfig({}).MAX_BLOCK_BYTES, chainCap)
        ).to.equal(chainCap);
        process.env.MAX_BLOCK_BYTES = "60000";
        expect(
            resolveMaxBlockBytes(createConfig({}).MAX_BLOCK_BYTES, chainCap)
        ).to.equal(60_000);
    });

    it("a MAX_BLOCK_BYTES that is no whole number of bytes is rejected", () => {
        for (const configured of [-1, 1.5, Number.NaN])
            expect(() => resolveMaxBlockBytes(configured, 50_016)).to.throw(
                "MAX_BLOCK_BYTES must be 0 or a positive integer"
            );
    });
});
