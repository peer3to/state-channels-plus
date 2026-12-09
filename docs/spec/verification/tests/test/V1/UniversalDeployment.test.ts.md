# UniversalDeployment.test.ts

Test file: [test/V1/UniversalDeployment.test.ts](../../../../../../test/V1/UniversalDeployment.test.ts)

## Overview

A Hardhat suite for the two deployment paths in `scripts/V1/deploy`. The production
`deployArtifact` case passes the real `OversizedFacetUnion` test artifact (two production facets in
one contract, runtime above the EIP-170 limit), then requires the package-root `ContractSizeLimitError`
before the deployer nonce changes. The explicit local path deploys that same oversized
artifact through `deployArtifactLocal` and reads a view from it, then deploys
`LocalDisputeExecutor` on the local unlimited-size network. The remaining local case
drives `deployLocalDisputeExecutor` through a `LocalContractExecutorSigner` (the client-local EVM
executor), binds the result with the generated `LocalDisputeExecutor` factory, and runs
`verifyOutboundMessageBlocks` on an empty run between equal snapshots, which reaches the executor's
delegation to its utility facet and answers valid. The consumer-facet half deploys the
production proxy via `deploy`, parses a proxy error, a direct facet error, and a routed
`joinChannel` facet error through the returned combined binding, and asserts the constructor's zero-means-default timing sentinels
(`getAllTimes` → 15/5/30/30, gas limit 3,000,000), a custom dispute-execution gas limit, and
that `open` against a non-contract consumer facet address reverts. The plain-wallet half deploys
through `deployFullStack`, `deploy` and `deployFacets` from an ethers wallet on the node's JSON-RPC
provider, which fills each nonce from the provider's cached pending read: every transaction takes one
nonce of its own, and the returned binding stays on the caller's wallet. Channel protocol flows
(open/join/dispute semantics) are out of scope; the suite verifies deployment wiring only, so no single Exercises component is named.

## Tests

- `deploys a local state machine directly with the signer`: none
- `rejects a real oversized artifact before submitting a production deployment`: REQ-CONTRACT-SIZE-1-881Q6E.T1.P9
- `deploys LocalDisputeExecutor and an oversized artifact through the exempt local path`: REQ-CONTRACT-SIZE-1-881Q6E.T1.P10
- `deploys with consumer facet`: none
- `deploys with a custom dispute execution gas limit`: none
- `parses proxy and facet custom errors through the returned binding`: UNIT-TEST-MANAGER-BINDING-1-WB503Z.P7, REQ-CONTRACT-ARCH-1-9W5390.T1.P7
- `fails with invalid consumer facet`: none
- `deploys the full stack from a plain wallet, one nonce per transaction, bound to the wallet`: none
- `deploys the facets and the proxy from a plain wallet, one nonce per transaction, bound to the wallet`: none
- `deploys every routed facet from a plain wallet`: none
