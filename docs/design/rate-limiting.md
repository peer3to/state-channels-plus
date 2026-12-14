# Per-peer rate limiting for network RPCs

**Proposal for review.** Give every active participant an independent allowance for critical traffic. Keep optional traffic on a separate budget. Use one limiter across all network RPC services and add no queue or automatic retries.

## 1. Problem

A burst of player chat can compete with a block confirmation. Even if we separate chat from confirmations, one participant could spend a shared critical budget just before another participant forwards the last signature. Missing that signature can force an avoidable on-chain transaction.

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
           Can both budgets pay?
                 /          \
            Yes              No
           Admit       Apply delivery rule
```

Each allowance is a token bucket. Its capacity permits a short burst and its refill rate limits sustained use. A successful check spends both peer and runtime credit together. Neither traffic class can borrow from the other.

**Protect each participant’s share.** For each resource, the runtime must cover the sum of all supported participants’ critical allowances plus bounded handshake, recovery and shared work. Check both burst capacity and refill rate. No participant can borrow another’s unused share.

For example, suppose three remote participants each have 100 critical receive credits and other eligible work has 50. The runtime needs a burst capacity of at least 350. If one participant spends all 100, the other two still have 100 each and the remaining 50 stays available for other work. These numbers illustrate the rule.

## 3. Peer roles

Use existing authentication and channel membership. A verified address proves identity. It says nothing about whether the peer will follow the protocol.

| Role                       | Allowance                                                                                       |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| Unauthenticated connection | Account by transport under a combined ceiling for all pending handshakes.                       |
| Authenticated guest        | Apply an individual limit and a combined guest ceiling that leaves participant capacity intact. |
| Active participant         | Give each eligible address its own critical allowance across all its transports.                |

Carry spending across authentication, reconnects and role changes. Opening a second connection gives no extra credit. Internal calls and self-delivery consume no remote allowance.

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
- **Unsent local calls.** Report local exhaustion before starting a peer timeout. Never count this as a remote failure.
- **Accepted work.** Account for the required reply before accepting the request. Preserve existing obligations to retain confirmations during sync and relay new signatures.
- **Required messages and incompatible peers.** Measure would-be refusals without changing delivery until both ends have a safe outcome. Reject a configuration if it would refuse any required message within the supported workload.

None of the 15 built-in endpoints has been shown safe to drop unconditionally. Keep existing timeout semantics. Any new response indicating that execution never started needs explicit protocol support.

## 6. Calibration and rollout

Ship configurable SDK defaults for benchmarked combinations of device, transport, participant count and workload. Reject overrides that fall below the profile’s required allowances or exceed measured capacity. Keep block validity, production and relay rules unchanged.

Start with the [reported six-player workload](../spec/specification/open-questions.md#oq-spec-relay-1-sw2bkp). Measure simultaneous bursts, payload sizes, delayed arrivals and the cost of recovery during live propagation. Test one participant spending its full allowance while another sends the last required signature.

**Admission is only one part of delivery.** Credits cannot interrupt an existing network write or VM call. Verify deadlines and both peers’ outcomes under load before enforcing a limit. We have measured serialized sizes. Device throughput and safe production thresholds remain unverified.

See the [technical appendix](rate-limiting-implementation.md) for the [sizing argument](rate-limiting-implementation.md#critical-allowances), [15 endpoint costs](rate-limiting-implementation.md#3-cost-inventory) and [test plan](rate-limiting-implementation.md#test-plan). This draft proposes an answer to [the SDK’s rate-limiting question](../spec/specification/open-questions.md#oq-6-4jpne5).
