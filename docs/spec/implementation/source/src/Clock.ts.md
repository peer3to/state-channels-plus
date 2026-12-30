# Clock.ts

> **Source:** [src/Clock.ts](../../../../../src/Clock.ts)

## Requirements

- [`REQ-TIME-1-FM4651` (Chain time is authoritative)](../../../specification/protocol-model/time.md#req-time-1-fm4651)
- [`REQ-TIME-2-VG94S7` (Honest participants keep estimated chain time within the skew bound)](../../../specification/protocol-model/time.md#req-time-2-vg94s7)
  Partial: no numeric skew bound exists ([`OQ-8-PEYAAQ` (Clock-skew and bias values)](../../../specification/open-questions.md#oq-8-peyaaq)).
- [`REQ-TIME-7-P2RMVT` (A runtime's estimated chain time follows the blocks it sees arrive)](../../../specification/protocol-model/time.md#req-time-7-p2rmvt)
  Partial: only with `RUN_SDK_IN_THREAD: false` and two or more runtimes in one thread, `releaseProvider` leaves the other runtimes with no followed provider ([`FIND-CLOCK-RUNTIMES-1-PBRGAH`](../../../audit/open-findings.md#find-clock-runtimes-1-pbrgah)).
- [`REQ-TIME-5-S9NQXK` (Every local contract execution observes the runtime's current estimated chain…)](../../../specification/protocol-model/time.md#req-time-5-s9nqxk)
- [`REQ-RUNTIME-6-6F4SSM` (Cross-context clock equivalence)](../../../specification/runtime/execution.md#req-runtime-6-6f4ssm)
- [`REQ-CHAINOBS-2-2NCSQ3` (One endpoint per request, with failover)](../../../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3)
  `getBlockSpanMs` is the block time a read waits between its passes and in its head wait.

## UNIT-TEST-CLOCK-1-6K546K

Initialization and handover

- Setup: Call `Clock.init` with identical, replacement, failed, and overlapping providers
- Oracle: One usable owner is published; failed or pending replacement never creates an uninitialized interval or claims ownership

- [x] `UNIT-TEST-CLOCK-1-6K546K.P1` — overlapping calls for one provider share initialization
- [x] `UNIT-TEST-CLOCK-1-6K546K.P2` — a synchronized replacement becomes the live owner and serves reads
- [x] `UNIT-TEST-CLOCK-1-6K546K.P3` — failed replacement does not take ownership and a later live replacement succeeds
- [ ] `UNIT-TEST-CLOCK-1-6K546K.P4` — reads during replacement continue through the previous initialized instance until atomic cutover
- [x] `UNIT-TEST-CLOCK-1-6K546K.P5` — overlapping different-provider initializations settle on one usable owner

## UNIT-TEST-CLOCK-RELEASE-1-B836QF

Released provider lifecycle

- Setup: Init with a provider, release it or not, then init with another provider
- Oracle: A released provider is destroyed once replaced; an owned one is kept

- [x] `UNIT-TEST-CLOCK-RELEASE-1-B836QF.P1` — released provider destroyed on replacement
- [x] `UNIT-TEST-CLOCK-RELEASE-1-B836QF.P2` — owned provider kept on replacement
- [x] `UNIT-TEST-CLOCK-RELEASE-1-B836QF.P3` — a replaced provider's new blocks no longer move the adjustment

## UNIT-TEST-CLOCK-AVERAGE-1-6PDVR0

Average block time measurement

- Setup: Init on a private chain whose genesis has timestamp 0, with 1 and 4 blocks mined 2 s apart, and 15 blocks whose first four intervals are 10 s and last ten 2 s
- Oracle: The average covers at most the last ten blocks and never the genesis interval; a chain one block past genesis measures 0. `getBlockSpanMs` is the block count times that average, one second per block while it is 0; the latest block a synchronization read is kept

- [x] `UNIT-TEST-CLOCK-AVERAGE-1-6PDVR0.P1` — a chain younger than eleven blocks measures its real block time
- [x] `UNIT-TEST-CLOCK-AVERAGE-1-6PDVR0.P2` — a chain one block past genesis measures 0
- [x] `UNIT-TEST-CLOCK-AVERAGE-1-6PDVR0.P3` — an older chain measures over its last ten blocks
- [x] `UNIT-TEST-CLOCK-AVERAGE-1-6PDVR0.P4` — a block span lasts its blocks at the measured block time
- [x] `UNIT-TEST-CLOCK-AVERAGE-1-6PDVR0.P5` — before a block time is measured, a block in a span lasts one second
- [x] `UNIT-TEST-CLOCK-AVERAGE-1-6PDVR0.P6` — the synchronization keeps the latest block it read
