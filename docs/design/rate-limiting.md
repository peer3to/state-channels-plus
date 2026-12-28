# Per-peer rate limiting for network RPCs

**Proposal for review.** Give every active participant an independent allowance for critical traffic. Adapt the separate optional budget to each device’s available CPU, memory and bandwidth. Use one limiter across all network RPC services and add no queue or automatic retries.

## 1. Problem

Chat can delay a block confirmation. Even with chat isolated, a shared critical budget can run out just before another peer forwards the last signature. Missing it can force an on-chain transaction.

Within the supported workload, the limiter must admit required messages and allow recovery to finish. Rate exhaustion alone must never cause a strike, disconnection, suspension or blacklist. The SDK's existing rules for protocol violations still apply.

## 2. Architecture

Each SDK runtime makes its own decisions. For each stage of a network call, the limiter checks the relevant resource. Charge each received or sent copy by its serialized size. Price execution using benchmarks, with a fixed cost for predictable work or a base cost plus a charge per item for bounded variable work. A small sync request can trigger expensive proof construction.

```text
Network RPC stage   (receive, execute or send)
                      |
              Identify peer and role
                      |
            Classify from local state
               /                 \
          Critical            Non-critical
       peer allowance        peer allowance
       + runtime limit       + runtime limit
               \                 /
           Check both balances
                 /          \
            Fits           Over limit
           Admit       Apply delivery rule
```

The diagram shows enforcement where loss or refusal is safe. During observation, record the decision and continue normal delivery. Each allowance is a token bucket. Its capacity permits a short burst and its refill rate limits sustained use. A successful check spends both peer and runtime credit together. Classes cannot borrow from each other.

**Protect each participant’s share.** For each resource, the runtime must cover the sum of all supported participants’ critical allowances plus bounded handshake, recovery and shared work. Check both burst capacity and refill rate. No participant can borrow another’s unused share.

For example, suppose three remote participants each have 100 critical receive credits and other eligible work has 50. The runtime needs a burst capacity of at least 350. If one participant spends all 100, the other two still have 100 each and the remaining 50 stays available for other work. These are illustrative credits.

**Adapt only spare capacity.** Each node scales optional burst and refill in proportion to its tightest resource. Shrink quickly under pressure and expand gradually as capacity returns. A compatible receiver can [ask a sender to slow down](rate-limiting-implementation.md#adaptive-optional-traffic) for that destination. Its request can only lower the sender’s local limit.

## 3. Peer roles

Use authentication and channel membership. Any participant can exceed its allowance.

| Role                       | Allowance                                                                                       |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| Unauthenticated connection | Limit unrecognized connections together. Reserve separate room for verifiable reconnects.       |
| Authenticated guest        | Apply an individual limit and a combined guest ceiling that leaves participant capacity intact. |
| Active participant         | Give each eligible address its own critical allowance across all its transports.                |

Carry spending across authentication, reconnects and role changes. Opening a second connection gives no extra credit. The [first handshake request](rate-limiting-implementation.md#reconnecting-participants) carries no identity. Until the runtime can verify a connection’s link to a participant, it cannot guarantee priority for that reconnect.

## 4. Traffic classes

The same peer can send both classes. The receiver checks the local session state and the expected operation before granting critical access.

| Critical                                                            | Non-critical by default                                           |
| ------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Block confirmations, relayed signatures and dispute acknowledgments | Chat and custom application RPCs                                  |
| Expected handshake steps and necessary recovery within their limits | Discovery, WebRTC upgrades, channel negotiation and join requests |

Replies follow the original call’s class. If a peer spends all its chat credit, its next eligible block confirmation still has access to its critical allowance.

## 5. Delivery under load

**Priority and permission to drop are separate decisions.** Losing a negotiation reply can leave the caller unsure whether a transaction was submitted.

- **Best-effort traffic.** Drop excess messages immediately when the application explicitly permits loss.
- **New local blocks.** When capacity is insufficient, return a local busy result before starting a new block or signing. Do not queue the operation or charge a peer failure. First measure this decision against turn deadlines.
- **Accepted work.** Account for the required reply before accepting the request. Preserve existing obligations to retain confirmations during sync and relay new signatures.
- **Required confirmations and relays.** Even above the supported rate, record the excess and continue delivery. Never discard a required signature to satisfy a bucket. This leaves mandatory traffic without a hard rate bound. Reject profiles that would exhaust critical credit in normal use.

None of the 15 built-in endpoints has been shown safe to drop unconditionally. Preserve current delivery and timeout rules for incompatible peers. Any new response indicating that execution never started needs explicit protocol support.

## 6. Calibration and rollout

Ship configurable SDK defaults for benchmarked combinations of device, transport, participant count and workload. Reject overrides that fall below the profile’s required allowances or exceed measured capacity. Keep consensus and relay rules unchanged. Benchmark the current relay behavior first and settle any relay changes before fixing production rates.

Start with the [reported six-player workload](../spec/specification/open-questions.md#oq-spec-relay-1-sw2bkp). At [one to four blocks per second](rate-limiting-implementation.md#six-player-observation-rates), model 55,680–222,720 bytes per second to each destination for a 4 KiB block. Use this range for observation only. Test one participant spending its full allowance while another sends the last required signature.

**Admission is only one part of delivery.** Credits cannot interrupt an existing network write or VM call. Verify deadlines and both peers’ outcomes under load before enforcing a limit. We have measured serialized sizes. Device throughput and safe production thresholds remain unverified.

The [implementation sequence](rate-limiting-implementation.md#implementation-sequence) starts with measurement and ends with negotiated feedback. See the [test plan](rate-limiting-implementation.md#test-plan) for rollout criteria. This draft proposes an answer to [the SDK’s rate-limiting question](../spec/specification/open-questions.md#oq-6-4jpne5).
