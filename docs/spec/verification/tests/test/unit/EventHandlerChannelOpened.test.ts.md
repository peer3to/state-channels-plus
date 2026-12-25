# EventHandlerChannelOpened.test.ts

Test file: [test/unit/EventHandlerChannelOpened.test.ts](../../../../../../test/unit/EventHandlerChannelOpened.test.ts)
Exercises: [EventHandler.ts](../../../../implementation/source/src/eventHandlers/EventHandler.ts.md), [EventSyncService.ts](../../../../implementation/source/src/stateManager/eventSync/EventSyncService.ts.md)

## Overview

Each test runs real harness runtimes against a chain open. The install case opens a channel for two
participants while a third runtime has the channel selected as an observer, then reads the observer's
fork id, live state hash and stored genesis snapshot: the fork and state hash equal the chain snapshot's,
and the observer made no log query to the chain for it.
The opening-data case runs a standalone harness on a Math consumer whose genesis folds in the opening
data. It checks the premise that the recorded hash is the genesis of `0x00` and not of empty data, and
that the observer's state hash equals the chain's. The recovery case selects the channel on a fresh
runtime only after the open, checks that it holds no genesis join block, and delivers the `ChannelOpened`
log through the real event pipeline: the block is then stored and the genesis installed.

The failure cases check that nothing is installed and no `onChannelOpened` completes on the failing
runtime, that the expected detached error surfaces, and that the other participants install. The
unavailable case swallows the genesis join log handling, so neither the live log nor a recovery query
stores the block. The executor case makes one participant's local hook execution fail outside the EVM.
The revert case makes one participant's local hook revert. The mismatch case opens with unanimous terms
carrying a hash no genesis derives from: the chain keeps the channel open with that hash, each
participant fails, and the third runtime reports the open, installs nothing and stays open.

## Tests

- `installs the genesis it rebuilds from the genesis join block and the opening data`: UNIT-TEST-EVENT-HANDLER-2-Q270TR.P1, REQ-LIF-12-TSXRBG.T1.P1, UNIT-TEST-OPEN-NEGOTIATION-HELPERS-2-9KPZH4.P2
- `installs a genesis that depends on the opening data the open signed`: UNIT-TEST-EVENT-HANDLER-2-Q270TR.P7, REQ-LIF-12-TSXRBG.T1.P7, UNIT-TEST-GENESIS-DERIVATION-1-X51SWF.P1
- `recovers a genesis join block it never received and installs`: UNIT-TEST-EVENT-HANDLER-2-Q270TR.P2, REQ-LIF-12-TSXRBG.T1.P2
- `a genesis join block no recovery finds → fatal, nothing installed`: UNIT-TEST-EVENT-HANDLER-2-Q270TR.P6, REQ-LIF-12-TSXRBG.T1.P5
- `a genesis hook run that fails outside the local EVM → fatal, nothing installed, the others install`: UNIT-TEST-EVENT-HANDLER-2-Q270TR.P8, REQ-LIF-12-TSXRBG.T1.P8, UNIT-TEST-GENESIS-DERIVATION-1-X51SWF.P3
- `a participant whose genesis hook reverts → fatal, nothing installed, the others install`: UNIT-TEST-EVENT-HANDLER-2-Q270TR.P4, REQ-LIF-12-TSXRBG.T1.P4, UNIT-TEST-GENESIS-DERIVATION-1-X51SWF.P2
- `an opened hash that no genesis derives → fatal for the participants, any other runtime installs nothing and keeps running`: UNIT-TEST-EVENT-HANDLER-2-Q270TR.P3, UNIT-TEST-EVENT-HANDLER-2-Q270TR.P5, REQ-LIF-12-TSXRBG.T1.P3, REQ-LIF-12-TSXRBG.T1.P6
