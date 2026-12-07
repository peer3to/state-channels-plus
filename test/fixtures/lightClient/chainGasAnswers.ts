// @spec-test-coverage-ignore: answers a gas test node recorded for the probes of ChainGasProbes.ts, written by scripts/bench/chainGasAnswers.ts; executable evidence belongs to the tests that read them
import type { ChainGasAnswers } from "./ChainGasProbes";

export const CHAIN_GAS_ANSWERS: ChainGasAnswers = {
    nodeCommit:
        "90c2dfd5608fb2bc8755bc5e9210a46a74c13417 lc-test-node-gas (lc-test-node 5cbbf08 + peer3-parachain #9 ddf1bf7)",
    answers: {
        sstoreNew: {
            estimate: 35621,
            gasUsed: 35358
        },
        call: {
            estimate: 25930,
            gasUsed: 24532
        },
        callCode: {
            estimate: 25930,
            gasUsed: 24532
        },
        delegateCall: {
            estimate: 25929,
            gasUsed: 24529
        },
        staticCall: {
            estimate: 25929,
            gasUsed: 24529
        },
        extCodeSize: {
            estimate: 26400,
            gasUsed: 26203
        },
        sha3: {
            estimate: 22325,
            gasUsed: 21138
        },
        create2: {
            estimate: 53384,
            gasUsed: 53058
        },
        proofSize: {
            estimate: 369622,
            gasUsed: 344624
        },
        ecrecover: {
            estimate: 27730,
            gasUsed: 27512
        },
        modexp: {
            estimate: 35162,
            gasUsed: 34468
        },
        bn128Add: {
            estimate: 21000,
            gasUsed: 21750
        },
        bn128Mul: {
            estimate: 88824,
            gasUsed: 87384
        },
        bn128Pairing: {
            estimate: 21000,
            gasUsed: 561000
        },
        blake2f: {
            estimate: 222142,
            gasUsed: 221888
        }
    }
};
