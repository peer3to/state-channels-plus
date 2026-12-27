# E2E-MembershipOutcomes.test.ts

Test file: [test/e2e/E2E-MembershipOutcomes.test.ts](../../../../../../test/e2e/E2E-MembershipOutcomes.test.ts)
Exercises: [ChannelJoinService.ts](../../../../implementation/source/src/stateManager/membership/ChannelJoinService.ts.md), [LeaveChannelService.ts](../../../../implementation/source/src/stateManager/membership/LeaveChannelService.ts.md), [BlockCommitService.ts](../../../../implementation/source/src/stateManager/block/BlockCommitService.ts.md)

## Overview

The join cases stage a pending joiner near its force-join block bound. A sync takes it past the bound with or without the
block that seats it, or a live block seats it below the bound. The oracles are the recorded dispute uploads,
the joiner's status, its tracked join and the fork of every peer. Three more cases hold or refuse the
joiner's force-join upload: the join is marked as disputed only after the chain accepted it, an error that no rule
covers is fatal, and an evidence period that closes during the upload is neither fatal nor a started dispute.
The last case sets the missed fork of a tracked join by hand and runs the join check.

The leave cases drop a leaver in a tail that is not final, once from a sync and once live. The exit is
posted once after it is final. When it never becomes final, the leave watchdog's self-removal dispute removes the leaver. One case holds the
watchdog task and counts its starts and cancellations over a sync.

## Tests

- `a sync takes a pending joiner past its block bound with no block that seats it → one force-join dispute, and the reduction seats it`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P128
- `the last block of a sync past the block bound seats the pending joiner → no force-join dispute, and the joiner authors its turn on the same fork`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P129
- `a live block seats the pending joiner one block below its block bound → no force-join dispute once the blocks pass the bound`: REQ-LIF-18-RXK98D.T1.P1, UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P130
- `a sync ends with a tail that drops the leaver and is not final → nothing is posted; the sync that makes it final posts the exit once, and the leave ends with no dispute`: REQ-LIF-10-QR8NQ9.T1.P48, UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P68
- `a live tail drops the leaver and is not final → nothing is posted; the signatures that make it final post the exit once, and the leave ends with no dispute`: REQ-LIF-18-RXK98D.T1.P4, UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P69
- `a sync ends with a tail that drops the leaver, and the chain does not remove it → its watchdog's self-removal dispute lands and the reduction removes it`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P70
- `a live tail drops the leaver, and the chain does not remove it → its watchdog's self-removal dispute lands and the reduction removes it`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P71
- `a leaver syncs the block above its exit while its leave runs → the leave watchdog armed before the sync stays armed: not cancelled, not started again`: REQ-LIF-10-QR8NQ9.T1.P50
- `the force-join dispute is in flight → the join is not marked as disputed; it is once the chain accepted the dispute`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P131
- `the force-join dispute is refused at submission, the joiner unable to pay its fee → not fatal, and the join neither counts as disputed nor as missed while it is sent again on the next block; once the joiner can pay, it lands and the join is marked as disputed`: REQ-DISPUTE-PIPE-4-3YVDSA.T1.P24
- `the chain refuses the force-join dispute with an error no rule covers → fatal, and the join is not marked as disputed`: INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P33, UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P132
- `the evidence period closes while the force-join dispute is in flight → not fatal and not marked as disputed; the successor fork seats the joiner, and the join is not forced again`: INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P31, UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P133
- `a join whose force-join dispute missed the evidence period of a left fork is still pending on the active fork → it is forced there at once, with no block bound or deadline; on the missed fork itself nothing is sent`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P134
