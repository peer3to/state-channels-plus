# RetainedSlashDispute.test.ts

Test file: [test/unit/RetainedSlashDispute.test.ts](../../../../../../test/unit/RetainedSlashDispute.test.ts)

## Overview

The suite checks the dispute that a retained on-chain slash record starts on a successor fork. A slash recorded after the kill period, or after a threshold-final upload, does not enter that reduction, so the slashed participant stays seated in the successor. Installing the successor through a reduction, a threshold-final completion or a sync starts one dispute that lists the slash and claims no timeout. Controls: no retained record starts no dispute, a sync served an already disputed fork or the older fork installs nothing, and a spectator disputes nothing. The oracles are the decoded committed dispute, the window commitments, the peer's own disputed state and the recorded retained-slash checks.

## Tests

- `a reduction with no retained slash record installs the next fork and its trigger starts no dispute of it`: none
- `a slash recorded after the kill period ended keeps its participant in the reduced successor → installing the successor starts exactly one dispute of it, which counts the slash and lands on chain`: none
- `a slash recorded after a threshold-final upload keeps its participant in the successor → the final uploader installs the successor through the threshold-final completion and at once starts exactly one dispute of it, admitted inside the cooldown a non-final upload would have started, which counts the slash and lands on chain`: none
- `a slash recorded after the kill period ended keeps its participant in the successor → a participant that installs the successor through a sync starts exactly one dispute of it, which counts the slash and lands on chain`: REQ-DISPUTE-PIPE-16-QBR5E3.T1.P3
- `a participant served a fork the chain already disputes while a retained slash record of one of its participants remains → the sync gives no verdict and installs nothing: no retained-slash check, no dispute`: none
- `a participant syncs the older fork after the chain reduced it to a successor that keeps a slashed participant → no retained-slash check, and nobody disputes the successor`: REQ-DISPUTE-PIPE-16-QBR5E3.T1.P4
- `a spectator that installs the successor through a sync while a retained slash record applies disputes nothing`: none
