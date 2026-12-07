# E2E-JoinLostEvent.test.ts

Test file: [test/e2e/E2E-JoinLostEvent.test.ts](../../../../../../test/e2e/E2E-JoinLostEvent.test.ts)

## Overview

Two founders run and a spectator is authored in as the joiner. The founders' writers omit the JOIN from their inbound inclusion
and the joiner is blinded to the inbound-message logs of the chain, so it never receives the event that shows it its JOIN. The
joiner joins with an authorization deadline ten seconds ahead. After the logs were dropped, its status is
`PENDING_PARTICIPANT`, and its tracked join starts counting for the force-join bounds: the join is observed after the deadline
through the chain membership synchronization. The stubs and the log drop are restored at the end.

## Tests

- `a joiner whose JOIN inbound event is dropped observes its join after the authorization deadline, through the chain membership sync`: INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P24
