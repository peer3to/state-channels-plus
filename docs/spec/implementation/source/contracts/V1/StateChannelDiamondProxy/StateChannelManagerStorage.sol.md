# StateChannelManagerStorage.sol

> **Source:** [contracts/V1/StateChannelDiamondProxy/StateChannelManagerStorage.sol](../../../../../../../contracts/V1/StateChannelDiamondProxy/StateChannelManagerStorage.sol)

## Requirements

- [`INV-CONTRACT-ARCH-1-TWQHTM` (Single logical state)](../../../../../specification/enforcement/contracts.md#inv-contract-arch-1-twqhtm)
- [`REQ-LIF-8-2HDG3A` (Enumerable open-channel lifecycle)](../../../../../specification/settlement/lifecycle.md#req-lif-8-2hdg3a)
- [`REQ-LIF-13-0MH9JW` (A clean close leaves no channel state)](../../../../../specification/settlement/lifecycle.md#req-lif-13-0mh9jw)
- [`REQ-CONTRACT-ARCH-3-GEGD78` (Internal-call confinement)](../../../../../specification/enforcement/contracts.md#req-contract-arch-3-gegd78)
- [`REQ-ENFSM-2-G4HBKG` (Adapter confinement)](../../../../../specification/enforcement/execution-and-consumer.md#req-enfsm-2-g4hbkg)

## UNIT-TEST-MANAGER-STORAGE-1-ET3GPF

Layout stability

- Setup: Compile-time layout snapshot comparison
- Oracle: Layout matches the committed reference; changes are deliberate migrations

- [ ] `UNIT-TEST-MANAGER-STORAGE-1-ET3GPF.P1` — storage-layout diff gate
