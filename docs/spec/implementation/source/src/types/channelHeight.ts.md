# channelHeight.ts

> **Source:** [src/types/channelHeight.ts](../../../../../../src/types/channelHeight.ts)

## Requirements

- [`REQ-SYNC-6-0SX5EG` (Canonical merge)](../../../../specification/peer-communication/synchronization.md#req-sync-6-0sx5eg)
- [`REQ-LIF-17-9A230C` (Following chain snapshots)](../../../../specification/settlement/lifecycle.md#req-lif-17-9a230c)

## UNIT-TEST-CHANNEL-HEIGHT-1-Z2TFTC

Inbound height decides before block height

- Setup: Compare pairs of heights with `isHigher`
- Oracle: The higher inbound height wins; block height decides only an equal inbound height; equal heights are not higher

- [ ] `UNIT-TEST-CHANNEL-HEIGHT-1-Z2TFTC.P1` — a higher inbound height with a lower block height is higher
- [ ] `UNIT-TEST-CHANNEL-HEIGHT-1-Z2TFTC.P2` — an equal inbound height with a higher block height is higher
- [ ] `UNIT-TEST-CHANNEL-HEIGHT-1-Z2TFTC.P3` — equal heights are not higher in either direction
