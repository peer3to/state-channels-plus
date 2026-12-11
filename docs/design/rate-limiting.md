# Design for per-peer network and RPC rate limiting

**Draft for discussion.** This is a candidate answer to [`OQ-6-4JPNE5`](../spec/specification/open-questions.md#oq-6-4jpne5). The current protocol remains in force. The [implementation plan and tests](rate-limiting-implementation.md) describe where the proposal would affect the SDK.

## Overview

One small sync request can make a node reconstruct disputed history. One large reply can delay a signature on the same connection. Both matter even when the peer sends only a few messages.

Give each runtime a single admission controller shared by all network RPC services. It answers whether a peer can spend a given amount of bandwidth or execution work now. Transport code owns pending sends. The components that keep data or start work remain responsible for its lifetime.

The aim is to keep honest bursts affordable, allow a recovering peer to finish sync and deliver the last useful confirmation before the author's fallback deadline under a measured workload. We have no benchmark-backed production rates yet.

## 1. What is counted

| Budget    | Charge                                                                      | Who pays                                      |
| --------- | --------------------------------------------------------------------------- | --------------------------------------------- |
| Receive   | UTF-8 bytes of the serialized network frame, subject to a minimum charge    | The peer on the receiving connection          |
| Send      | The same measure for each actual transmission, including replies and relays | The local send allowance for that destination |
| Execution | Declared units of bounded local work, including processing a reply          | The remote peer associated with the operation |

Each spend checks the peer and runtime balances together. Traffic from one peer across all services shares the same balances. Aggregate limits apply even when many peers have unused individual credit. Receive and send balances are independent. The sender paces its own traffic and the receiver enforces its own limits. Neither assumes it knows the other side's balance.

The accounting unit for bandwidth is the SDK frame. Encryption, retransmission and relay overhead can make link usage higher. Receive admission limits what reaches the SDK after the transport delivers data. It cannot recover bandwidth or allocations already spent.

Before authentication, track the individual transport under an aggregate limit for unauthenticated traffic. On proof, carry its spending into the authenticated address account. Concurrent transports for that address share the account. Reconnection and transport upgrades must not mint a new burst. Retain depleted state until refill would have restored it, subject to an explicit memory bound. The behavior when that identity table is full is open.

Authenticated guests have individual allowances under a guest ceiling. Membership changes affect access to protected capacity without clearing past spending. Identity proof alone does not establish channel eligibility. Self-delivery and internal runtime calls do not consume a remote peer's balance.

## 2. Admission

Use a token bucket for each budget. Capacity controls the burst, refill controls sustained throughput and a reserve limits how much ordinary traffic can spend. At a decision, compute the balance from monotonic elapsed time. No refill timer is needed.

```text
available = min(capacity, previousBalance + elapsedSeconds × refillPerSecond)
floor     = eligibleForReserve ? 0 : reserve
spendable = available - floor
```

For positive refill and a cost greater than zero, evaluate every applicable bucket before deducting anything for that decision.

| Result    | Condition                                                      | Meaning                                                                                                                         |
| --------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Too large | Cost exceeds capacity minus the applicable floor in any bucket | Waiting cannot help with this operation under the current limits.                                                               |
| Wait      | The cost fits eventually but exceeds current spendable credit  | The longest refill delay across the affected buckets is the earliest possible retry. Other traffic can spend that credit first. |
| Admit     | All buckets can pay                                            | Deduct from all of them together.                                                                                               |

For a waiting bucket the delay in seconds is `(cost - spendable) / refillPerSecond`. A decision covers a single stage. Bytes already received remain charged even if execution is refused. A failed operation still consumed work. A deferred invocation does not pay twice for the same stage.

A proposed network charge of `max(serializedBytes, minimumFrameCharge)` gives small messages a cost without another counter. A separate frame limit is warranted if measured parsing or dispatch pressure cannot be controlled with this minimum. A legitimate maximum operation must fit the relevant burst capacity after the floor, or have a defined way to split it.

## 3. Execution and outstanding work

Declare costs on the service. A bounded, predictable operation can have a fixed price. For a known amount of variable work use `base + itemCount × perItem` when the count is cheaply available, validated and capped. Work that depends on local history needs a bound on the amount processed in one step. The requested sync height alone cannot supply that bound.

Built-in services would list every endpoint. A new custom service inherits an ordinary default charge and can override the price for a bounded method. For example, a bounded list lookup could declare a base charge and a charge per returned item up to its documented maximum. It shares all existing budgets and gains no privileged access. A default charge cannot constrain arbitrary application code.

Benchmark the declared prices offline. Charging a peer for elapsed wall time would also bill it for unrelated contention and provider delays. Received replies can trigger expensive work of their own. Before requesting a large proof, account for the capacity to receive and verify the bounded result. Before accepting work that requires a reply, account for the space to produce and send it.

Keep rate and occupancy separate. Credits refill with time. Pending calls, retained bytes, proof builders and executing operations occupy resources until completion or cancellation. A queued block can collect contributions from several senders. Charge each copy for its intake and count the merged work once against local execution capacity. Which peer pays for the shared execution, and how to bound its price before admission, remain open. Existing source attribution continues to determine responsibility for signatures.

## 4. Critical traffic and recovery

The candidate has one protected class for live transitions, useful signature growth and required dispute or control exchanges. Ordinary traffic may use capacity above the reserve. Critical work still has a hard ceiling. Eligibility is determined locally from authenticated context and protocol state. A remote route name cannot grant priority. In particular, checking whether a signature adds information itself takes work.

A reserve preserves some credits. It cannot interrupt a running EVM call, free an occupied state lock or move a signature ahead of bytes already in flight. Eligible peers can also compete for the same reserve. Handshake and sync need enough service to recover while other traffic is sustained. A reserve alone does not establish that guarantee.

Use bounded pending sends per destination, measured in bytes and count. Respect transport backpressure. A slow destination must not stall the other destinations or hold the state lock. Prefer ready protocol traffic over bulk work where ordering permits. Combine two pending confirmations only if they concern the same block and destination and the replacement preserves every earlier signature and delivery obligation. An elapsed agreement window alone does not make signature growth redundant.

## 5. Overload and compatibility

| Situation                                                              | Proposed handling                                                                                   | Constraint                                                                                                                    |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| An outgoing request has no credit yet                                  | Wait only within its caller deadline and buffer allowance. Remove an expired unsent call.           | A call already handed to transport may have executed remotely.                                                                |
| A recognized request cannot start                                      | Return a correlated, typed overload result when both peers support it and response capacity exists. | It means execution never started. It must not be confused with a successful domain result, arbitrary error text or a timeout. |
| A reply was promised                                                   | Use previously reserved capacity to finish the reply.                                               | A late or unknown response must not settle another request.                                                                   |
| Optional one-way traffic                                               | Omit only when its owning protocol allows loss.                                                     | Fire-and-forget alone says nothing about whether loss is allowed.                                                             |
| A required confirmation cannot fit, or input is refused before parsing | Unresolved. No general discard rule is proposed.                                                    | Before parsing there may be no route or request ID. A one-way broadcast has no reply channel.                                 |

The proposed explicit overload result would carry no strike or verdict. **That is a protocol change.** A refusal currently counts in several flows. A timeout cannot establish that execution never started. Generic automatic retries are unsafe for acknowledgments, signing and transaction submission. Each caller needs a defined recovery outcome, including when the overload response itself cannot be delivered.

Whether a negotiated extension to the existing envelope suffices is open. Classification before JSON parsing would require earlier information. Delaying a large reply after it has entered an ordered transport cannot resolve head-of-line blocking. The maximum indivisible transfer and the need for resumable proof pages depend on the deadline and measurements.

## 6. Worked examples

The following numbers illustrate arithmetic only.

1. **A forwarded confirmation.** A creates a block. B forwards C's signature to A in a 12 KiB confirmation. B spends 12 KiB of its send allowance for A. A charges the receipt to B even though C signed it. If B is the only route from C, suppressing forwarded messages would lose the last signature. An unsent copy with signatures A and B can be superseded by one with A, B and C when all other obligations match.
2. **An expensive call.** A bounded operation costs 4 units plus 2 per item. Eight items cost 20. With 12 spendable peer credits and a refill of 4 per second, the earliest retry is two seconds if the runtime has room. A maximum spendable capacity of 16 would instead produce “too large”. This formula cannot price an unbounded history walk.
3. **A transition during sync.** A peer and runtime each have 30 credits left with a reserve of 20. An ordinary 15-credit operation waits. An eligible 15-credit confirmation can start if the other resources are available. At 15 remaining, another 20-credit confirmation cannot start. If the first confirmation waits behind a bulk frame, it may miss its deadline despite admission. Both outcomes belong in the load tests.

## 7. Precedents and alternatives

- [Ethereum consensus networking](https://github.com/ethereum/consensus-specs/blob/master/specs/phase0/p2p-interface.md#what-is-a-typical-rate-limiting-strategy) describes global and peer budgets and chunk pacing. Its delayed replies rely on different timeout semantics. [Lighthouse](https://github.com/sigp/lighthouse/blob/stable/beacon_node/lighthouse_network/src/rpc/rate_limiter.rs) distinguishes requests that can never fit from temporary exhaustion.
- [Ethereum LES](https://github.com/ethereum/devp2p/blob/master/caps/les.md#client-side-flow-control) prices variable work and exchanges credit information. Local enforcement avoids synchronized balance tracking. [Substrate](https://github.com/paritytech/polkadot-sdk/blob/master/substrate/client/network/sync/src/block_request_handler.rs) bounds both the number of returned blocks and response size.
- [Bitcoin Core](https://github.com/bitcoin/bitcoin/blob/master/src/net.cpp#L3813-L3831) budgets for fresh block relay while serving history. [CometBFT](https://github.com/cometbft/cometbft/blob/main/p2p/conn/connection.go) schedules packets across prioritized channels. The latter adds machinery that only measured ordering delays could justify here.
- [libp2p](https://github.com/libp2p/go-libp2p/blob/master/p2p/host/resource-manager/README.md) accounts for live resources across scopes. [Lightning Development Kit](https://github.com/lightningdevkit/rust-lightning/blob/main/lightning/src/ln/peer_handler.rs) delays background gossip when other traffic is pending. A state channel relay may carry unique evidence, so the same drop policy cannot be assumed.

## 8. Decisions for review

1. What device, connection speed, participant and spectator counts, block cadence and sync history must the SDK support? Should senders follow a common minimum profile in addition to local limits?
2. Which traffic may use protected capacity, and how can the receiver establish eligibility cheaply? What minimum service does recovery get when legitimate critical traffic is continuous?
3. What happens at the hard limit for mandatory relay, pre-sync retention, unauthenticated traffic and a full identity table? How does a peer resume without losing required work?
4. Which overload outcomes are safe for each caller? How do older peers behave? Does the answer require a capability handshake, an earlier header or revised timeout semantics?
5. Can a single bounded proof meet the service deadline? If not, what state pins and ordering rules let proof construction and verification resume safely?
6. How should shared block execution be charged, and what cost contracts can custom services realistically satisfy? Evaluate the current relay rule and any change to [`OQ-SPEC-RELAY-1-SW2BKP`](../spec/specification/open-questions.md#oq-spec-relay-1-sw2bkp) separately.

These questions remain open. The draft neither changes the relay rule nor authorizes enforcement.
