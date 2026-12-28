// Run from the repo root with yarn node -r ts-node/register/transpile-only scripts/bench/rpcRateLimits.cjs
// Synthetic wire shapes and allocation arithmetic only. No RPCs are sent.
const assert = require("node:assert/strict");
const { AbiCoder, dataLength } = require("ethers");
const { createRpcMethodProxy } = require("../../src/rpc/createRpcProxy");
const { serializeRpc, serializeRpcResponse } = require("../../src/rpc/Rpc");
const types = require("../../src/types/ethers");

const raw = (length) => "0x" + "ab".repeat(length);
const key = raw(32),
    address = raw(20),
    signature = raw(65);
const timestamp = 1800000000,
    requestId = "1";
const encode = (type, fields) =>
    AbiCoder.defaultAbiCoder().encode([types[type + "EthersType"]], [fields]);
function frame(service, method, params, request = false) {
    const rpc = createRpcMethodProxy(service + "Service", (call) => call)[
        method
    ](...params);
    return Buffer.byteLength(
        serializeRpc(request ? { ...rpc, requestId } : rpc)
    );
}
function reply(result) {
    return Buffer.byteLength(
        serializeRpcResponse({ rpcResponse: true, requestId, ok: true, result })
    );
}
function sample(service, method, params, expectedCall, result, expectedReply) {
    const request = result !== undefined;
    const size = frame(service, method, params, request);
    const response = request ? reply(result) : undefined;
    assert.equal(size, expectedCall, method + " call bytes");
    assert.equal(response, expectedReply, method + " response bytes");
    console.log(method, size, response ?? "-");
}
function opening(balance, data) {
    return encode("OpenChannel", [
        key,
        [address, raw(20)],
        [balance, balance],
        timestamp,
        true,
        data
    ]);
}
function join(balance) {
    const channel = encode("JoinChannel", [key, address, timestamp, balance]);
    return encode("SignedJoinChannel", [channel, signature]);
}
function block(transaction, inbound) {
    return encode("Block", [
        [[key, address, key, 1, timestamp], [transaction]],
        key,
        key,
        inbound
    ]);
}
function confirmation(encodedBlock, count) {
    return [
        {
            signedBlock: { encodedBlock, signature },
            signatures: Array(count).fill(signature)
        }
    ];
}
function confirmationBytes(encodedBlock, count) {
    return frame(
        "stateTransition",
        "onBlockConfirmation",
        confirmation(encodedBlock, count)
    );
}

const balance = [5, raw(0)];
sample(
    "initHandshake",
    "onInitHandshakeRequest",
    [key, timestamp],
    175,
    { signature, responseTime: timestamp, preferredTransport: 1 },
    253
);
sample("initHandshake", "onInitHandshakeAck", [key], 144);
sample("webRTCSetup", "onOfferWebRTC", [""], 71);
sample("webRTCSetup", "onAnswerWebRTC", [""], 72);
sample("webRTCSetup", "onIceCandidate", [""], 72);
sample("lobbyMatching", "advertise", [key, "advertiser", 1, true], 155);
sample(
    "lobbyMatching",
    "pick",
    [key, key, 1, key],
    286,
    { status: "accepted", advertiserChallenge: key, roleEpoch: 1 },
    182
);
sample(
    "lobbyMatching",
    "commit",
    [key, key, 1, key, key],
    357,
    { status: "acknowledged" },
    81
);
sample(
    "openChannelNegotiation",
    "exchangeTerms",
    [key, key, key, encode("Balance", balance)],
    563,
    { encodedBalance: encode("Balance", balance) },
    335
);
sample(
    "openChannelNegotiation",
    "openProposal",
    [key, key, key, opening(balance, raw(0)), signature],
    1721,
    { status: "submitted" },
    78
);
sample(
    "openChannelNegotiation",
    "abort",
    [key, key, key, ""],
    297,
    { status: "acknowledged" },
    81
);
sample(
    "joinChannel",
    "requestJoinSignature",
    [join(balance)],
    1120,
    { signature },
    204
);
sample(
    "isForkDisputed",
    "onDisputeAcknowledgmentRequest",
    [key, key],
    242,
    true,
    60
);
sample(
    "spectate",
    "onSpectateRequest",
    [{ channelId: key }],
    168,
    { isResponderSyncing: true },
    83
);
sample(
    "spectate",
    "onSpectateRequest",
    [{ channelId: key, forkId: key, blockHeight: 1 }],
    262,
    { encodedSyncPayload: raw(0) },
    83
);
sample(
    "stateTransition",
    "onBlockConfirmation",
    confirmation(block(raw(68), []), 1),
    1501
);

let frames = 0;
for (const size of [0, 1, 4, 32, 33, 68, 1024, 4096, 8192]) {
    const inbound = [
        key,
        1,
        [[key, address, balance, raw(0)]],
        balance,
        timestamp
    ];
    for (const count of [0, 1, 2]) {
        const encoded = block(raw(size), Array(count).fill(inbound));
        for (let signatures = 0; signatures <= 32; signatures++) {
            assert.equal(
                confirmationBytes(encoded, signatures),
                279 +
                    2 * dataLength(encoded) +
                    Math.max(0, 135 * signatures - 1)
            );
            frames++;
        }
    }
}
let otherChecks = 0;
function check(actual, expected) {
    assert.equal(actual, expected);
    otherChecks++;
}
for (const size of [0, 1, 4, 32, 33, 64, 68, 5000]) {
    const data = raw(size),
        value = [22, data],
        padded = 32 * Math.ceil(size / 32);
    check(
        frame("joinChannel", "requestJoinSignature", [join(value)], true),
        1120 + 2 * padded
    );
    check(
        frame(
            "openChannelNegotiation",
            "exchangeTerms",
            [key, key, key, encode("Balance", value)],
            true
        ),
        563 + 2 * padded
    );
    check(
        frame(
            "openChannelNegotiation",
            "openProposal",
            [key, key, key, opening(value, data), signature],
            true
        ),
        1721 + 6 * padded
    );
    check(reply({ encodedSyncPayload: data }), 83 + 2 * size);
    const messageText = JSON.stringify({ label: "café", payload: data });
    const escaped = Buffer.byteLength(JSON.stringify(messageText)) - 2;
    check(frame("webRTCSetup", "onOfferWebRTC", [messageText]), 71 + escaped);
    check(
        frame(
            "openChannelNegotiation",
            "abort",
            [key, key, key, messageText],
            true
        ),
        297 + escaped
    );
    for (const [count, messages] of [
        [0, 0],
        [1, 0],
        [2, 1],
        [2, 2]
    ]) {
        const message = [key, address, value, data];
        const inbound = [
            key,
            1,
            Array(messages).fill(message),
            value,
            timestamp
        ];
        check(
            dataLength(block(data, Array(count).fill(inbound))),
            448 +
                padded +
                count * (320 + padded + messages * (288 + 2 * padded))
        );
    }
}
console.log(
    "Block frames",
    frames,
    "additional encoding assertions",
    otherChecks
);

console.log(
    "Participants / author sends / other sends / mesh sends / author bytes"
);
for (const participants of [2, 4, 6, 8, 10, 16, 32]) {
    const destinations = participants - 1;
    const author = participants * destinations;
    const other = destinations ** 2;
    const bytes = confirmationBytes(raw(4096), participants);
    console.log(
        participants,
        author,
        other,
        author + destinations * other,
        author * bytes
    );
}
const perDestination = 6 * confirmationBytes(raw(4096), 6);
assert.equal(perDestination, 55680);
for (const blocksPerSecond of [1, 2, 4]) {
    const rate = perDestination * blocksPerSecond;
    console.log(
        "blocks/s",
        blocksPerSecond,
        "bytes/s per destination",
        rate,
        "aggregate",
        5 * rate
    );
}

const receiveBurst = perDestination + perDestination * 2 * 0.25;
assert.equal(receiveBurst, 83520);
console.log(
    "Receive burst per sender",
    receiveBurst,
    "aggregate",
    5 * receiveBurst
);

// Offline model. Inputs are spare fractions after protected and committed work.
// A recovery step of zero holds growth until stable samples have accumulated.
function resizeOptional(
    { cpu, memory, bandwidth },
    ceiling,
    previous,
    recoveryStep
) {
    const samples = [cpu, memory, bandwidth];
    const available = samples.every(Number.isFinite)
        ? Math.max(0, Math.min(1, ...samples))
        : 0;
    const fraction = Math.min(available, previous.fraction + recoveryStep);
    const burst = Math.floor(ceiling.burst * fraction);
    return {
        fraction,
        burst,
        refill: Math.floor(ceiling.refill * fraction),
        balance: Math.min(previous.balance, burst)
    };
}
const ceiling = { burst: 100, refill: 40 };
const reduced = resizeOptional(
    { cpu: 0.8, memory: 0.5, bandwidth: 0.75 },
    ceiling,
    { fraction: 1, balance: 90 },
    0
);
assert.deepEqual(reduced, {
    fraction: 0.5,
    burst: 50,
    refill: 20,
    balance: 50
});
const spare = { cpu: 1, memory: 1, bandwidth: 1 };
assert.deepEqual(resizeOptional(spare, ceiling, reduced, 0), reduced);
const firstStep = resizeOptional(spare, ceiling, reduced, 0.25);
assert.equal(firstStep.burst, 75);
const restored = resizeOptional(spare, ceiling, firstStep, 0.25);
assert.deepEqual(restored, { fraction: 1, ...ceiling, balance: 50 });
for (const sample of [
    { ...spare, cpu: 0 },
    { ...spare, memory: undefined },
    { ...spare, bandwidth: -1 }
]) {
    assert.equal(resizeOptional(sample, ceiling, restored, 0).burst, 0);
}

// Model one direction and one resource. Unknown peers use the local-only profile.
// A valid reduction affects optional traffic only. Model the same calculation
// independently for burst and refill.
function optionalShares(runtimeLimit, peerLimit, receiverFractions) {
    const weights = receiverFractions.map((value) =>
        Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1
    );
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    return weights.map((weight) =>
        total === 0
            ? 0
            : Math.floor(
                  Math.min((runtimeLimit * weight) / total, peerLimit * weight)
              )
    );
}
const shares = optionalShares(60, 60, [1, 0.5]);
assert.deepEqual(shares, [40, 20]);
assert.deepEqual(optionalShares(60, 60, [0, 0]), [0, 0]);
assert.deepEqual(optionalShares(60, 60, [1, 0]), [60, 0]);
assert.deepEqual(optionalShares(60, 20, [2, 1]), [20, 20]);
assert.deepEqual(optionalShares(60, 60, [undefined, undefined]), [30, 30]);
assert.deepEqual(optionalShares(60, 60, [0.25]), [15]);
const criticalBurst = 3 * 100 + 50;
assert.equal(criticalBurst - 2 * 100 - 50, 100);
assert.ok(criticalBurst - 1 - 2 * 100 - 50 < 100);
console.log(
    "Critical burst",
    criticalBurst,
    "optional burst",
    reduced.burst,
    "restored balance",
    restored.balance,
    "optional shares",
    ...shares
);
