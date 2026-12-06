# UploadRaceHeadroom.test.ts

Test file: [test/evm/UploadRaceHeadroom.test.ts](../../../../../../test/evm/UploadRaceHeadroom.test.ts)
Exercises: [gas.ts](../../../../implementation/source/src/utils/gas.ts.md)

## Overview

The suite runs on a node the test owns (a private hardhat node, or the peer3 dev node under
`--parachain`), sealed by hand. It deploys the Math stack, opens one channel of the largest
supported participant count (32), and has the first participant open a dispute window with a plain
upload. The other 31 participants' plain uploads (no auditing data, no fraud proof, so nothing is
replayed) are all estimated through the node before any lands, then sent in the reverse order of
estimation, each with `withGasHeadroom(estimate)` and in a block of its own: the upload estimated
first lands behind 30 others, each of which lengthens the window's `hasPosted` list it reads. The
oracles are the receipts: every upload succeeds, the blocks follow the send order, and the most gas
any upload used is at most 1.2 times its estimate. The light client's estimate is not exercised
here; it is the gas a run uses, without the margin the node's estimate keeps.

## Tests

- `lands every participant's upload that replays nothing with the headroom over its estimate when all are estimated first and land in the reverse order`: REQ-SDK-ARCH-5-AAM7YK.T1.P7
