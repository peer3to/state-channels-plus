# BlockUtils.sol

> **Source:** [contracts/V1/StateChannelDiamondProxy/utils/BlockUtils.sol](../../../../../../../../contracts/V1/StateChannelDiamondProxy/utils/BlockUtils.sol)

## Requirements

- [`REQ-SP-4-NCSEX4` (Every fork has one deterministic genesis block at height zero)](../../../../../../specification/disputes/state-proofs.md#req-sp-4-ncsex4)
- [`INV-HIST-5-B4A6E3` (A block's inboundHeight equals the inbound height of the snapshot it commits to)](../../../../../../specification/protocol-model/history-and-commitments.md#inv-hist-5-b4a6e3)
- [`REQ-DIS-18-46V55N` (Reduction ranks the surviving views by the highest final block, then by the…)](../../../../../../specification/disputes/disputes.md#req-dis-18-46v55n)
- [`REQ-SP-7-70EMAT` (In the retained region, verification checks consecutive heights, hash links,…)](../../../../../../specification/disputes/state-proofs.md#req-sp-7-70emat)
  Partial: `_tryDecodeBlock` cannot judge a block whose decode budget plus the rest of the check exceeds the per-transaction gas cap ([`FIND-DECODE-2-CZ3FE5`](../../../../../../audit/open-findings.md#find-decode-2-cz3fe5)).
