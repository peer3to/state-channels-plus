# Tournament gas benchmark

The [Foundry fixture](tournament-gas.t.sol) calls the [SDK proxy at cb539ec](https://github.com/peer3to/state-channels-plus/blob/cb539ec87270b5e552719a01fbe5ef63f13a4d87/contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol) with six signers per table and 10,000 starting units each. Each row in the first table measures one isolated call. Multi-table rows use atomic `multicall`.

| Proxy call                                                              |  Forge gas | Calldata bytes |
| ----------------------------------------------------------------------- | ---------: | -------------: |
| Open one table directly                                                 |    875,671 |          2,404 |
| Open 4 tables                                                           |  3,359,426 |         10,052 |
| Open 8 tables                                                           |  6,666,919 |         20,036 |
| Open 16 tables                                                          | 13,281,918 |         40,004 |
| Open 32 tables                                                          | 26,512,025 |         79,940 |
| Update one snapshot from 6 participants to 3                            |    357,599 |          2,724 |
| Update 4 snapshots to 3, 5, 4 and 6 participants                        |  1,350,140 |         11,524 |
| Close 4 tables and open 3 without outbound messages, synthetic baseline |  3,554,516 |         18,436 |
| Close 4 and open 3 with 18 exits, empty metadata                        |  4,084,332 |         28,356 |
| Close 4 and open 3 with 18 exits, 32 bytes of metadata each             |  4,105,605 |         29,508 |

The snapshot-only cases leave channels open. Each close has an empty participant list. With exits, each old table sends one outbound block and divides 60,000 units evenly among its survivors. The fixture uses fixed destinations to isolate channel costs. The three survivors from table 1 fill one seat at table 2 and two at table 3. It does not run the proposed random draw. The same 18 addresses and stacks open three new six-seat channels. The metadata case carries `Balance.data` both on the message and inside its encoded exit.

## First redraw with earlier exit posts

Both runs start with one batch opening four six-seat tables. Five separate zero-chip exits leave 4, 5, 4 and 6 players. The next hand takes table 1 down to three. Its sixth field-wide bust goes into the close. The other tables close at the simulated cutoff. All 18 survivor exits carry their exact stack and 32 bytes of sample metadata. The new tables hold 80,000, 100,000 and 60,000 chips.

| Step                                           | Calls submitted | Sum of Forge gas | Sum of calldata bytes |
| ---------------------------------------------- | --------------: | ---------------: | --------------------: |
| Initial opens                                  |               1 |        3,359,426 |                10,052 |
| Earlier bust posts                             |               5 |        2,174,919 |                17,876 |
| A. Four closes plus three opens in one batch   |               1 |        4,082,123 |                29,252 |
| B. Four separate closes plus one opening batch |               5 |        4,526,054 |                28,884 |
| **Total with A**                               |           **7** |    **9,616,468** |            **57,180** |
| **Total with B**                               |          **11** |   **10,060,399** |            **56,812** |

Sum the calls under `testRedrawAfterBustPosts` for A and `testSeparateCloses` for B. Batching saves four submissions (36.4%) and 443,931 Forge gas (4.4%) while adding 368 calldata bytes. The totals cover the first redraw only. Neither run includes earlier registration, fees, VRF, redundant broadcasts, rejected transactions or prize claims. Timing and earlier posts are controlled inputs. Both runs use one directly signed milestone per update. The first table can finish well before the others, so B is the planning case.

## Can the consumer identify the source?

The [routing fixture](tournament-binding.t.sol) deploys a second stock proxy with a test-only consumer and a snapshot adapter. It uses a fixed expected opening and the SDK Math genesis. Two tests exercise the same-fork path.

- The proxy accepts the assigned terms, rejects a different signed amount and refuses a direct open. When the exit carries a different channel label, the hook credits the ID of the actual snapshot update. The receipt survives channel deletion. Repeating the opening or close fails.
- Two participants sign a removal with a zero-amount EXIT. The hook records the bust. The surviving participant alone signs the next close, which accounts for all 20,000 units. This is a signed snapshot experiment. It does not exercise client disconnection or SDK timers.

Both tests stage a source ID only during delegation to the stock snapshot implementation. The fixture counts receipts and amounts. It omits the tournament ledger, validation of individual stack allocations, fork adoption and poker execution. These tests run separately from the gas measurements above.

## Reproduce

Use a clean checkout at `cb539ec87270b5e552719a01fbe5ef63f13a4d87` with the project's dependencies installed, including forge-std `77041d2`, OpenZeppelin Contracts 5.0.2 and cached solc 0.8.34. The earlier SDK revision on the design branch has a different opening ABI. From the design branch root, set `SDK` to the absolute path of that separate checkout.

```sh
cp scripts/bench/tournament-gas.t.sol scripts/bench/tournament-binding.t.sol "$SDK/test/"
cd "$SDK"
forge test --offline --isolate --match-contract 'Tournament(Gas|Binding)' -vv
```

All twelve tests passed. Repeated runs of the ten gas tests produced identical measurements. Read the emitted `vm.lastCallGas().gasTotalUsed` and payload lengths. The suite's per-test totals include setup calls and proof construction. Forge 1.7.1, Osaka, via IR, 100 optimizer runs, transaction gas cap disabled.

## Scope

For the gas tests, the SDK's Math consumer accepts deposits and withdrawals without moving assets. The harness signs a synthetic one-block same-fork milestone per table. No poker execution, outbound chip authorization, cross-table checks, tournament manager or token transfers are included. Treat these as measurements of the SDK calls alone. Actual deployment still needs chain-specific transaction, block and calldata limits, realistic proof histories and fees.
