# E2E-ForkAfterChainAnchor.test.ts

Test file: [test/e2e/disputeValidation/E2E-ForkAfterChainAnchor.test.ts](../../../../../../../test/e2e/disputeValidation/E2E-ForkAfterChainAnchor.test.ts)

## Overview

One participant uploads a dispute with omitted data whose blocks fork right after the chain anchor, above every other tip, while the honest participants have pruned the state at the anchor. The honest audits send no kill and do not fail. The conflicting-histories proof slashes exactly the submitter, an honest dispute lands, and the reduction selects the honest tip. The oracles are the chain's kill and slash records, the window commitments, the reduced fork and the live state of the honest participants.

## Tests

- `one participant's omitted-data dispute forks right after the chain anchor above every tip, and the honest participants pruned the state at the anchor → no kill and no fatal audit; the conflicting-histories proof slashes exactly the submitter, an honest dispute lands, the reduction selects the honest tip and the honest participants author on the successor fork`: REQ-FP-7-4DD0D7.T5.P20, REQ-FP-10-Z3V0SY.T1.P10, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P187
