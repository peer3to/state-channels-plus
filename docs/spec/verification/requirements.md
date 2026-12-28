# Requirement test status

> Written by `yarn spec:ids:fix` from the test bullets under `tests/`; never edit. A merge conflict here is resolved by rerunning it.

[`INV-AUTH-1-J0PRYA` (Signature is the only proof)](../specification/peer-communication/handshake.md#inv-auth-1-j0prya)
Specification cases tested: 1/4. Untested: T1.P2, T1.P3, T1.P4.

[`INV-AUTH-2-VQ6D54` (Domain separation)](../specification/peer-communication/handshake.md#inv-auth-2-vq6d54)
Specification cases tested: 1/5. Untested: T1.P2, T1.P3, T1.P4, T1.P5.

[`INV-AUTH-3-0QP5E9` (Objective facts only)](../specification/peer-communication/handshake.md#inv-auth-3-0qp5e9)
Specification cases tested: 0/2.

[`INV-BLKSTORE-1-MK4W8D` (Index consistency)](../specification/storage/blocks.md#inv-blkstore-1-mk4w8d)
Specification cases tested: 3/3.

[`INV-BLOCK-PIPE-1-1AB2ME` (Atomic ordered commit)](../specification/block-progression/block-processing.md#inv-block-pipe-1-1ab2me)
Specification cases tested: 7/14. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P8.

[`INV-CHAINOBS-1-ASVKC1` (Exactly-once event processing across endpoints)](../specification/runtime/chain-observation.md#inv-chainobs-1-asvkc1)
Specification cases tested: 8/8.

[`INV-CONFIG-1-0FJ2HX` (Deterministic effective configuration)](../specification/runtime/configuration.md#inv-config-1-0fj2hx)
Specification cases tested: 0/8.

[`INV-CONTRACT-ARCH-1-TWQHTM` (Single logical state)](../specification/enforcement/contracts.md#inv-contract-arch-1-twqhtm)
Specification cases tested: 0/12.

[`INV-DA-1-TS7HX2` (A posted block-calldata commitment MUST be immutable for its key and binding)](../specification/security/data-availability.md#inv-da-1-ts7hx2)
Specification cases tested: 0/8.

[`INV-DATA-1-F8CG0P` (Equal logical values have one canonical encoding and decode identically in…)](../specification/protocol-model/data-types.md#inv-data-1-f8cg0p)
Specification cases tested: 0/21.

[`INV-DIS-5-J1QZ92` (The reduced result is independent of the order in which valid dispute inputs…)](../specification/disputes/disputes.md#inv-dis-5-j1qz92)
Specification cases tested: 0/22.

[`INV-DIS-7-9GGZSD` (In a fork whose reduction applies an on-chain slash of a participant of the…)](../specification/disputes/disputes.md#inv-dis-7-9ggzsd)
Specification cases tested: 1/18. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11, T1.P12, T1.P13, T1.P14, T1.P15, T1.P16, T1.P17.

[`INV-DIS-8-1GY6Q5` (A fork applies at most one timeout)](../specification/disputes/disputes.md#inv-dis-8-1gy6q5)
Specification cases tested: 9/28. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11, T1.P12, T1.P13, T1.P14, T1.P15, T1.P16, T1.P17, T1.P18, T1.P40.

[`INV-DISPUTE-PIPE-1-BN0K81` (Equivalent audit)](../specification/disputes/dispute-processing.md#inv-dispute-pipe-1-bn0k81)
Specification cases tested: 4/5. Untested: T1.P4.

[`INV-ENFADM-1-H53AQY` (Inbound append is the only membership/value entry)](../specification/enforcement/admission-and-funds.md#inv-enfadm-1-h53aqy)
Specification cases tested: 5/5.

[`INV-ENFDIS-1-1K65DT` (Commitment-exact reduction)](../specification/enforcement/dispute-window.md#inv-enfdis-1-1k65dt)
Specification cases tested: 11/11.

[`INV-ENFFP-1-BGVZN4` (Slash set integrity)](../specification/enforcement/fraud-slashing.md#inv-enffp-1-bgvzn4)
Specification cases tested: 13/24. Untested: T1.P1, T1.P2, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11, T1.P24.

[`INV-ENFPROOF-1-DR1N9B` (Side-effect-free verification)](../specification/enforcement/proof-verification.md#inv-enfproof-1-dr1n9b)
Specification cases tested: 0/8.

[`INV-ENFSM-1-762ACD` (Replay from supplied state only)](../specification/enforcement/execution-and-consumer.md#inv-enfsm-1-762acd)
Specification cases tested: 0/3.

[`INV-ENFSNAP-1-9VZ2HE` (Single monotone snapshot)](../specification/enforcement/snapshot-adoption.md#inv-enfsnap-1-9vz2he)
Specification cases tested: 13/18. Untested: T1.P2, T1.P3, T1.P4, T1.P5, T1.P6.

[`INV-FIN-2-MK27J6` (Signing a block is a binding, non-equivocating vote for that block and the…)](../specification/protocol-model/finality.md#inv-fin-2-mk27j6)
Specification cases tested: 2/3. Untested: T1.P14.

[`INV-FIN-8-G6V1M1` (Valid transitions that lacked finality when a dispute began are not reverted)](../specification/protocol-model/finality.md#inv-fin-8-g6v1m1)
Specification cases tested: 0/2.

[`INV-FP-8-BFNRSY` (Proof application is idempotent)](../specification/disputes/fraud-proofs.md#inv-fp-8-bfnrsy)
Specification cases tested: 0/17.

[`INV-HIST-1-5N44K9` (Block commits to the state snapshot hash)](../specification/protocol-model/history-and-commitments.md#inv-hist-1-5n44k9)
Specification cases tested: 0/8.

[`INV-HIST-2-27M8VA` (Hash-linking)](../specification/protocol-model/history-and-commitments.md#inv-hist-2-27m8va)
Specification cases tested: 0/8.

[`INV-HIST-3-T17T78` (Snapshots commit to inbound and outbound message-stream tips)](../specification/protocol-model/history-and-commitments.md#inv-hist-3-t17t78)
Specification cases tested: 0/8.

[`INV-HIST-4-DSMGGT` (forkId = keccak256)](../specification/protocol-model/history-and-commitments.md#inv-hist-4-dsmggt)
Specification cases tested: 0/8.

[`INV-HIST-5-B4A6E3` (A block's inboundHeight equals the inbound height of the snapshot it commits to)](../specification/protocol-model/history-and-commitments.md#inv-hist-5-b4a6e3)
Specification cases tested: 3/3.

[`INV-ID-1-B4FXJ4` (Key control is identity)](../specification/protocol-model/identity.md#inv-id-1-b4fxj4)
Specification cases tested: 0/7.

[`INV-JOINSIG-1-JX5EC4` (Identity triple-binding)](../specification/peer-communication/join-authorization.md#inv-joinsig-1-jx5ec4)
Specification cases tested: 4/4.

[`INV-LIF-5-ENQB91` (Settlement conserves value)](../specification/settlement/lifecycle.md#inv-lif-5-enqb91)
Specification cases tested: 1/7. Untested: T1.P1, T1.P2, T1.P4, T1.P5, T1.P6, T1.P7.

[`INV-LOBBY-1-TW7RZT` (Exclusive match ownership)](../specification/peer-communication/lobby-matching.md#inv-lobby-1-tw7rzt)
Specification cases tested: 4/4.

[`INV-LOG-1-P4WT6R` (A collection reaches connected roots)](../specification/runtime/log-collection.md#inv-log-1-p4wt6r)
Specification cases tested: 4/6. Untested: T1.P5, T1.P6.

[`INV-LOG-2-C7KZ9M` (Collections never wait on one another)](../specification/runtime/log-collection.md#inv-log-2-c7kz9m)
Specification cases tested: 11/14. Untested: T1.P2, T1.P3, T1.P4.

[`INV-MEMBERSHIP-PENDING-1-2H1T75` (Submitted joins are locally pending before acknowledgement)](../specification/peer-communication/join-authorization.md#inv-membership-pending-1-2h1t75)
Specification cases tested: 16/19. Untested: T1.P6, T1.P30, T1.P32.

[`INV-MIRROR-1-VAF778` (Single implementation)](../specification/enforcement/local-mirror.md#inv-mirror-1-vaf778)
Specification cases tested: 4/10. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6.

[`INV-MSG-1-36Y41Q` (Each stream is one hash-linked chain per channel)](../specification/settlement/cross-layer-messages.md#inv-msg-1-36y41q)
Specification cases tested: 1/15. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11, T1.P12, T1.P13, T1.P14.

[`INV-MSG-2-PQ0T1K` (No replay, no omission)](../specification/settlement/cross-layer-messages.md#inv-msg-2-pq0t1k)
Specification cases tested: 0/7.

[`INV-MSG-3-PCR3KT` (Tip totalBalance = cumulative sum of message balances)](../specification/settlement/cross-layer-messages.md#inv-msg-3-pcr3kt)
Specification cases tested: 1/7. Untested: T1.P1, T1.P2, T1.P4, T1.P5, T1.P6, T1.P7.

[`INV-MSG-4-6E5G7V` (totalWithdrawals ≤ totalDeposits at every outbound processing step)](../specification/settlement/cross-layer-messages.md#inv-msg-4-6e5g7v)
Specification cases tested: 2/7. Untested: T1.P2, T1.P4, T1.P5, T1.P6, T1.P7.

[`INV-MSG-5-YC48R5` (Processed tips advance only to strictly newer descendants)](../specification/settlement/cross-layer-messages.md#inv-msg-5-yc48r5)
Specification cases tested: 0/8.

[`INV-MSG-6-1C22RD` (Balance invariant)](../specification/settlement/cross-layer-messages.md#inv-msg-6-1c22rd)
Specification cases tested: 1/7. Untested: T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7.

[`INV-NEG-1-6FW90P` (Negotiated-terms-only signing)](../specification/peer-communication/channel-negotiation.md#inv-neg-1-6fw90p)
Specification cases tested: 12/19. Untested: T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P8, T1.P9.

[`INV-RPC-1-SJS2T6` (Identity-bound dispatch)](../specification/peer-communication/rpc.md#inv-rpc-1-sjs2t6)
Specification cases tested: 3/6. Untested: T1.P2, T1.P4, T1.P5.

[`INV-RUNTIME-1-AKRHAK` (Execution equivalence)](../specification/runtime/execution.md#inv-runtime-1-akrhak)
Specification cases tested: 6/9. Untested: T1.P2, T1.P4, T1.P5.

[`INV-SDK-1-DE9YED` (Application access only through the public surface)](../specification/runtime/sdk.md#inv-sdk-1-de9yed)
Specification cases tested: 0/1.

[`INV-SDK-ARCH-1-KNAX7F` (Coherent participant state)](../specification/runtime/sdk.md#inv-sdk-arch-1-knax7f)
Specification cases tested: 0/4.

[`INV-SM-1-J7BP6D` (Transitions deterministic)](../specification/protocol-model/state-machines.md#inv-sm-1-j7bp6d)
Specification cases tested: 0/11.

[`INV-SM-2-0FTJ2T` (getState/\_setState exact inverses)](../specification/protocol-model/state-machines.md#inv-sm-2-0ftj2t)
Specification cases tested: 0/7.

[`INV-SNAPSTORE-1-DPHPJE` (Content addressing)](../specification/storage/snapshots-and-states.md#inv-snapstore-1-dphpje)
Specification cases tested: 3/4. Untested: T1.P2.

[`INV-SP-6-GNW74H` (A non-final tail remains accountable through non-equivocating signatures)](../specification/disputes/state-proofs.md#inv-sp-6-gnw74h)
Specification cases tested: 0/3.

[`INV-SYNC-1-XCQZ28` (Nothing trusted on receipt)](../specification/peer-communication/synchronization.md#inv-sync-1-xcqz28)
Specification cases tested: 23/27. Untested: T1.P5, T1.P17, T1.P24, T1.P26.

[`INV-SYNC-2-AT3RXE` (Requester-anchored validation)](../specification/peer-communication/synchronization.md#inv-sync-2-at3rxe)
Specification cases tested: 6/6.

[`INV-SYNC-3-A7A2ED` (Fail-closed with caller-owned consequence)](../specification/peer-communication/synchronization.md#inv-sync-3-a7a2ed)
Specification cases tested: 18/30. Untested: T1.P4, T1.P7, T1.P8, T1.P9, T1.P11, T1.P14, T1.P15, T1.P17, T1.P18, T1.P19, T1.P20, T1.P22.

[`INV-SYNC-4-Z6HER7` (Read-only trust establishment)](../specification/peer-communication/synchronization.md#inv-sync-4-z6her7)
Specification cases tested: 0/5.

[`INV-TJOIN-1-R3K75D` (Exact target ownership)](../specification/peer-communication/targeted-channel-join.md#inv-tjoin-1-r3k75d)
Specification cases tested: 4/4.

[`INV-TJOIN-2-H7JSQM` (Local pending protection for submitted joins)](../specification/peer-communication/targeted-channel-join.md#inv-tjoin-2-h7jsqm)
Specification cases tested: 19/19.

[`INV-TRUST-1-6TYWDH` (Every safety-relevant disagreement MUST be resolvable by the chain from…)](../specification/security/trust-model.md#inv-trust-1-6tywdh)
Specification cases tested: 0/6.

[`INV-UPG-1-KW2A02` (Best-effort with no protocol effect)](../specification/peer-communication/transport-upgrade.md#inv-upg-1-kw2a02)
Specification cases tested: 0/3.

[`REQ-AUTH-1-RF901K` (Validate before signing)](../specification/peer-communication/handshake.md#req-auth-1-rf901k)
Specification cases tested: 2/7. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5.

[`REQ-AUTH-2-BQ5CRG` (Fresh single-use challenges)](../specification/peer-communication/handshake.md#req-auth-2-bq5crg)
Specification cases tested: 0/3.

[`REQ-AUTH-3-ZV74KB` (Completion requires both roles)](../specification/peer-communication/handshake.md#req-auth-3-zv74kb)
Specification cases tested: 2/6. Untested: T1.P1, T1.P3, T1.P4, T1.P5.

[`REQ-AUTH-4-JWCF71` (Penalty requires proof, and clock faults are not proof)](../specification/peer-communication/handshake.md#req-auth-4-jwcf71)
Specification cases tested: 7/9. Untested: T1.P1, T1.P3.

[`REQ-AUTH-5-BQG9AG` (Post-authentication engagement follows the local lifecycle)](../specification/peer-communication/synchronization.md#req-auth-5-bqg9ag)
Specification cases tested: 17/20. Untested: T1.P6, T1.P11, T2.P4.

[`REQ-AUTH-6-E7SSH3` (Initiator verification and bidirectional clock compatibility)](../specification/peer-communication/handshake.md#req-auth-6-e7ssh3)
Specification cases tested: 4/12. Untested: T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9.

[`REQ-AUTH-7-VJFSD5` (Uniform continued interaction)](../specification/peer-communication/handshake.md#req-auth-7-vjfsd5)
Specification cases tested: 0/5.

[`REQ-BAL-1-Z8RH4V` (subtractBalance rejects underflow)](../specification/protocol-model/state-machines.md#req-bal-1-z8rh4v)
Specification cases tested: 0/9.

[`REQ-BAL-2-KTSW9B` (Balance operations pure/deterministic)](../specification/protocol-model/state-machines.md#req-bal-2-ktsw9b)
Specification cases tested: 0/14.

[`REQ-BAL-3-P7Q83F` (addBalance and aggregations reject overflow)](../specification/protocol-model/state-machines.md#req-bal-3-p7q83f)
Specification cases tested: 0/6.

[`REQ-BLKSTORE-1-KYHTWT` (Same-coordinate conflict is not resolved here)](../specification/storage/blocks.md#req-blkstore-1-kyhtwt)
Specification cases tested: 3/3.

[`REQ-BLKSTORE-2-VWXP2C` (Monotone signature merge)](../specification/storage/blocks.md#req-blkstore-2-vwxp2c)
Specification cases tested: 3/4. Untested: T1.P3.

[`REQ-BLKSTORE-3-S9V2KC` (The tip is the proof's last block)](../specification/storage/blocks.md#req-blkstore-3-s9v2kc)
Specification cases tested: 3/5. Untested: T1.P4, T1.P6.

[`REQ-BLOCK-PIPE-1-SS24D1` (Unified work item)](../specification/block-progression/block-processing.md#req-block-pipe-1-ss24d1)
Specification cases tested: 9/12. Untested: T1.P1, T1.P3, T1.P4.

[`REQ-BLOCK-PIPE-2-PCXNT6` (Complete pre-execution validation)](../specification/block-progression/block-processing.md#req-block-pipe-2-pcxnt6)
Specification cases tested: 4/13. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9.

[`REQ-BLOCK-PIPE-3-WW2SB7` (Strategy-complete deviations)](../specification/block-progression/block-processing.md#req-block-pipe-3-ww2sb7)
Specification cases tested: 17/24. Untested: T1.P2, T1.P3, T1.P7, T1.P8, T1.P9, T1.P21, T1.P23.

[`REQ-BLOCK-PIPE-4-CF52J6` (Recovery without bypass)](../specification/block-progression/block-processing.md#req-block-pipe-4-cf52j6)
Specification cases tested: 13/21. Untested: T1.P3, T1.P4, T1.P5, T1.P9, T1.P12, T1.P15, T1.P16, T1.P17.

[`REQ-BLOCK-PIPE-5-WJ31RG` (Pre-execution merge layer)](../specification/block-progression/block-processing.md#req-block-pipe-5-wj31rg)
Specification cases tested: 0/12.

[`REQ-BLOCK-PIPE-6-XQ0RTT` (Total-order application)](../specification/block-progression/block-processing.md#req-block-pipe-6-xq0rtt)
Specification cases tested: 6/12. Untested: T1.P1, T1.P2, T1.P3, T1.P5, T1.P6, T1.P9.

[`REQ-BLOCK-PIPE-7-FYE9VJ` (Commit before publish)](../specification/block-progression/block-processing.md#req-block-pipe-7-fye9vj)
Specification cases tested: 0/3.

[`REQ-BLOCK-PIPE-8-N529VH` (Evidence precedes escalation)](../specification/block-progression/block-processing.md#req-block-pipe-8-n529vh)
Specification cases tested: 12/13. Untested: T1.P3.

[`REQ-BLOCK-PIPE-9-QA66GT` (Bounded fork recovery)](../specification/block-progression/block-processing.md#req-block-pipe-9-qa66gt)
Specification cases tested: 1/3. Untested: T1.P3, T1.P6.

[`REQ-BLOCK-PIPE-10-PHAKE2` (Counter-signing policy)](../specification/block-progression/block-processing.md#req-block-pipe-10-phake2)
Specification cases tested: 2/7. Untested: T1.P1, T1.P2, T1.P4, T1.P5, T1.P6.

[`REQ-BLOCK-PIPE-11-DCHAJ2` (Signature admission by participant union)](../specification/block-progression/block-processing.md#req-block-pipe-11-dchaj2)
Specification cases tested: 6/9. Untested: T1.P1, T1.P5, T1.P6.

[`REQ-BLOCK-PIPE-12-Z0T6BY` (Paused queue of a disputed fork)](../specification/block-progression/block-processing.md#req-block-pipe-12-z0t6by)
Specification cases tested: 7/7.

[`REQ-BLOCK-PIPE-13-F31AE4` (Blocks of a left fork)](../specification/block-progression/block-processing.md#req-block-pipe-13-f31ae4)
Specification cases tested: 5/7. Untested: T1.P6, T1.P7.

[`REQ-BLOCK-PIPE-14-64VHKK` (Blocks before the observed opening)](../specification/block-progression/block-processing.md#req-block-pipe-14-64vhkk)
Specification cases tested: 8/9. Untested: T1.P4.

[`REQ-BLOCK-PIPE-15-KAKJ4K` (Late calldata post)](../specification/block-progression/block-processing.md#req-block-pipe-15-kakj4k)
Specification cases tested: 7/8. Untested: T1.P2.

[`REQ-BLOCK-PIPE-16-2P2K8T` (Unverifiable inbound history)](../specification/block-progression/block-processing.md#req-block-pipe-16-2p2k8t)
Specification cases tested: 0/3.

[`REQ-BLOCK-PIPE-17-TY6VV2` (Relay admission per block)](../specification/block-progression/block-processing.md#req-block-pipe-17-ty6vv2)
Specification cases tested: 1/5. Untested: T1.P2, T1.P3, T1.P4, T1.P5.

[`REQ-BLOCK-PIPE-18-TKZPGQ` (Intake at the milestone limit)](../specification/block-progression/block-processing.md#req-block-pipe-18-tkzpgq)
Specification cases tested: 3/4. Untested: T1.P1.

[`REQ-CDSTORE-1-ECWBNY` (Coordinate-keyed calldata with exact matching)](../specification/storage/calldata-and-timeouts.md#req-cdstore-1-ecwbny)
Specification cases tested: 2/5. Untested: T1.P1, T1.P4, T1.P5.

[`REQ-CFG-1-W7C6C6` (Configuration precedence)](../specification/runtime/configuration.md#req-cfg-1-w7c6c6)
Specification cases tested: 3/5. Untested: T1.P1, T1.P5.

[`REQ-CFG-2-FCY3ZR` (Environment values coerced by field type)](../specification/runtime/configuration.md#req-cfg-2-fcy3zr)
Specification cases tested: 3/20. Untested: T1.P1, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11, T1.P12, T1.P13, T1.P14, T1.P15, T1.P16, T1.P17, T1.P19, T1.P20.

[`REQ-CFG-3-9NKNSV` (Environment configuration only in Node hosts)](../specification/runtime/configuration.md#req-cfg-3-9nknsv)
Specification cases tested: 1/5. Untested: T1.P2, T1.P3, T1.P4, T1.P5.

[`REQ-CFG-4-8CHK0C` (One resolved configuration per runtime)](../specification/runtime/configuration.md#req-cfg-4-8chk0c)
Specification cases tested: 0/4.

[`REQ-CFG-5-98V1M0` (No secrets in checked-in defaults)](../specification/runtime/configuration.md#req-cfg-5-98v1m0)
Specification cases tested: 0/4.

[`REQ-CHAINOBS-1-5JTHY8` (Ordered endpoint set)](../specification/runtime/chain-observation.md#req-chainobs-1-5jthy8)
Specification cases tested: 11/11.

[`REQ-CHAINOBS-2-2NCSQ3` (One endpoint per request, with failover)](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3)
Specification cases tested: 35/35.

[`REQ-CHAINOBS-3-N137ZP` (Per-endpoint observation with reconnect and catch-up)](../specification/runtime/chain-observation.md#req-chainobs-3-n137zp)
Specification cases tested: 35/35.

[`REQ-CHAINOBS-4-JA3YF8` (Application chain access over the same endpoint set)](../specification/runtime/chain-observation.md#req-chainobs-4-ja3yf8)
Specification cases tested: 7/7.

[`REQ-CHAINOBS-5-CKK3ZN` (A read pinned to a block number goes to an endpoint whose head reached it)](../specification/runtime/chain-observation.md#req-chainobs-5-ckk3zn)
Specification cases tested: 12/12.

[`REQ-CHAINOBS-6-ZFK0BR` (A log window's answer counts only when its first block's state is readable)](../specification/runtime/chain-observation.md#req-chainobs-6-zfk0br)
Specification cases tested: 8/8.

[`REQ-CHAINOBS-7-MECSW6` (Protocol state is read at the latest block)](../specification/runtime/chain-observation.md#req-chainobs-7-mecsw6)
Specification cases tested: 0/3.

[`REQ-CHAINOBS-8-RD871G` (Exhausted chain read is fatal)](../specification/runtime/chain-observation.md#req-chainobs-8-rd871g)
Specification cases tested: 1/6. Untested: T1.P2, T1.P3, T1.P4, T1.P5, T1.P6.

[`REQ-CHAINOBS-9-VMTKPA` (The opening is observed before signing)](../specification/runtime/chain-observation.md#req-chainobs-9-vmtkpa)
Specification cases tested: 2/3. Untested: T1.P1.

[`REQ-CONFIG-1-PDHA8T` (Explicit precedence)](../specification/runtime/configuration.md#req-config-1-pdha8t)
Specification cases tested: 0/6.

[`REQ-CONFIG-2-JA2SKN` (Cross-layer compatibility)](../specification/runtime/configuration.md#req-config-2-ja2skn)
Specification cases tested: 0/9.

[`REQ-CONFIG-3-J4H12F` (Safe bounds)](../specification/runtime/configuration.md#req-config-3-j4h12f)
Specification cases tested: 1/7. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P7.

[`REQ-CONFIG-4-WW7BRX` (Isolated contexts start with their creator's configuration)](../specification/runtime/configuration.md#req-config-4-ww7brx)
Specification cases tested: 3/3.

[`REQ-CONTRACT-ARCH-1-9W5390` (Stable external boundary)](../specification/enforcement/contracts.md#req-contract-arch-1-9w5390)
Specification cases tested: 1/7. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6.

[`REQ-CONTRACT-ARCH-2-BE651C` (Shared validation)](../specification/enforcement/contracts.md#req-contract-arch-2-be651c)
Specification cases tested: 0/5.

[`REQ-CONTRACT-ARCH-3-GEGD78` (Internal-call confinement)](../specification/enforcement/contracts.md#req-contract-arch-3-gegd78)
Specification cases tested: 0/3.

[`REQ-CONTRACT-ARCH-4-FZ3CJE` (Upgrade and deployment integrity)](../specification/enforcement/contracts.md#req-contract-arch-4-fz3cje)
Specification cases tested: 2/7. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P6.

[`REQ-CONTRACT-ARCH-5-QT17P1` (Complete operation ownership)](../specification/enforcement/contracts.md#req-contract-arch-5-qt17p1)
Specification cases tested: 5/9. Untested: T1.P1, T1.P2, T1.P3, T1.P4.

[`REQ-CONTRACT-SIZE-1-881Q6E` (Deployment size enforcement)](../specification/enforcement/contracts.md#req-contract-size-1-881q6e)
Specification cases tested: 11/12. Untested: T1.P12.

[`REQ-DA-1-NVV85Z` (Block data whose calldata commitment is posted MUST be recoverable from the…)](../specification/security/data-availability.md#req-da-1-nvv85z)
Specification cases tested: 1/6. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5.

[`REQ-DA-2-KYZ70M` (The specification of any timing-sensitive rule MUST state which of these…)](../specification/security/data-availability.md#req-da-2-kyz70m)
Specification cases tested: 4/10. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6.

[`REQ-DA-3-G6TJ90` (This griefing exposure is a deliberate version-one limitation and MUST be…)](../specification/security/data-availability.md#req-da-3-g6tj90)
Specification cases tested: 0/5.

[`REQ-DA-4-1B0MF4` (Any change to the DA design MUST be evaluated against)](../specification/security/data-availability.md#req-da-4-1b0mf4)
Specification cases tested: 0/5.

[`REQ-DACK-1-ESEGGG` (One round per fork per peer pair)](../specification/peer-communication/dispute-acknowledgment.md#req-dack-1-eseggg)
Specification cases tested: 3/5. Untested: T1.P3, T1.P4.

[`REQ-DACK-2-MJZENJ` (Bilateral records)](../specification/peer-communication/dispute-acknowledgment.md#req-dack-2-mjzenj)
Specification cases tested: 0/3.

[`REQ-DATA-1-1KNRQS` (Decoders reject malformed, truncated, trailing, out-of-range, wrong-tag, and…)](../specification/protocol-model/data-types.md#req-data-1-1knrqs)
Specification cases tested: 9/18. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9.

[`REQ-DATA-2-A5HMZP` (Field and collection ordering, duplicate policy, optionality, and nested-byte…)](../specification/protocol-model/data-types.md#req-data-2-a5hmzp)
Specification cases tested: 0/7.

[`REQ-DATA-3-ANVN8X` (Encoded and signed values bind every domain coordinate required by their owning…)](../specification/protocol-model/data-types.md#req-data-3-anvn8x)
Specification cases tested: 0/9.

[`REQ-DATA-4-HFEAEA` (Integers and bytes cross ABI, off-chain runtime, worker, RPC, and persistence…)](../specification/protocol-model/data-types.md#req-data-4-hfeaea)
Specification cases tested: 0/9.

[`REQ-DIS-1-XAJ1VA` (A dispute MUST state at least one of the five valid inputs)](../specification/disputes/disputes.md#req-dis-1-xaj1va)
Specification cases tested: 4/15. Untested: T1.P2, T1.P4, T1.P6, T1.P7, T1.P8, T1.P10, T1.P11, T1.P12, T1.P13, T1.P14, T1.P15.

[`REQ-DIS-2-PKVZ7E` (Upload is limited to dispute-eligible senders)](../specification/disputes/disputes.md#req-dis-2-pkvz7e)
Specification cases tested: 29/45. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11, T1.P12, T1.P13, T1.P14, T1.P15, T1.P16, T1.P42.

[`REQ-DIS-3-C4KYSF` (An uploaded dispute records its commitment immediately)](../specification/disputes/disputes.md#req-dis-3-c4kysf)
Specification cases tested: 9/28. Untested: T1.P2, T1.P3, T1.P4, T1.P5, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11, T1.P12, T1.P13, T1.P14, T1.P15, T1.P17, T1.P18, T1.P20, T1.P21, T1.P27, T1.P29.

[`REQ-DIS-4-6J6YYG` (Reduction runs only from the kill-period end on and consumes exactly the…)](../specification/disputes/disputes.md#req-dis-4-6j6yyg)
Specification cases tested: 6/21. Untested: T1.P1, T1.P2, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11, T1.P12, T1.P13, T1.P14, T1.P15, T1.P19.

[`REQ-DIS-6-Y92H1M` (Every initiated dispute window MUST end in a canonical successor fork, genesis…)](../specification/disputes/disputes.md#req-dis-6-y92h1m)
Specification cases tested: 5/17. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P9, T1.P10, T1.P11, T1.P12, T1.P13, T1.P14.

[`REQ-DIS-9-64WHCD` (The on-chain snapshot advances to a successor fork only along committed…)](../specification/disputes/disputes.md#req-dis-9-64whcd)
Specification cases tested: 1/22. Untested: T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11, T1.P12, T1.P13, T1.P14, T1.P15, T1.P16, T1.P17, T1.P18, T1.P19, T1.P20, T1.P21, T1.P22.

[`REQ-DIS-10-SAHJBN` (Timeout claims MUST satisfy the deadline, linkage, schedule, and existence…)](../specification/disputes/disputes.md#req-dis-10-sahjbn)
Specification cases tested: 20/34. Untested: T1.P2, T1.P3, T1.P4, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11, T1.P12, T1.P13, T1.P15, T1.P16, T1.P34.

[`REQ-DIS-11-WQK8P2` (A dispute MUST list on-chain slashes only of participants of its latest state…)](../specification/disputes/disputes.md#req-dis-11-wqk8p2)
Specification cases tested: 6/6.

[`REQ-DIS-12-AXY60R` (Posted auditing data MUST carry an outbound run that, cut at the current…)](../specification/disputes/disputes.md#req-dis-12-axy60r)
Specification cases tested: 24/24.

[`REQ-DIS-17-YXP422` (An upload is refused when its encoded dispute is larger than 50,016 bytes,…)](../specification/disputes/disputes.md#req-dis-17-yxp422)
Specification cases tested: 5/6. Untested: T1.P5.

[`REQ-DIS-18-46V55N` (Reduction ranks the surviving views by the highest final block, then by the…)](../specification/disputes/disputes.md#req-dis-18-46v55n)
Specification cases tested: 9/11. Untested: T1.P4, T1.P10.

[`REQ-DISPUTE-AGREE-1-FRWRTH` (Share and audit views)](../specification/disputes/dispute-processing.md#req-dispute-agree-1-frwrth)
Specification cases tested: 39/39.

[`REQ-DISPUTE-AGREE-2-3QNJ30` (One merge rule)](../specification/disputes/dispute-processing.md#req-dispute-agree-2-3qnj30)
Specification cases tested: 13/13.

[`REQ-DISPUTE-AGREE-3-W2G7HF` (Commit to one outcome)](../specification/disputes/dispute-processing.md#req-dispute-agree-3-w2g7hf)
Specification cases tested: 17/17.

[`REQ-DISPUTE-AGREE-4-VCDWEK` (Upload the final dispute)](../specification/disputes/dispute-processing.md#req-dispute-agree-4-vcdwek)
Specification cases tested: 20/20.

[`REQ-DISPUTE-AGREE-5-B0A2G6` (The negotiation never delays the chain process)](../specification/disputes/dispute-processing.md#req-dispute-agree-5-b0a2g6)
Specification cases tested: 23/23.

[`REQ-DISPUTE-PIPE-1-HRBFP7` (Bound intake)](../specification/disputes/dispute-processing.md#req-dispute-pipe-1-hrbfp7)
Specification cases tested: 3/8. Untested: T1.P1, T1.P2, T1.P3, T1.P7, T1.P8.

[`REQ-DISPUTE-PIPE-2-MJRJV1` (Ordered complete verification)](../specification/disputes/dispute-processing.md#req-dispute-pipe-2-mjrjv1)
Specification cases tested: 2/10. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8.

[`REQ-DISPUTE-PIPE-3-PHE3SQ` (Deterministic reduction)](../specification/disputes/dispute-processing.md#req-dispute-pipe-3-phe3sq)
Specification cases tested: 7/17. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10.

[`REQ-DISPUTE-PIPE-4-3YVDSA` (Atomic recovery)](../specification/disputes/dispute-processing.md#req-dispute-pipe-4-3yvdsa)
Specification cases tested: 7/17. Untested: T1.P1, T1.P3, T1.P4, T1.P6, T1.P7, T1.P8, T1.P9, T1.P13, T1.P14, T1.P15.

[`REQ-DISPUTE-PIPE-5-RZZB48` (Mirrored canonical audit)](../specification/disputes/dispute-processing.md#req-dispute-pipe-5-rzzb48)
Specification cases tested: 32/48. Untested: T1.P2, T1.P3, T1.P6, T1.P7, T1.P9, T1.P17, T1.P18, T1.P19, T1.P20, T1.P21, T1.P26, T1.P28, T1.P29, T1.P30, T1.P31, T1.P33.

[`REQ-DISPUTE-PIPE-6-6FZB9M` (Minimal intervention and convergence)](../specification/disputes/dispute-processing.md#req-dispute-pipe-6-6fzb9m)
Specification cases tested: 17/21. Untested: T1.P1, T1.P2, T1.P3, T1.P4.

[`REQ-DISPUTE-PIPE-7-76N72X` (Combined membership intent)](../specification/disputes/dispute-processing.md#req-dispute-pipe-7-76n72x)
Specification cases tested: 3/3.

[`REQ-DISPUTE-PIPE-8-BVR8XV` (Dispute admission orders block signatures)](../specification/disputes/dispute-processing.md#req-dispute-pipe-8-bvr8xv)
Specification cases tested: 13/15. Untested: T1.P12, T1.P13.

[`REQ-DISPUTE-PIPE-9-TDWQPV` (Existing-window state contributions)](../specification/disputes/dispute-processing.md#req-dispute-pipe-9-tdwqpv)
Specification cases tested: 41/43. Untested: T1.P37, T1.P39.

[`REQ-DISPUTE-PIPE-10-BT8YAR` (Resubmit an early or outdated timeout)](../specification/disputes/dispute-processing.md#req-dispute-pipe-10-bt8yar)
Specification cases tested: 25/25.

[`REQ-DISPUTE-PIPE-11-HRGJ43` (Force a timeout refused for posted calldata)](../specification/disputes/dispute-processing.md#req-dispute-pipe-11-hrgj43)
Specification cases tested: 5/5.

[`REQ-DISPUTE-PIPE-12-F85KF2` (Force a timeout only over a rejected posted block)](../specification/disputes/dispute-processing.md#req-dispute-pipe-12-f85kf2)
Specification cases tested: 10/10.

[`REQ-DISPUTE-PIPE-13-R2QJZN` (Time out only the next height)](../specification/disputes/dispute-processing.md#req-dispute-pipe-13-r2qjzn)
Specification cases tested: 6/6.

[`REQ-DISPUTE-PIPE-14-5C2SXH` (Act only on a window the chain still holds)](../specification/disputes/dispute-processing.md#req-dispute-pipe-14-5c2sxh)
Specification cases tested: 4/4.

[`REQ-DISPUTE-PIPE-15-ZS77M3` (Audit disputes that precede the fork installation)](../specification/disputes/dispute-processing.md#req-dispute-pipe-15-zs77m3)
Specification cases tested: 5/6. Untested: T1.P6.

[`REQ-DISPUTE-PIPE-16-QBR5E3` (Dispute a retained slash on the successor)](../specification/disputes/dispute-processing.md#req-dispute-pipe-16-qbr5e3)
Specification cases tested: 5/6. Untested: T1.P2.

[`REQ-DISPUTE-PIPE-17-F8JXF8` (Independent submission results and retries)](../specification/disputes/dispute-processing.md#req-dispute-pipe-17-f8jxf8)
Specification cases tested: 17/24. Untested: T1.P1, T1.P2, T1.P3, T1.P5, T1.P7, T1.P8, T1.P10.

[`REQ-DSTORE-1-5AQYJX` (Dispute confirmation merge)](../specification/storage/dispute-evidence.md#req-dstore-1-5aqyjx)
Specification cases tested: 1/3. Untested: T1.P2, T1.P3.

[`REQ-DSTORE-2-H1DAGX` (Own-dispute guard)](../specification/storage/dispute-evidence.md#req-dstore-2-h1dagx)
Specification cases tested: 2/6. Untested: T1.P1, T1.P2, T1.P3, T1.P5.

[`REQ-DSTORE-3-ZNXSTM` (Content-addressed proofs with stable indexes)](../specification/storage/dispute-evidence.md#req-dstore-3-znxstm)
Specification cases tested: 6/6.

[`REQ-DSTORE-4-S6F2M4` (Audit results survive a proof replacement)](../specification/storage/dispute-evidence.md#req-dstore-4-s6f2m4)
Specification cases tested: 2/2.

[`REQ-DVP-2-RG8QR3` (Reducer reads event-synchronized windows)](../specification/disputes/dispute-processing.md#req-dvp-2-rg8qr3)
Specification cases tested: 1/3. Untested: T1.P1, T1.P11.

[`REQ-DVP-3-CFFAW1` (Incorrect reductions are challenged in time)](../specification/disputes/dispute-processing.md#req-dvp-3-cffaw1)
Specification cases tested: 0/1.

[`REQ-ENFADM-1-V926CA` (Self-submission with pinned state)](../specification/enforcement/admission-and-funds.md#req-enfadm-1-v926ca)
Specification cases tested: 11/12. Untested: T1.P2.

[`REQ-ENFADM-2-K6K9SP` (Membership-split correctness)](../specification/enforcement/admission-and-funds.md#req-enfadm-2-k6k9sp)
Specification cases tested: 6/7. Untested: T1.P5.

[`REQ-ENFADM-3-6A3BEB` (Custody through the adapter only)](../specification/enforcement/admission-and-funds.md#req-enfadm-3-6a3beb)
Specification cases tested: 5/5.

[`REQ-ENFADM-4-2NN96F` (Opening terms expire at their deadline)](../specification/enforcement/admission-and-funds.md#req-enfadm-4-2nn96f)
Specification cases tested: 4/4.

[`REQ-ENFADM-5-4BC624` (Open, join and top-up refuse the zero address as a participant)](../specification/enforcement/admission-and-funds.md#req-enfadm-5-4bc624)
Specification cases tested: 6/6.

[`REQ-ENFADM-6-3XP7ZE` (Who can open a channel ID)](../specification/enforcement/admission-and-funds.md#req-enfadm-6-3xp7ze)
Specification cases tested: 6/6.

[`REQ-ENFDIS-1-8CSA6B` (Window bookkeeping integrity)](../specification/enforcement/dispute-window.md#req-enfdis-1-8csa6b)
Specification cases tested: 8/11. Untested: T1.P1, T1.P2, T1.P7.

[`REQ-ENFDIS-2-VV9FPR` (Bounded participation)](../specification/enforcement/dispute-window.md#req-enfdis-2-vv9fpr)
Specification cases tested: 5/7. Untested: T1.P2, T1.P3.

[`REQ-ENFDIS-3-04V0Y9` (Dispute-window deadline event)](../specification/enforcement/dispute-window.md#req-enfdis-3-04v0y9)
Specification cases tested: 8/8.

[`REQ-ENFFP-1-BREACW` (Symmetric stake on submission)](../specification/enforcement/fraud-slashing.md#req-enffp-1-breacw)
Specification cases tested: 2/4. Untested: T1.P2, T1.P4.

[`REQ-ENFFP-2-JXMYNB` (Proof-type completeness at the boundary)](../specification/enforcement/fraud-slashing.md#req-enffp-2-jxmynb)
Specification cases tested: 5/12. Untested: T1.P1, T1.P2, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9.

[`REQ-ENFPROOF-1-RH4WEM` (Single verification authority)](../specification/enforcement/proof-verification.md#req-enfproof-1-rh4wem)
Specification cases tested: 0/5.

[`REQ-ENFPROOF-2-YZDCXM` (Deduplicated threshold counting)](../specification/enforcement/proof-verification.md#req-enfproof-2-yzdcxm)
Specification cases tested: 3/6. Untested: T1.P2, T1.P3, T1.P4.

[`REQ-ENFPROOF-3-EEDR2Y` (Falsifying detail on failure)](../specification/enforcement/proof-verification.md#req-enfproof-3-eedr2y)
Specification cases tested: 0/5.

[`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)
Specification cases tested: 29/30. Untested: T1.P1.

[`REQ-ENFSM-2-G4HBKG` (Adapter confinement)](../specification/enforcement/execution-and-consumer.md#req-enfsm-2-g4hbkg)
Specification cases tested: 4/7. Untested: T1.P2, T1.P3, T1.P4.

[`REQ-ENFSM-3-JZK0FB` (Genesis derivation)](../specification/enforcement/execution-and-consumer.md#req-enfsm-3-jzk0fb)
Specification cases tested: 2/4. Untested: T1.P1, T1.P2.

[`REQ-ENFSNAP-1-FYN3BW` (Coupled adoption and outbound processing)](../specification/enforcement/snapshot-adoption.md#req-enfsnap-1-fyn3bw)
Specification cases tested: 2/7. Untested: T1.P2, T1.P3, T1.P4, T1.P5, T1.P6.

[`REQ-ENFSNAP-2-MGRCY8` (Batch-split invariance)](../specification/enforcement/snapshot-adoption.md#req-enfsnap-2-mgrcy8)
Specification cases tested: 0/3.

[`REQ-ENFSNAP-3-VD9T8A` (Inbound-consumption gate)](../specification/enforcement/snapshot-adoption.md#req-enfsnap-3-vd9t8a)
Specification cases tested: 5/5.

[`REQ-ENFSNAP-4-ESP98F` (Disputed-fork advance rule)](../specification/enforcement/snapshot-adoption.md#req-enfsnap-4-esp98f)
Specification cases tested: 9/9.

[`REQ-ENFSNAP-5-WY8M4P` (Close-out of a channel's residual)](../specification/enforcement/snapshot-adoption.md#req-enfsnap-5-wy8m4p)
Specification cases tested: 10/11. Untested: T1.P10.

[`REQ-ENFSNAP-6-6DZKKE` (Dispute-data cleanup on a same-fork advance)](../specification/enforcement/snapshot-adoption.md#req-enfsnap-6-6dzkke)
Specification cases tested: 4/4.

[`REQ-FIN-1-SP669G` (Participants MUST NOT be required to wait for explicit threshold finality…)](../specification/protocol-model/finality.md#req-fin-1-sp669g)
Specification cases tested: 0/2.

[`REQ-FIN-3-9P9J4Q` (A signature on block B is also an indirect vote for every ancestor of B on the…)](../specification/protocol-model/finality.md#req-fin-3-9p9j4q)
Specification cases tested: 0/3.

[`REQ-FIN-4-ZFDDS6` (Consequently, in a channel with N participants, N consecutive blocks authored…)](../specification/protocol-model/finality.md#req-fin-4-zfdds6)
Specification cases tested: 0/2.

[`REQ-FIN-5-DH29VZ` (Block authoring is deterministic)](../specification/protocol-model/finality.md#req-fin-5-dh29vz)
Specification cases tested: 1/6. Untested: T1.P1, T1.P3, T1.P10, T1.P11, T1.P12.

[`REQ-FIN-6-YZWJX2` (Recommended leader-election policy is round-robin as a function of channel state)](../specification/protocol-model/finality.md#req-fin-6-yzwjx2)
Specification cases tested: 2/3. Untested: T1.P6.

[`REQ-FIN-7-RTZWQZ` (The threshold is unanimous over the _relevant participant set_)](../specification/protocol-model/finality.md#req-fin-7-rtzwqz)
Specification cases tested: 5/8. Untested: T1.P1, T1.P3, T1.P7.

[`REQ-FP-1-9PD823` (Fraud-proof enforcement is separate from the dispute game)](../specification/disputes/fraud-proofs.md#req-fp-1-9pd823)
Specification cases tested: 1/12. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11.

[`REQ-FP-2-CH4DA1` (Every block fraud-proof handler is sound)](../specification/disputes/fraud-proofs.md#req-fp-2-ch4da1)
Specification cases tested: 0/22.

[`REQ-FP-3-2AJAZ7` (Slashes are recorded only by objective adjudication outcomes)](../specification/disputes/fraud-proofs.md#req-fp-3-2ajaz7)
Specification cases tested: 3/24. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11, T1.P12, T1.P13, T1.P14, T1.P15, T1.P16, T1.P17, T1.P18, T1.P19, T1.P20, T1.P21.

[`REQ-FP-4-WHKBXP` (A recorded slash disqualifies the participant from dispute participation and…)](../specification/disputes/fraud-proofs.md#req-fp-4-whkbxp)
Specification cases tested: 0/17.

[`REQ-FP-5-ZXW0J5` (A dispute may list any subset of recorded slashes)](../specification/disputes/fraud-proofs.md#req-fp-5-zxw0j5)
Specification cases tested: 2/17. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11, T1.P12, T1.P13, T1.P14, T1.P15.

[`REQ-FP-6-TS1QAV` (An invalid fraud-proof submission slashes its submitter when the submitter is…)](../specification/disputes/fraud-proofs.md#req-fp-6-ts1qav)
Specification cases tested: 0/11.

[`REQ-FP-7-4DD0D7` (A valid dispute fraud proof applied before the kill-period end marks the…)](../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7)
Specification cases tested: 208/235. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11, T1.P12, T1.P13, T1.P14, T1.P15, T1.P16, T1.P17, T1.P18, T1.P19, T1.P20, T1.P21, T3.P51, T3.P55, T3.P100, T10.P5, T12.P6, T12.P7.

[`REQ-FP-9-QG4PW5` (The fraud-proof taxonomy MUST NOT be treated as complete)](../specification/disputes/fraud-proofs.md#req-fp-9-qg4pw5)
Specification cases tested: 0/9.

[`REQ-FP-10-Z3V0SY` (A conflicting-histories proof slashes exactly the participants who support both…)](../specification/disputes/fraud-proofs.md#req-fp-10-z3v0sy)
Specification cases tested: 9/10. Untested: T1.P1.

[`REQ-FP-11-DS17KY` (A dispute whose posted auditing data carries a finalized state other than the…)](../specification/disputes/fraud-proofs.md#req-fp-11-ds17ky)
Specification cases tested: 6/16. Untested: T1.P1, T1.P4, T1.P5, T1.P6, T1.P8, T1.P9, T1.P11, T1.P12, T1.P15, T1.P16.

[`REQ-GOSSIP-1-HTK3NX` (Thin attributed ingress)](../specification/peer-communication/block-gossip.md#req-gossip-1-htk3nx)
Specification cases tested: 0/4.

[`REQ-GOSSIP-2-9PMMNH` (Verdict-mapped consequences)](../specification/peer-communication/block-gossip.md#req-gossip-2-9pmmnh)
Specification cases tested: 6/12. Untested: T1.P1, T1.P2, T1.P3, T1.P5, T1.P6, T1.P7.

[`REQ-GOSSIP-3-HQZNQX` (Re-broadcast on growth)](../specification/peer-communication/block-gossip.md#req-gossip-3-hqznqx)
Specification cases tested: 9/11. Untested: T1.P2, T1.P3.

[`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)
Specification cases tested: 35/41. Untested: T1.P30, T1.P36, T1.P37, T1.P54, T1.P58, T1.P59.

[`REQ-GOSSIP-5-2EQ7P6` (Live gossip waits for the initial sync)](../specification/peer-communication/block-gossip.md#req-gossip-5-2eq7p6)
Specification cases tested: 5/5.

[`REQ-GOSSIP-6-79B0PE` (Block size limit)](../specification/peer-communication/block-gossip.md#req-gossip-6-79b0pe)
Specification cases tested: 3/3.

[`REQ-ID-1-3Q2KB9` (Recoverable signatures over canonical targets)](../specification/protocol-model/identity.md#req-id-1-3q2kb9)
Specification cases tested: 0/9.

[`REQ-ID-2-F3Y8J4` (Normalized identity comparison)](../specification/protocol-model/identity.md#req-id-2-f3y8j4)
Specification cases tested: 0/7.

[`REQ-ID-3-KR0BE3` (Confined signing authority)](../specification/protocol-model/identity.md#req-id-3-kr0be3)
Specification cases tested: 2/8. Untested: T1.P1, T1.P2, T1.P3, T1.P5, T1.P7, T1.P8.

[`REQ-ID-4-BNEKCM` (Domain-separated signing forms)](../specification/protocol-model/identity.md#req-id-4-bnekcm)
Specification cases tested: 0/7.

[`REQ-ID-5-GW1ZEY` (One signature per signer per message)](../specification/protocol-model/identity.md#req-id-5-gw1zey)
Specification cases tested: 19/19.

[`REQ-IFD-2-13862Z` (Acknowledge only verified disputes)](../specification/peer-communication/dispute-acknowledgment.md#req-ifd-2-13862z)
Specification cases tested: 0/1.

[`REQ-IX-1-WTJ0D1` (Peer block ingress)](../specification/interactions.md#req-ix-1-wtj0d1)
Specification cases tested: 0/6.

[`REQ-IX-2-2PY2EF` (Deterministic execution and commitment)](../specification/interactions.md#req-ix-2-2py2ef)
Specification cases tested: 0/3.

[`REQ-IX-3-H8WCVY` (Inbound inclusion and join flow)](../specification/interactions.md#req-ix-3-h8wcvy)
Specification cases tested: 0/7.

[`REQ-IX-4-BB35GC`](../specification/disputes/README.md#req-ix-4-bb35gc)
Specification cases tested: 0/4.

[`REQ-IX-5-6XHJJB` (On-chain adjudication)](../specification/interactions.md#req-ix-5-6xhjjb)
Specification cases tested: 0/6.

[`REQ-IX-6-A4Y7KB` (Snapshot adoption and outbound processing)](../specification/interactions.md#req-ix-6-a4y7kb)
Specification cases tested: 0/8.

[`REQ-IX-7-A004VZ` (Chain observation)](../specification/interactions.md#req-ix-7-a004vz)
Specification cases tested: 0/6.

[`REQ-IX-8-FY54AV` (Execution equivalence)](../specification/interactions.md#req-ix-8-fy54av)
Specification cases tested: 0/4.

[`REQ-IX-9-AV56NR` (Storage fidelity)](../specification/interactions.md#req-ix-9-av56nr)
Specification cases tested: 0/7.

[`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp)
Specification cases tested: 35/36. Untested: T1.P4.

[`REQ-JOINSIG-2-RR2G4Q` (All-or-nothing unanimity)](../specification/peer-communication/join-authorization.md#req-joinsig-2-rr2g4q)
Specification cases tested: 9/9.

[`REQ-JOINSIG-3-VAGFVD` (Refusal is penalty-free)](../specification/peer-communication/join-authorization.md#req-joinsig-3-vagfvd)
Specification cases tested: 6/6.

[`REQ-JOINSIG-4-3NBKHK` (Full-channel join)](../specification/peer-communication/join-authorization.md#req-joinsig-4-3nbkhk)
Specification cases tested: 7/7.

[`REQ-LC-1-JT5PKT` (Reads at the latest block, or at the number of the block they would read, are…)](../specification/runtime/light-client.md#req-lc-1-jt5pkt)
Specification cases tested: 32/34. Untested: T1.P4, T1.P16.

[`REQ-LC-3-W7RRHM` (A failed read falls back to the endpoint and is made known)](../specification/runtime/light-client.md#req-lc-3-w7rrhm)
Specification cases tested: 4/4.

[`REQ-LC-4-E29Y46` (The light client is on when the endpoint serves it)](../specification/runtime/light-client.md#req-lc-4-e29y46)
Specification cases tested: 7/7.

[`REQ-LC-5-MM0BM9` (A followed channel is subscribed on every connection)](../specification/runtime/light-client.md#req-lc-5-mm0bm9)
Specification cases tested: 10/10.

[`REQ-LC-7-W8WDN3` (A refused or ended subscription syncs again and is made known)](../specification/runtime/light-client.md#req-lc-7-w8wdn3)
Specification cases tested: 5/5.

[`REQ-LC-8-BBYC51` (A participant follows the channel it has selected)](../specification/runtime/light-client.md#req-lc-8-bbyc51)
Specification cases tested: 11/11.

[`REQ-LC-9-KWXV43` (A read takes from the pushed partitions what they prove at its block)](../specification/runtime/light-client.md#req-lc-9-kwxv43)
Specification cases tested: 14/14.

[`REQ-LC-10-YCP80W` (The stages of each accepted pushed block are kept)](../specification/runtime/light-client.md#req-lc-10-ycp80w)
Specification cases tested: 2/2.

[`REQ-LC-11-MTCBF9` (With the reads compared, each answer is checked against the endpoint's at its…)](../specification/runtime/light-client.md#req-lc-11-mtcbf9)
Specification cases tested: 13/13.

[`REQ-LC-12-VPAAP0` (Keys a read had proven are kept current on the subscription of the contract…)](../specification/runtime/light-client.md#req-lc-12-vpaap0)
Specification cases tested: 26/26.

[`REQ-LC-13-A4P3HJ` (The light client runs in a root of its own, one per participant, in the thread…)](../specification/runtime/light-client.md#req-lc-13-a4p3hj)
Specification cases tested: 14/14.

[`REQ-LC-14-A1TXP1` (What the chain access tells the root is taken in the order it was told)](../specification/runtime/light-client.md#req-lc-14-a1txp1)
Specification cases tested: 8/8.

[`REQ-LC-15-X13XBD` (A root that ends is made known, reads fall back, and the next read starts a new…)](../specification/runtime/light-client.md#req-lc-15-x13xbd)
Specification cases tested: 5/5.

[`REQ-LC-16-SH35JZ` (Plain reads do not wait for a call, and do not move its block)](../specification/runtime/light-client.md#req-lc-16-sh35jz)
Specification cases tested: 2/2.

[`REQ-LC-17-A7Y32V` (The application's precompiles run locally)](../specification/runtime/light-client.md#req-lc-17-a7y32v)
Specification cases tested: 19/19.

[`REQ-LC-18-STFFP5` (With the reads compared, each gas estimate is simulated from proven state and…)](../specification/runtime/light-client.md#req-lc-18-stffp5)
Specification cases tested: 14/14.

[`REQ-LC-19-40H4CC` (Each simulated gas estimate also runs with the chain's own prices and is kept…)](../specification/runtime/light-client.md#req-lc-19-40h4cc)
Specification cases tested: 48/48.

[`REQ-LC-20-D5P9W5` (A gas estimate is answered from the simulation at the chain's prices)](../specification/runtime/light-client.md#req-lc-20-d5p9w5)
Specification cases tested: 16/16.

[`REQ-LC-21-6C48MG` (A call with a gas limit, with value, or that fails without reverting is…)](../specification/runtime/light-client.md#req-lc-21-6c48mg)
Specification cases tested: 24/24.

[`REQ-LC-22-794TN8` (BLOCKHASH answers as the chain does, from the hashes its state proves)](../specification/runtime/light-client.md#req-lc-22-794tn8)
Specification cases tested: 11/11.

[`REQ-LC-23-SBA62Q` (What the chain access answers from proven state and what goes to the endpoint…)](../specification/runtime/light-client.md#req-lc-23-sba62q)
Specification cases tested: 9/9.

[`REQ-LIF-1-A5BN02` (The best-case complete lifecycle needs at least two base-layer transactions)](../specification/settlement/lifecycle.md#req-lif-1-a5bn02)
Specification cases tested: 2/13. Untested: T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P8, T1.P9, T1.P10, T1.P11, T1.P12, T1.P13.

[`REQ-LIF-2-Z3Z9Y3` (Exactly two paths lead to a state that can update the on-chain snapshot and…)](../specification/settlement/lifecycle.md#req-lif-2-z3z9y3)
Specification cases tested: 1/16. Untested: T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11, T1.P12, T1.P13, T1.P14, T1.P15, T1.P16.

[`REQ-LIF-3-PDRTPY` (A normal state transition MAY produce an outbound message)](../specification/settlement/lifecycle.md#req-lif-3-pdrtpy)
Specification cases tested: 0/8.

[`REQ-LIF-4-SW8GVY` (Every initiated dispute runs through the dispute game and produces a canonical…)](../specification/settlement/lifecycle.md#req-lif-4-sw8gvy)
Specification cases tested: 0/12.

[`REQ-LIF-6-VG861M` (Four protocol windows are configured on the manager at deployment and mirrored…)](../specification/settlement/lifecycle.md#req-lif-6-vg861m)
Specification cases tested: 0/6.

[`REQ-LIF-7-0XZBDM` (A committed dispute suspends the processing of received blocks on the disputed…)](../specification/settlement/lifecycle.md#req-lif-7-0xzbdm)
Specification cases tested: 5/6. Untested: T1.P2.

[`REQ-LIF-8-2HDG3A` (Enumerable open-channel lifecycle)](../specification/settlement/lifecycle.md#req-lif-8-2hdg3a)
Specification cases tested: 14/14.

[`REQ-LIF-10-QR8NQ9` (Terminal runtime departure)](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9)
Specification cases tested: 45/47. Untested: T1.P49, T1.P52.

[`REQ-LIF-11-KEEN0N` (Open records the agreed commitment)](../specification/settlement/lifecycle.md#req-lif-11-keen0n)
Specification cases tested: 7/7.

[`REQ-LIF-12-TSXRBG` (Observers install the agreed genesis)](../specification/settlement/lifecycle.md#req-lif-12-tsxrbg)
Specification cases tested: 8/8.

[`REQ-LIF-13-0MH9JW` (A clean close leaves no channel state)](../specification/settlement/lifecycle.md#req-lif-13-0mh9jw)
Specification cases tested: 7/7.

[`REQ-LIF-14-A6EXF8` (Automatic snapshot posting)](../specification/settlement/lifecycle.md#req-lif-14-a6exf8)
Specification cases tested: 4/5. Untested: T1.P5.

[`REQ-LIF-16-ZKTNG8` (Automatic cleanup of a reduced fork)](../specification/settlement/lifecycle.md#req-lif-16-zktng8)
Specification cases tested: 1/3. Untested: T1.P1, T1.P2.

[`REQ-LIF-17-9A230C` (Following chain snapshots)](../specification/settlement/lifecycle.md#req-lif-17-9a230c)
Specification cases tested: 8/10. Untested: T1.P1, T1.P7.

[`REQ-LIF-18-RXK98D` (Membership follows accepted blocks)](../specification/settlement/lifecycle.md#req-lif-18-rxk98d)
Specification cases tested: 3/4. Untested: T1.P3.

[`REQ-LOBBY-1-PZTPKD` (Caller-owned rendezvous)](../specification/peer-communication/lobby-matching.md#req-lobby-1-pztpkd)
Specification cases tested: 4/4.

[`REQ-LOBBY-2-TSWRV6` (Authenticated admission)](../specification/peer-communication/lobby-matching.md#req-lobby-2-tswrv6)
Specification cases tested: 7/7.

[`REQ-LOBBY-3-Q9WY40` (Convergent roles)](../specification/peer-communication/lobby-matching.md#req-lobby-3-q9wy40)
Specification cases tested: 5/5.

[`REQ-LOBBY-4-E0TARV` (Atomic selection)](../specification/peer-communication/lobby-matching.md#req-lobby-4-e0tarv)
Specification cases tested: 4/4.

[`REQ-LOBBY-5-VTRX8C` (Mutual commitment)](../specification/peer-communication/lobby-matching.md#req-lobby-5-vtrx8c)
Specification cases tested: 4/4.

[`REQ-LOBBY-6-QSZEXP` (Lease-safe role timing)](../specification/peer-communication/lobby-matching.md#req-lobby-6-qszexp)
Specification cases tested: 5/5.

[`REQ-LOBBY-7-BXQ1QA` (Symmetric timeout consequence)](../specification/peer-communication/lobby-matching.md#req-lobby-7-bxq1qa)
Specification cases tested: 8/8.

[`REQ-LOBBY-8-31BE0F` (Profile-loss recovery)](../specification/peer-communication/lobby-matching.md#req-lobby-8-31be0f)
Specification cases tested: 6/6.

[`REQ-LOBBY-9-N894C0` (Bounded inactive ingress and cleanup)](../specification/peer-communication/lobby-matching.md#req-lobby-9-n894c0)
Specification cases tested: 31/32. Untested: T1.P12.

[`REQ-LOG-1-H2VQ8X` (Logging cleanup preserves surviving owners)](../specification/runtime/log-collection.md#req-log-1-h2vq8x)
Specification cases tested: 7/11. Untested: T1.P1, T1.P2, T1.P3, T1.P4.

[`REQ-LOG-2-N6BJ3D` (The caller receives its local upload outcome)](../specification/runtime/log-collection.md#req-log-2-n6bj3d)
Specification cases tested: 4/5. Untested: T1.P3.

[`REQ-LOG-3-T9FM2K` (Writing a log line does not disturb the session)](../specification/runtime/log-collection.md#req-log-3-t9fm2k)
Specification cases tested: 2/4. Untested: T1.P3, T1.P4.

[`REQ-LOG-4-W5XR7Q` (Every line says where it came from)](../specification/runtime/log-collection.md#req-log-4-w5xr7q)
Specification cases tested: 5/7. Untested: T1.P4, T1.P5.

[`REQ-LOG-5-ST6S0G` (Sending twice does not store twice)](../specification/runtime/log-collection.md#req-log-5-st6s0g)
Specification cases tested: 3/4. Untested: T1.P1.

[`REQ-LOG-6-Q8KY4N` (One run's logs never overwrite another's)](../specification/runtime/log-collection.md#req-log-6-q8ky4n)
Specification cases tested: 3/4. Untested: T1.P1.

[`REQ-LOG-7-M2RC5W` (Nothing unpacks without a limit)](../specification/runtime/log-collection.md#req-log-7-m2rc5w)
Specification cases tested: 10/10.

[`REQ-LOG-8-B7VN3J` (Works wherever the runtime works)](../specification/runtime/log-collection.md#req-log-8-b7vn3j)
Specification cases tested: 4/6. Untested: T1.P2, T1.P6.

[`REQ-LOG-9-V6SMAC` (An application report records its reason)](../specification/runtime/log-collection.md#req-log-9-v6smac)
Specification cases tested: 0/4.

[`REQ-LOG-10-69CTN1` (A thread that is ending waits only for its own logs)](../specification/runtime/log-collection.md#req-log-10-69ctn1)
Specification cases tested: 4/7. Untested: T1.P1, T1.P2, T1.P3.

[`REQ-LOG-11-F5TJQC` (An aborting runtime uploads its logs before it disposes)](../specification/runtime/log-collection.md#req-log-11-f5tjqc)
Specification cases tested: 15/18. Untested: T1.P11, T1.P16, T1.P17.

[`REQ-MIRROR-1-XCY9CB` (Constrained equivalence)](../specification/enforcement/local-mirror.md#req-mirror-1-xcy9cb)
Specification cases tested: 1/10. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T2.P2.

[`REQ-MIRROR-4-YFM94G` (Local evaluation is funded and fails loudly)](../specification/enforcement/local-mirror.md#req-mirror-4-yfm94g)
Specification cases tested: 2/3. Untested: T1.P8.

[`REQ-MIRROR-6-0WSB4V` (Replicated channel state is read from the chain, proven when the light client…)](../specification/enforcement/local-mirror.md#req-mirror-6-0wsb4v)
Specification cases tested: 35/35.

[`REQ-MIRROR-7-W4ADP7` (Only an answer decides a chain read)](../specification/enforcement/local-mirror.md#req-mirror-7-w4adp7)
Specification cases tested: 43/44. Untested: T1.P55.

[`REQ-MSG-1-AY3A77` (Snapshots MUST commit both stream tips + totals)](../specification/settlement/cross-layer-messages.md#req-msg-1-ay3a77)
Specification cases tested: 0/12.

[`REQ-MSG-2-7YAD1A` (A dispute's claimed inbound tip MUST be an ancestor of the chain tip with…)](../specification/settlement/cross-layer-messages.md#req-msg-2-7yad1a)
Specification cases tested: 0/12.

[`REQ-MSG-3-YY569F` (Packaged inbound blocks MUST chain from the previous snapshot tip and exist…)](../specification/settlement/cross-layer-messages.md#req-msg-3-yy569f)
Specification cases tested: 1/13. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11, T1.P12.

[`REQ-MSG-4-SC1FEX` (Outbound processing MUST verify the linked range and skip the processed prefix…)](../specification/settlement/cross-layer-messages.md#req-msg-4-sc1fex)
Specification cases tested: 0/8.

[`REQ-MSG-5-5XB7DB` (Catch-up MUST be batchable into smaller ranges with identical results)](../specification/settlement/cross-layer-messages.md#req-msg-5-5xb7db)
Specification cases tested: 0/6.

[`REQ-MSG-6-MZNQAM` (Snapshot advance MUST require finality or finalized reduction + expired…)](../specification/settlement/cross-layer-messages.md#req-msg-6-mznqam)
Specification cases tested: 0/12.

[`REQ-MSG-7-Q40Q3R` (Same-fork advance MUST consume all pending inbound messages)](../specification/settlement/cross-layer-messages.md#req-msg-7-q40q3r)
Specification cases tested: 0/8.

[`REQ-MSG-8-N1ECJ5` (Exits MUST be withdrawable only through snapshot advance)](../specification/settlement/cross-layer-messages.md#req-msg-8-n1ecj5)
Specification cases tested: 0/13.

[`REQ-MSG-9-BFN9P5` (Spectating MUST be fail-closed)](../specification/settlement/cross-layer-messages.md#req-msg-9-bfn9p5)
Specification cases tested: 4/6. Untested: T1.P5, T1.P6.

[`REQ-MSG-10-7JS45Q` (Joining MUST carry the joiner's signature plus the full threshold set's…)](../specification/settlement/cross-layer-messages.md#req-msg-10-7js45q)
Specification cases tested: 4/23. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11, T1.P12, T1.P13, T1.P14, T1.P15, T1.P16, T1.P17, T1.P18, T1.P19.

[`REQ-MSG-11-VS3ZGC` (A deposited-but-unincluded joiner MUST be able to force inclusion via the…)](../specification/settlement/cross-layer-messages.md#req-msg-11-vs3zgc)
Specification cases tested: 4/20. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11, T1.P12, T1.P13, T1.P14, T1.P15, T1.P16.

[`REQ-MSG-12-1RRB0W` (Anyone MUST be able to verify the balance invariant trustlessly for a claimed…)](../specification/settlement/cross-layer-messages.md#req-msg-12-1rrb0w)
Specification cases tested: 0/13.

[`REQ-MSGSTORE-1-6ME9D7` (Content-addressed store with tip tracking)](../specification/storage/message-blocks.md#req-msgstore-1-6me9d7)
Specification cases tested: 17/20. Untested: T1.P3, T2.P7, T2.P8.

[`REQ-MSGSTORE-2-8RDXPZ` (Linked backward range reads)](../specification/storage/message-blocks.md#req-msgstore-2-8rdxpz)
Specification cases tested: 8/9. Untested: T1.P6.

[`REQ-NEG-1-RTKPT1` (Deterministic proposer and submitter)](../specification/peer-communication/channel-negotiation.md#req-neg-1-rtkpt1)
Specification cases tested: 3/7. Untested: T1.P1, T1.P2, T1.P3, T1.P5.

[`REQ-NEG-2-ED48TZ` (Chain-observed completion)](../specification/peer-communication/channel-negotiation.md#req-neg-2-ed48tz)
Specification cases tested: 6/11. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P10.

[`REQ-NEG-4-ZQ0985` (Committed-attempt admission and recovery)](../specification/peer-communication/channel-negotiation.md#req-neg-4-zq0985)
Specification cases tested: 38/39. Untested: T1.P6.

[`REQ-QSTORE-1-PS769J`](../specification/peer-communication/block-gossip.md#req-qstore-1-ps769j)
Specification cases tested: 6/6.

[`REQ-QSTORE-2-VYWJAQ` (Independent source allowances)](../specification/storage/queue.md#req-qstore-2-vywjaq)
Specification cases tested: 24/24.

[`REQ-QSTORE-3-DEKYG6` (Queue scheduling)](../specification/storage/queue.md#req-qstore-3-dekyg6)
Specification cases tested: 5/5.

[`REQ-RMSTORE-1-BWKVBG` (Monotone observation progress)](../specification/storage/progress-markers.md#req-rmstore-1-bwkvbg)
Specification cases tested: 2/5. Untested: T1.P1, T1.P4, T1.P5.

[`REQ-RMSTORE-2-Y2T1PG` (Explicit intent lifecycle)](../specification/storage/progress-markers.md#req-rmstore-2-y2t1pg)
Specification cases tested: 1/7. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P8, T1.P9.

[`REQ-RPC-1-FF89Z0` (Typed wire contract)](../specification/peer-communication/rpc.md#req-rpc-1-ff89z0)
Specification cases tested: 9/11. Untested: T1.P6, T1.P11.

[`REQ-RPC-2-SZDTTM` (Request lifecycle)](../specification/peer-communication/rpc.md#req-rpc-2-szdttm)
Specification cases tested: 15/21. Untested: T1.P8, T1.P9, T1.P11, T1.P14, T1.P16, T1.P18.

[`REQ-RPC-3-ZM9WR5` (Service authorization)](../specification/peer-communication/rpc.md#req-rpc-3-zm9wr5)
Specification cases tested: 1/6. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P6.

[`REQ-RPC-4-9VX0B9` (Replay and concurrency)](../specification/peer-communication/rpc.md#req-rpc-4-9vx0b9)
Specification cases tested: 7/8. Untested: T1.P4.

[`REQ-RPC-5-CV1R1Y` (Resource bounds)](../specification/peer-communication/rpc.md#req-rpc-5-cv1r1y)
Specification cases tested: 3/11. Untested: T1.P3, T1.P4, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11.

[`REQ-RPC-6-E60S4J` (Ordered ingress verification)](../specification/peer-communication/rpc.md#req-rpc-6-e60s4j)
Specification cases tested: 12/12.

[`REQ-RPC-7-9CBSHK` (Guard semantics)](../specification/peer-communication/rpc.md#req-rpc-7-9cbshk)
Specification cases tested: 12/12.

[`REQ-RPC-8-44XECF` (Compatibility before protected calls)](../specification/peer-communication/rpc.md#req-rpc-8-44xecf)
Specification cases tested: 0/3.

[`REQ-RPC-9-8FFE6S` (Application host root)](../specification/peer-communication/rpc.md#req-rpc-9-8ffe6s)
Specification cases tested: 18/18.

[`REQ-RUN-2-GBCZ5B` (No shared mutable memory across contexts)](../specification/runtime/execution.md#req-run-2-gbcz5b)
Specification cases tested: 0/1.

[`REQ-RUN-13-27YE2T` (Isolated placement is the default)](../specification/runtime/execution.md#req-run-13-27ye2t)
Specification cases tested: 1/2. Untested: T1.P1.

[`REQ-RUN-14-YAHYR4` (Mid-range mobile browser envelope)](../specification/runtime/execution.md#req-run-14-yahyr4)
Specification cases tested: 0/1.

[`REQ-RUNTIME-1-RSM6MZ` (Transfer-safe boundary)](../specification/runtime/execution.md#req-runtime-1-rsm6mz)
Specification cases tested: 5/12. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7.

[`REQ-RUNTIME-2-KBXKTG` (Ownership and ordering)](../specification/runtime/execution.md#req-runtime-2-kbxktg)
Specification cases tested: 1/5. Untested: T1.P2, T1.P3, T1.P4, T1.P5.

[`REQ-RUNTIME-3-VQXW59` (Lifecycle convergence)](../specification/runtime/execution.md#req-runtime-3-vqxw59)
Specification cases tested: 103/107. Untested: T1.P2, T1.P3, T1.P4, T1.P6.

[`REQ-RUNTIME-4-B0N70Y` (Platform equivalence)](../specification/runtime/execution.md#req-runtime-4-b0n70y)
Specification cases tested: 2/6. Untested: T1.P1, T1.P2, T1.P3, T1.P4.

[`REQ-RUNTIME-5-WJ1XKK` (Required host environments: browser and Node)](../specification/runtime/execution.md#req-runtime-5-wj1xkk)
Specification cases tested: 0/17.

[`REQ-RUNTIME-6-6F4SSM` (Cross-context clock equivalence)](../specification/runtime/execution.md#req-runtime-6-6f4ssm)
Specification cases tested: 4/4.

[`REQ-RUNTIME-7-A2VAR0` (Bounded isolated-context teardown)](../specification/runtime/execution.md#req-runtime-7-a2var0)
Specification cases tested: 13/13.

[`REQ-RUNTIME-8-M3ENFM` (An isolated context's failure names its cause)](../specification/runtime/execution.md#req-runtime-8-m3enfm)
Specification cases tested: 9/9.

[`REQ-RUNTIME-9-P5VPT5` (An uncaught non-error failure is reported as one error)](../specification/runtime/execution.md#req-runtime-9-p5vpt5)
Specification cases tested: 5/5.

[`REQ-SDK-ARCH-1-RB8R22` (Explicit ownership)](../specification/runtime/sdk.md#req-sdk-arch-1-rb8r22)
Specification cases tested: 5/14. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P11, T1.P12, T1.P13.

[`REQ-SDK-ARCH-2-QBZAT8` (Ordered lifecycle)](../specification/runtime/sdk.md#req-sdk-arch-2-qbzat8)
Specification cases tested: 2/5. Untested: T1.P1, T1.P2, T1.P4.

[`REQ-SDK-ARCH-3-WHTDWX` (Event fidelity)](../specification/runtime/sdk.md#req-sdk-arch-3-whtdwx)
Specification cases tested: 4/11. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7.

[`REQ-SDK-ARCH-4-GTN7QN` (Execution isolation)](../specification/runtime/sdk.md#req-sdk-arch-4-gtn7qn)
Specification cases tested: 0/5.

[`REQ-SDK-ARCH-5-AAM7YK` (Chain submissions survive concurrent inclusion)](../specification/runtime/sdk.md#req-sdk-arch-5-aam7yk)
Specification cases tested: 7/7.

[`REQ-SDK-ARCH-6-8DE4ER` (Chain spending is observable)](../specification/runtime/sdk.md#req-sdk-arch-6-8de4er)
Specification cases tested: 8/10. Untested: T1.P1, T1.P5.

[`REQ-SDK-ARCH-7-H64K87` (Open connections are observable)](../specification/runtime/sdk.md#req-sdk-arch-7-h64k87)
Specification cases tested: 8/8.

[`REQ-SEC-1-SNS1GA` (Before this specification is finalized, a dedicated security review of the full…)](../audit/security-assessment.md#req-sec-1-sns1ga)
Specification cases tested: none planned.

[`REQ-SEC-2-XPGSC3` (The review MUST cover, at minimum, every surface below)](../audit/security-assessment.md#req-sec-2-xpgsc3)
Specification cases tested: none planned.

[`REQ-SEC-3-NPPJN5` (The review MUST separate objective slashable violations from non-Byzantine…)](../audit/security-assessment.md#req-sec-3-nppjn5)
Specification cases tested: none planned.

[`REQ-SEC-4-VF81QD` (For every identified gap, the review MUST classify the required response as…)](../audit/security-assessment.md#req-sec-4-vf81qd)
Specification cases tested: none planned.

[`REQ-SEC-5-1JPJ3C` (Before the P2P security model can be declared complete, a rate-limiting design…)](../audit/security-assessment.md#req-sec-5-1jpj3c)
Specification cases tested: none planned.

[`REQ-SM-1-Y72CKX` (Author = \_tx.header.participant, time = \_tx.header.timestamp)](../specification/protocol-model/state-machines.md#req-sm-1-y72ckx)
Specification cases tested: 0/21.

[`REQ-SM-2-PHCRFR` (Canonical, deterministic, lossless serialization)](../specification/protocol-model/state-machines.md#req-sm-2-phcrfr)
Specification cases tested: 0/9.

[`REQ-SM-3-88RFP2` (Mappings only with complete deterministic key enumeration)](../specification/protocol-model/state-machines.md#req-sm-3-88rfp2)
Specification cases tested: 0/10.

[`REQ-SM-4-Z32M0W` (Ordering/encoding/round-trip defined explicitly)](../specification/protocol-model/state-machines.md#req-sm-4-z32m0w)
Specification cases tested: 0/8.

[`REQ-SM-5-3GS7A7` (getNextToWrite authorizes the next block author)](../specification/protocol-model/state-machines.md#req-sm-5-3gs7a7)
Specification cases tested: 0/13.

[`REQ-SM-6-BJZVQ5` (Turn authorization enforced generically at the protocol layer)](../specification/protocol-model/state-machines.md#req-sm-6-bjzvq5)
Specification cases tested: 0/8.

[`REQ-SM-7-Y38NTY` (\_joinChannel handles admission and top-up)](../specification/protocol-model/state-machines.md#req-sm-7-y38nty)
Specification cases tested: 0/11.

[`REQ-SM-8-8CHSQ8` (A successful slash or removal MUST return and record exactly one corresponding…)](../specification/protocol-model/state-machines.md#req-sm-8-8chsq8)
Specification cases tested: 3/13. Untested: T1.P1, T1.P2, T1.P3, T1.P5, T1.P6, T1.P7, T1.P8, T1.P12, T1.P14, T1.P18.

[`REQ-SM-9-QK86SJ` (A conforming state machine MUST provide the complete interface above)](../specification/protocol-model/state-machines.md#req-sm-9-qk86sj)
Specification cases tested: 0/17.

[`REQ-SM-10-JD8TSF` (Slashing or removal of a participant absent from the state being transformed…)](../specification/protocol-model/state-machines.md#req-sm-10-jd8tsf)
Specification cases tested: 8/8.

[`REQ-SM-11-VVP01C` (Application-defined participant insertion)](../specification/protocol-model/state-machines.md#req-sm-11-vvp01c)
Specification cases tested: 18/18.

[`REQ-SM-12-J6QD9B` (Every chain-accepted inbound message MUST be processed successfully)](../specification/protocol-model/state-machines.md#req-sm-12-j6qd9b)
Specification cases tested: 1/7. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6.

[`REQ-SM-13-GMM7D1` (A block that leaves the serialized state unchanged MUST be an invalid state…)](../specification/protocol-model/state-machines.md#req-sm-13-gmm7d1)
Specification cases tested: 5/5.

[`REQ-SNAPSTORE-1-AJW0HJ` (Genesis index consistency)](../specification/storage/snapshots-and-states.md#req-snapstore-1-ajw0hj)
Specification cases tested: 1/3. Untested: T1.P2, T1.P3.

[`REQ-SNAPSTORE-2-Q7E6TQ` (Derived reads fail explicitly)](../specification/storage/snapshots-and-states.md#req-snapstore-2-q7e6tq)
Specification cases tested: 3/6. Untested: T1.P5, T1.P6, T1.P7.

[`REQ-SNAPSTORE-3-VR0VBM` (Genesis identity outlives genesis state)](../specification/storage/snapshots-and-states.md#req-snapstore-3-vr0vbm)
Specification cases tested: 0/3.

[`REQ-SP-1-9YABY1` (Every milestone starts with a final block)](../specification/disputes/state-proofs.md#req-sp-1-9yaby1)
Specification cases tested: 17/18. Untested: T2.P10.

[`REQ-SP-2-ST4JJ4` (Proofs connect the trusted start through required final membership hops to the…)](../specification/disputes/state-proofs.md#req-sp-2-st4jj4)
Specification cases tested: 0/2.

[`REQ-SP-3-SP1JG4` (A membership hop requires signatures from the union of the previous…)](../specification/disputes/state-proofs.md#req-sp-3-sp1jg4)
Specification cases tested: 21/23. Untested: T2.P21, T3.P1.

[`REQ-SP-4-NCSEX4` (Every fork has one deterministic genesis block at height zero)](../specification/disputes/state-proofs.md#req-sp-4-ncsex4)
Specification cases tested: 15/18. Untested: T2.P2, T2.P8, T2.P11.

[`REQ-SP-5-MTE4RV` (The last block of the last milestone commits the latest claimed state)](../specification/disputes/state-proofs.md#req-sp-5-mte4rv)
Specification cases tested: 0/2.

[`REQ-SP-7-70EMAT` (In the retained region, verification checks consecutive heights, hash links,…)](../specification/disputes/state-proofs.md#req-sp-7-70emat)
Specification cases tested: 27/30. Untested: T1.P4, T1.P9, T1.P15.

[`REQ-SP-8-FBJVPV` (Each peer maintains one minimal proof per fork while the fork progresses)](../specification/disputes/state-proofs.md#req-sp-8-fbjvpv)
Specification cases tested: 24/24.

[`REQ-SP-9-V7XH7J` (Both synchronization and dispute audit try the peer's latest finalized state,…)](../specification/disputes/state-proofs.md#req-sp-9-v7xh7j)
Specification cases tested: 67/71. Untested: T3.P7, T4.P5, T7.P3, T7.P9.

[`REQ-SP-10-JMVHTB` (A peer keeps the blocks of its maintained proof, the snapshots of the proof's…)](../specification/disputes/state-proofs.md#req-sp-10-jmvhtb)
Specification cases tested: 41/49. Untested: T1.P1, T1.P4, T1.P5, T1.P6, T5.P2, T5.P11, T5.P12, T5.P13.

[`REQ-SP-12-ZS12X3` (A valid new signature of a required signer merges into its retained block, also…)](../specification/disputes/state-proofs.md#req-sp-12-zs12x3)
Specification cases tested: 5/7. Untested: T1.P3, T1.P6.

[`REQ-SP-13-HDX4ZE` (A milestone holds at most 32 blocks, its first block included)](../specification/disputes/state-proofs.md#req-sp-13-hdx4ze)
Specification cases tested: 3/8. Untested: T1.P2, T1.P3, T1.P4, T1.P5, T1.P7.

[`REQ-SP-14-AECZR6` (The proof freezes when this peer stops signing on the fork to submit its own…)](../specification/disputes/state-proofs.md#req-sp-14-aeczr6)
Specification cases tested: 4/6. Untested: T1.P5, T1.P6.

[`REQ-SP-15-MZCRY7` (A newer same-fork chain anchor becomes the start of the maintained proof, also…)](../specification/disputes/state-proofs.md#req-sp-15-mzcry7)
Specification cases tested: 4/6. Untested: T1.P1, T1.P5.

[`REQ-SPC-3-AZBKR1` ("Still syncing" answer)](../specification/peer-communication/synchronization.md#req-spc-3-azbkr1)
Specification cases tested: 11/12. Untested: T1.P1.

[`REQ-SPC-4-Y33NQX` (Independent requests)](../specification/peer-communication/synchronization.md#req-spc-4-y33nqx)
Specification cases tested: 5/5.

[`REQ-STOR-1-D4XE73` (Complete durable set)](../specification/storage/durability.md#req-stor-1-d4xe73)
Specification cases tested: 0/4.

[`REQ-STOR-2-TARP8S` (Commit-aligned durability)](../specification/storage/durability.md#req-stor-2-tarp8s)
Specification cases tested: 0/19.

[`REQ-STOR-3-4RJGER` (Restart recovery without trust)](../specification/storage/durability.md#req-stor-3-4rjger)
Specification cases tested: 0/4.

[`REQ-STOR-4-MF6FT6` (Obligation-bounded retention)](../specification/storage/durability.md#req-stor-4-mf6ft6)
Specification cases tested: 0/4.

[`REQ-STOR-5-T6EQSA` (Isolation, integrity, and versioned encoding)](../specification/storage/durability.md#req-stor-5-t6eqsa)
Specification cases tested: 0/6.

[`REQ-STOR-6-SKP0KM` (Value semantics at the store boundary)](../specification/storage/durability.md#req-stor-6-skp0km)
Specification cases tested: 2/5. Untested: T1.P1, T1.P3, T1.P6.

[`REQ-STPROOF-1-J20P5Y` (A slot value is accepted only when the proof decides it)](../specification/runtime/storage-proofs.md#req-stproof-1-j20p5y)
Specification cases tested: 15/15.

[`REQ-STPROOF-2-ABCQR7` (One verifier per proof representation)](../specification/runtime/storage-proofs.md#req-stproof-2-abcqr7)
Specification cases tested: 5/5.

[`REQ-STPROOF-3-NVJGR0` (A pushed partition is accepted only as its proof decides it under its own header)](../specification/runtime/storage-proofs.md#req-stproof-3-nvjgr0)
Specification cases tested: 25/25.

[`REQ-STPROOF-4-XK5S64` (An account's nonce, balance and code are accepted only when the proof decides…)](../specification/runtime/storage-proofs.md#req-stproof-4-xk5s64)
Specification cases tested: 19/19.

[`REQ-STPROOF-5-HRDXEG` (A read from a node yields only what its proof decides, at one block)](../specification/runtime/storage-proofs.md#req-stproof-5-hrdxeg)
Specification cases tested: 12/12.

[`REQ-STPROOF-6-CASBQP` (The block values a call reads are accepted only as the block commits to them)](../specification/runtime/storage-proofs.md#req-stproof-6-casbqp)
Specification cases tested: 8/9. Untested: T2.P1.

[`REQ-SYNC-1-T2589H` (Request target)](../specification/peer-communication/synchronization.md#req-sync-1-t2589h)
Specification cases tested: 19/21. Untested: T1.P4, T1.P7.

[`REQ-SYNC-2-TNT4F4` (Economic soundness before adoption)](../specification/peer-communication/synchronization.md#req-sync-2-tnt4f4)
Specification cases tested: 3/6. Untested: T1.P1, T1.P3, T1.P6.

[`REQ-SYNC-3-1P5ZHT` (Tail through the standard pipeline)](../specification/peer-communication/synchronization.md#req-sync-3-1p5zht)
Specification cases tested: 1/6. Untested: T1.P1, T1.P3, T1.P4, T1.P5, T1.P6.

[`REQ-SYNC-4-AWHFPA` (No rejection for a dispute window the chain has not resolved)](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa)
Specification cases tested: 8/10. Untested: T1.P15, T1.P16.

[`REQ-SYNC-5-YRPESM` (Detached verification with one verdict)](../specification/peer-communication/synchronization.md#req-sync-5-yrpesm)
Specification cases tested: 2/5. Untested: T1.P1, T1.P3, T1.P5.

[`REQ-SYNC-6-0SX5EG` (Canonical merge)](../specification/peer-communication/synchronization.md#req-sync-6-0sx5eg)
Specification cases tested: 7/10. Untested: T1.P7, T1.P8, T1.P9.

[`REQ-SYNC-7-C4NHG9` (Incoming-proof limits)](../specification/peer-communication/synchronization.md#req-sync-7-c4nhg9)
Specification cases tested: 15/16. Untested: T1.P5.

[`REQ-SYNC-8-6GN10G` (Verdict consequences)](../specification/peer-communication/synchronization.md#req-sync-8-6gn10g)
Specification cases tested: 4/6. Untested: T1.P2, T1.P5.

[`REQ-SYNC-9-NGJ447` (Spectator that cannot follow the chain)](../specification/peer-communication/synchronization.md#req-sync-9-ngj447)
Specification cases tested: 8/9. Untested: T1.P2.

[`REQ-SYNC-10-J8A5X2` (Initial sync)](../specification/peer-communication/synchronization.md#req-sync-10-j8a5x2)
Specification cases tested: 18/22. Untested: T1.P1, T1.P3, T1.P5, T1.P14.

[`REQ-SYNC-11-79QHQY` (Conflict with retained history)](../specification/peer-communication/synchronization.md#req-sync-11-79qhqy)
Specification cases tested: 6/7. Untested: T1.P3.

[`REQ-SYNC-12-VYJAZG` (Initial participant)](../specification/peer-communication/synchronization.md#req-sync-12-vyjazg)
Specification cases tested: 5/5.

[`REQ-SYNC-13-REKZQ3` (Conflict inside one proof)](../specification/peer-communication/synchronization.md#req-sync-13-rekzq3)
Specification cases tested: 9/9.

[`REQ-TIME-1-FM4651` (Chain time is authoritative)](../specification/protocol-model/time.md#req-time-1-fm4651)
Specification cases tested: 0/12.

[`REQ-TIME-2-VG94S7` (Honest participants keep estimated chain time within the skew bound)](../specification/protocol-model/time.md#req-time-2-vg94s7)
Specification cases tested: 0/12.

[`REQ-TIME-3-MT1MMF` (Window values and skew bound are explicit configuration trade-offs)](../specification/protocol-model/time.md#req-time-3-mt1mmf)
Specification cases tested: 4/14. Untested: T1.P3, T1.P4, T1.P5, T1.P6, T1.P8, T1.P10, T1.P11, T1.P12, T1.P13, T1.P14.

[`REQ-TIME-4-83V27Z` (Timeouts/fraud proofs/slashing use only objectively validated timestamps)](../specification/protocol-model/time.md#req-time-4-83v27z)
Specification cases tested: 2/17. Untested: T1.P1, T1.P2, T1.P3, T1.P4, T1.P5, T1.P6, T1.P7, T1.P8, T1.P9, T1.P10, T1.P11, T1.P12, T1.P13, T1.P14, T1.P15.

[`REQ-TIME-5-S9NQXK` (Every local contract execution observes the runtime's current estimated chain…)](../specification/protocol-model/time.md#req-time-5-s9nqxk)
Specification cases tested: 4/4.

[`REQ-TIME-6-61C1EV` (The turn hook passes the runtime's current estimated chain time next to the…)](../specification/protocol-model/time.md#req-time-6-61c1ev)
Specification cases tested: 2/2.

[`REQ-TIME-7-P2RMVT` (A runtime's estimated chain time follows the blocks it sees arrive)](../specification/protocol-model/time.md#req-time-7-p2rmvt)
Specification cases tested: 6/7. Untested: T1.P7.

[`REQ-TJOIN-1-5VGR1F` (Independent public options)](../specification/peer-communication/targeted-channel-join.md#req-tjoin-1-5vgr1f)
Specification cases tested: 9/9.

[`REQ-TJOIN-2-MFWADG` (Separated matching and handoff)](../specification/peer-communication/targeted-channel-join.md#req-tjoin-2-mfwadg)
Specification cases tested: 8/8.

[`REQ-TJOIN-3-DCZKS6` (Verified synchronization and membership)](../specification/peer-communication/targeted-channel-join.md#req-tjoin-3-dczks6)
Specification cases tested: 15/16. Untested: T1.P15.

[`REQ-TJOIN-4-SDPZJW` (Direct response routing)](../specification/peer-communication/targeted-channel-join.md#req-tjoin-4-sdpzjw)
Specification cases tested: 3/4. Untested: T1.P2.

[`REQ-TJOIN-5-Q795M7` (Phase-specific failure)](../specification/peer-communication/targeted-channel-join.md#req-tjoin-5-q795m7)
Specification cases tested: 26/26.

[`REQ-TJOIN-6-0HEVYH` (Single-channel runtime ownership)](../specification/peer-communication/targeted-channel-join.md#req-tjoin-6-0hevyh)
Specification cases tested: 5/5.

[`REQ-TJOIN-7-NNGTAY` (Terminal channel leave)](../specification/peer-communication/targeted-channel-join.md#req-tjoin-7-nngtay)
Specification cases tested: 11/11.

[`REQ-TOSTORE-2-WX7VMH` (Drop a refused candidate by identity)](../specification/storage/calldata-and-timeouts.md#req-tostore-2-wx7vmh)
Specification cases tested: 5/5.

[`REQ-TOSTORE-3-H0MH84` (Newest timeout candidate)](../specification/storage/calldata-and-timeouts.md#req-tostore-3-h0mh84)
Specification cases tested: 4/4.

[`REQ-TRUST-1-K5PS99` (Version one uses only objective, deterministic, mathematically verifiable…)](../specification/security/trust-model.md#req-trust-1-k5ps99)
Specification cases tested: 0/7.

[`REQ-TRUST-2-X8GCZ7` (A client MUST have at least one available, honest RPC connection through which…)](../specification/security/trust-model.md#req-trust-2-x8gcz7)
Specification cases tested: 0/7.

[`REQ-TRUST-3-3YWEZR` (The protocol assumes at least one non-Byzantine participant in each channel)](../specification/security/trust-model.md#req-trust-3-3ywezr)
Specification cases tested: 0/12.

[`REQ-TRUST-4-KW24NF` (Version one REQUIRES a watchtower or equivalent continuously available delegate…)](../specification/security/trust-model.md#req-trust-4-kw24nf)
Specification cases tested: 0/20.

[`REQ-TRUST-5-NDVRW8` (The design targets many SMALL channels, not large ones)](../specification/security/trust-model.md#req-trust-5-ndvrw8)
Specification cases tested: 0/6.

[`REQ-TRUST-6-Z586T0` (Temporary assumption A9)](../specification/security/trust-model.md#req-trust-6-z586t0)
Specification cases tested: 0/8.

[`REQ-UPG-1-MFBTZ1` (Identity-bound signaling)](../specification/peer-communication/transport-upgrade.md#req-upg-1-mfbtz1)
Specification cases tested: 0/4.

[`REQ-UPG-2-WH7BC7` (Re-authentication before cutover)](../specification/peer-communication/transport-upgrade.md#req-upg-2-wh7bc7)
Specification cases tested: 3/6. Untested: T1.P2, T1.P3, T1.P4.

[`REQ-UPG-3-T1SRMS` (Single deterministic initiator)](../specification/peer-communication/transport-upgrade.md#req-upg-3-t1srms)
Specification cases tested: 0/6.

[`REQ-UPG-4-M2XDBA` (Fallback ban and explicit exclusion)](../specification/peer-communication/transport-upgrade.md#req-upg-4-m2xdba)
Specification cases tested: 14/14.

[`REQ-UPG-5-YQV7MJ` (Relay retries converge without stale work)](../specification/peer-communication/transport-upgrade.md#req-upg-5-yqv7mj)
Specification cases tested: 14/14.

[`REQ-UPG-6-BC60XD` (Discovery topic leave is byte-exact and durable)](../specification/peer-communication/transport-upgrade.md#req-upg-6-bc60xd)
Specification cases tested: 7/8. Untested: T1.P8.

[`REQ-UPG-7-61PHDB` (Discovery converges for every join order)](../specification/peer-communication/transport-upgrade.md#req-upg-7-61phdb)
Specification cases tested: 8/8.

[`REQ-UPG-8-06HTCM` (Fallback is re-established within one agreement window)](../specification/peer-communication/transport-upgrade.md#req-upg-8-06htcm)
Specification cases tested: 2/2.

[`REQ-UPG-9-60XCXK` (A direct connection survives a short path loss)](../specification/peer-communication/transport-upgrade.md#req-upg-9-60xcxk)
Specification cases tested: 16/16.

[`REQ-WRTC-1-B12MMP` (Untrusted signaling payloads)](../specification/peer-communication/transport-upgrade.md#req-wrtc-1-b12mmp)
Specification cases tested: 0/1.
