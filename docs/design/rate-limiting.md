# Design for per-peer network and RPC rate limiting

**Draft for discussion.** This is a candidate answer to [`OQ-6-4JPNE5`](../spec/specification/open-questions.md#oq-6-4jpne5). The current protocol remains in force. The [implementation plan and tests](rate-limiting-implementation.md) describe where the proposal would affect the SDK.

## Overview

One small sync request can make a node reconstruct disputed history. One large reply can delay a signature on the same connection. Both matter even when the peer sends only a few messages.

Use one admission controller across all network RPC services. Give **critical** and **non-critical** traffic independent budgets. Each class has three token buckets per peer and three corresponding buckets for the runtime. An optional chat message cannot spend the credits needed to relay the last signature.

The limiter makes an immediate decision. It keeps no messages, creates no outbound queue and schedules no retries. Drop excess traffic only where the delivery contract permits loss. Keep existing obligations for accepted work and required replies.

The acceptance criterion is that within the [supported workload](#4-supported-workload), rate limiting causes no missed required confirmations, stalled recovery, disconnections, strikes, suspensions or blacklisting of honest peers. We have measured serialized sizes. We still need runtime measurements to establish the supported workload.

## 1. What is counted

| Budget    | Charge                                                                      | Who pays                                      |
| --------- | --------------------------------------------------------------------------- | --------------------------------------------- |
| Receive   | UTF-8 bytes of the serialized network frame, subject to a minimum charge    | The peer on the receiving connection          |
| Send      | The same measure for each actual transmission, including replies and relays | The local send allowance for that destination |
| Execution | Declared units of bounded local work, including processing a reply          | The remote peer associated with the operation |

Each decision checks the peer and runtime buckets for **the same class and resource**. There is no borrowing between classes. Size their combined refill rates and bursts within local capacity. Individual services share these budgets. Each sender accounts for its own transmissions and each receiver independently accounts for arrivals, including relayed traffic. Neither side needs a copy of the other's balance.

The accounting unit for bandwidth is the SDK frame. Encryption, retransmission and relay overhead can make link usage higher. Receive admission limits what reaches the SDK after the transport delivers data. It cannot recover bandwidth or allocations already spent.

Before authentication, account by transport under the unauthenticated ceiling. After proof, carry spending into the authenticated address account. Concurrent transports share its balances. Keep depleted state across reconnections until refill would restore it. When the identity table is full, refuse new allocations locally before starting more sessions. Evicting a depleted live account would grant a fresh burst.

Authenticated guests share an aggregate guest ceiling as well as their own allowances. Subordinate guest and handshake limits must leave room for active participants, and the supported workload must include legitimate recovery. Role changes do not reset credit. Self-delivery and internal runtime calls do not consume a remote peer's balance.

## 2. Admission

For each applicable bucket, calculate the available credit from monotonic elapsed time. No refill timer is needed.

```text
available = min(capacity, previousBalance + elapsedSeconds × refillPerSecond)
```

| Result    | Condition                                                | Action                                                         |
| --------- | -------------------------------------------------------- | -------------------------------------------------------------- |
| Too large | The cost exceeds any applicable capacity.                | Report that this operation can never fit. Waiting cannot help. |
| Exhausted | The cost fits, but at least one balance is insufficient. | Return immediately to the owner of the operation.              |
| Admit     | All applicable balances can pay.                         | Deduct from them together.                                     |

A decision covers one stage. Bytes already received remain accounted for if execution is refused. A failed operation still consumed work. A deferred invocation does not pay twice for the same stage.

Charge `max(serializedBytes, minimumFrameCharge)` to account for small frames. Measure the minimum against actual dispatch cost. A supported indivisible frame must fit both the peer and runtime burst limits. Frame-size validation remains independent.

## 3. Execution and outstanding work

Declare costs on the service. A bounded, predictable operation can have a fixed price. For a known amount of variable work use `base + itemCount × perItem` when the count is cheaply available, validated and capped. Work that depends on local history needs a bound on the amount processed in one step. The requested sync height alone cannot supply that bound.

Built-in services would list every endpoint. A new custom service inherits an ordinary default charge and can override the price for a bounded method. For example, a bounded list lookup could declare a base charge and a charge per returned item up to its documented maximum. It shares all existing budgets and gains no privileged access. A default charge cannot constrain arbitrary application code.

Benchmark the declared prices offline. Charging a peer for elapsed wall time would also bill it for unrelated contention and provider delays. Received replies can trigger expensive work of their own. Before requesting a large proof, account for the capacity to receive and verify the bounded result. Before accepting work that requires a reply, account for the space to produce and send it.

Keep rate and occupancy separate. Credits refill with time. Pending calls, retained bytes, proof builders and executing operations occupy resources until completion or cancellation. A queued block can collect contributions from several senders. Charge each copy for its intake and count the merged work once against local execution capacity. For shared execution, use the runtime's critical work budget once when scheduling the merged entry. Do not assign the entire shared cost to whichever sender arrived last. Existing source attribution still determines responsibility for signatures. Bound work waiting to run separately from its execution rate.

## 4. Supported workload

Publish an SDK operating range for each benchmarked device and transport combination. Use the same range to size honest senders and receivers. Keep the limits local and leave block validity unchanged. The [timestamp rules](../spec/specification/protocol-model/time.md#52-objective-timestamp-validity-fraud-provable) permit successive blocks with equal timestamps. `p2pTime` sets a deadline and supplies no minimum interval between blocks.

| Input                    | How to establish the range                                                                                                                                                   |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Participants and fan-out | Include the participant union, spectators, simultaneous destinations and transport overlap during upgrades. Start by reproducing the documented six-player workload.         |
| Throughput and burst     | Measure sustained blocks per second and the largest number of distinct blocks contributing traffic in short intervals, including growth on older blocks.                     |
| Payloads and recovery    | Specify maximum serialized block and proof sizes, simultaneous syncs, history depth, joins, disputes and handshakes. Include proof verification and replay on the requester. |
| Network and devices      | Measure sustained link throughput, delivery jitter, worker stalls, CPU demand, pending memory and time left to deliver a signature on the slowest supported device.          |

For each class, resource and scope, let `A(T)` be the maximum demand in any interval of length `T`. A bucket with burst capacity `C` and refill rate `r` needs `A(T) ≤ C + rT` for all such intervals. Size aggregate buckets for coincident senders. A one-second average hides shorter bursts.

**Jitter matters.** A sender with a one-frame burst and one frame per second can send at 0 and 1 second. Both frames can arrive in order at 1.10 and 1.11 seconds. An identical receive bucket drops the second. With sender burst `b`, refill `r` and bounded delay variation `J`, arrivals over `T` can reach `b + r(T + J)`. Allow at least `b + rJ` receive burst at the same rate under this model. It assumes no duplication and equal units at both ends. Measure execution bursts again after guard replay.

Size critical budgets for live propagation and the maximum supported concurrent recovery together. Start by testing one recovery alongside continuous live traffic. Require sync to finish before its deadline without delaying any required relay. If that fails, reduce the advertised workload or leave enforcement off for that profile.

Admission alone cannot interrupt a VM call or send a signature ahead of a large write already in flight. Validate deadline and recovery behavior independently. The [traffic calculations](rate-limiting-implementation.md#4-block-traffic-model) give conditional estimates per block. They cannot establish a safe production rate without the other inputs above.

## 5. Delivery under load

**Class determines which budget pays. Delivery semantics determine whether loss is safe.** Critical capacity serves live block propagation, required signature growth and dispute acknowledgment. Give bounded handshake and recovery work access only in the corresponding local protocol state. Ordinary discovery, optional upgrades, application calls and new negotiations use non-critical capacity by default. An existing obligation follows its admitted operation, including the reply. A remote method name alone cannot authorize critical spending.

| Situation                                                                    | Proposed action on exhaustion                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Optional one-way traffic such as best-effort chat                            | Drop immediately. Do not save, retry or penalize.                                                                                                                                                                                                               |
| Locally initiated call before transmission                                   | Report local exhaustion before registering a pending request or starting a peer timeout. The owner handles the outcome without attributing failure to the peer.                                                                                                 |
| Recognized request that cannot start                                         | Only when existing version or capability information proves both ends support it, send a correlated, typed overload outcome from bounded reply capacity. It means execution never started. It carries no strike and cannot be mistaken for a successful result. |
| Accepted work or promised reply                                              | Honor the capacity committed at acceptance. Preserve pre-sync retention, processing order and mandatory relay. An expired agreement window alone does not make new signatures redundant.                                                                        |
| Required traffic at the hard limit, or a frame that cannot yet be classified | No blanket drop or bypass. Keep enforcement disabled on that path until its owner has a bounded, compatible recovery outcome. Record a would-be refusal as a failed workload check.                                                                             |

A typed non-punitive refusal changes the protocol. Current peers can count silence or rejection against the session. A timeout cannot establish that execution never started. Do not automatically retry signing, submission or acknowledgment. With older peers or insufficient reply capacity, observe the affected path until both ends can handle overload safely. The draft adds no general wire header, new limiter queue or scheduler. Existing transport buffering and protocol retention still require their own bounds.

## 6. Worked examples

1. **Forwarded confirmation.** B forwards C's signature to A in a 12 KiB confirmation. B spends critical send credit for A and A charges critical receive credit to B. C may have no other route to A. Losing that update can trigger an avoidable chain post.
2. **Expensive call.** At 4 units plus 2 per item, eight items cost 20. With 12 credits available and a capacity of 30 the call is exhausted. At capacity 16 it is too large. Neither result creates a waiting call. A request to prove the latest state needs an independent bound on history before it can be priced this way.
3. **Live transition during optional traffic.** A peer has 5 non-critical and 20 critical execution credits left. An optional 10-credit update drops. A 15-credit eligible confirmation can proceed if its runtime and byte budgets also fit. A second 15-credit confirmation arriving immediately would exceed the remaining 5. If both are required in a supported burst, that configuration fails validation.

## 7. Precedents and alternatives

- [Ethereum consensus networking](https://github.com/ethereum/consensus-specs/blob/master/specs/phase0/p2p-interface.md#what-is-a-typical-rate-limiting-strategy) describes global and peer budgets and chunk pacing. Its delayed replies rely on different timeout semantics. [Lighthouse](https://github.com/sigp/lighthouse/blob/stable/beacon_node/lighthouse_network/src/rpc/rate_limiter.rs) distinguishes requests that can never fit from temporary exhaustion.
- [Ethereum LES](https://github.com/ethereum/devp2p/blob/master/caps/les.md#client-side-flow-control) prices variable work and exchanges credit information. Local enforcement avoids synchronized balance tracking. [Substrate](https://github.com/paritytech/polkadot-sdk/blob/master/substrate/client/network/sync/src/block_request_handler.rs) bounds both the number of returned blocks and response size.
- [Bitcoin Core](https://github.com/bitcoin/bitcoin/blob/master/src/net.cpp#L3813-L3831) budgets for fresh block relay while serving history. [CometBFT](https://github.com/cometbft/cometbft/blob/main/p2p/conn/connection.go) schedules packets across prioritized channels. The latter adds machinery that only measured ordering delays could justify here.
- [libp2p](https://github.com/libp2p/go-libp2p/blob/master/p2p/host/resource-manager/README.md) accounts for live resources across scopes. [Lightning Development Kit](https://github.com/lightningdevkit/rust-lightning/blob/main/lightning/src/ln/peer_handler.rs) delays background gossip when other traffic is pending. A state channel relay may carry unique evidence, so the same drop policy cannot be assumed.

## 8. Recommendation for review

Keep the existing relay rule while sizing the first profile. Assess any change to [`OQ-SPEC-RELAY-1-SW2BKP`](../spec/specification/open-questions.md#oq-spec-relay-1-sw2bkp) separately. Use benchmarked SDK defaults without a consensus block-rate limit. Start with a bounded single sync response only if its construction, transmission and verification fit the profile. If they do not, require a separate design for resumable, consistently pinned proof pages before enforcing that path.

Enable immediate drops only for explicitly loss-tolerant operations. None of the 15 built-in endpoints is established as safe to drop unconditionally. Require measured workload bounds, a safe outcome for every refusal on the affected path and tests of both peers before enabling enforcement there. Until then, the proposal makes no unconditional guarantee that all honest traffic fits.
