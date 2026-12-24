# Block-Confirmation Pipeline

> **Specification subject:** [Block Intake, Validation, and Commitment Pipeline](../../../../specification/block-progression/block-processing.md)

## INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H

Source checks across actual RPC and normal processing

- Setup: Eligible/unknown peers, real sync responses, held execution, actual membership changes; blocks of the current, a left, a disputed and an unknown fork.
- Oracle: Exact accepted source counts, retained values, progress, supplier consequence and cleanup in each variation.

- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P3` — a real slash rejects the next supplier copy without changing held honest work
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P6` — one supplier's nonce-variant signatures cannot spend another participant's allowance and blacklist it as a double signer
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P7` — observed slash removes cached eligibility before the next stored network copy
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P8` — an authoritative slash refresh discards a cache-miss copy without sync
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P9` — a pending join cache miss refreshes from chain before stored-copy admission without sync
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P10` — a delivered pending join event admits the first network copy without another read
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P15` — stored block survives malformed confirmations from one eligible network supplier
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P16` — malformed required signed evidence reaches objective dispute verification and kills its committed dispute without a synthetic network source
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P17` — ingest rejects a block confirmation with a forged author signature
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P18` — ingest cuts both an eligible relayer and the author of an outsider-authored block
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P19` — unknown-fork block that arrived after the current fork was in place: only the sender is asked; its latest-fork proof is of another fork, so it is blacklisted; the author is kept
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P20` — local reduction still recovers the fork when the raced block is on yet another unknown fork, whose sender proves only the latest fork and is blacklisted
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P21` — cuts both an eligible relayer and the outsider author; the victim spectator aborts, because the relayer is a participant
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P22` — repeated stored network copies from one source while the first merge is held: a copy that fills the source's quota with distinct eligible signers adds exactly the missing signature; signature variants of the held source add none and blacklist it
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P23` — junk from one queued source cannot crowd out honest signatures; ordinary validation punishes only the bad supplier and completes the block
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P24` — an unknown-source copy that arrives while a sync toward its sender runs asks for its own proof; the valid proofs leave the sender absent, so it is blacklisted with nothing queued
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P25` — failed ingress sync ends intake with a counted close of its sender, no blacklist and no queued triggering block
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P26` — successful ingress sync of a sender that stays absent from the membership: the sender is blacklisted and the triggering copy is not queued
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P27` — a later spectator that never held the block's old fork gets a replayed block of it: only the replayer is asked; its latest-fork proof is of another fork, so the replaying participant is blacklisted and the spectator aborts
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P28` — an observed dispute keeps both queued blocks of its fork queued before any queue timeout or reduction
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P29` — a spectator that left the fork gets a block on it after the grace period: the sender is blacklisted with no sync request and the spectator aborts
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P30` — a participant whose retained proof of a left fork is full at the block bound gets a new-height block on it after the grace period: judged as an old-fork block, the sender is blacklisted with no sync request
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P31` — a posted snapshot pruned the new fork's block zero inside the grace time: the grace period is over and the sender of an old-fork block is blacklisted
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P32` — a spectator's unknown-fork block that arrived before its fork change and is probed after it: the sender proves only the successor, so it is blacklisted and the spectator aborts
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P33` — a spectator asks an outsider for a missed block it sent; the valid proof carries the block above the final point and leaves the outsider no participant at it: blacklisted with no strike, the spectator stays `SYNCED`
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P34` — an outsider re-sends a spectator a block it holds: no sync, no blacklist, no strike
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P35` — a spectator asks an outsider for an unknown block it authored at the tip height; the valid proof holds another block there and leaves the outsider no participant: blacklisted with no strike, the block is not taken
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P36` — a spectator asks an outsider for a missed block it sent; the valid proof ends below the block's height: blacklisted with no strike, the spectator stays `SYNCED`
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P37` — a spectator's expiry probe gets a proof that carries the block as an intermediate block of a final run: the source has no blacklist and no strike, the spectator stays `SYNCED`
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P38` — a spectator's expiry probe of a leaver's exit block gets a proof that carries it as final history: the leaver has no blacklist and no strike, the spectator stays `SYNCED`
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P39` — a spectator's expiry probe asks a pending joiner for a block from before its join; the valid proof leaves the joiner no participant at it: blacklisted with no strike, the spectator aborts
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P40` — a spectator asks an outsider for a missed block it sent; the proof does not decode: blacklisted with no strike, the spectator stays `SYNCED`
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P41` — a participant asks an outsider for an unknown block it authored at the tip height; the valid proof leaves the outsider no participant: blacklisted with no strike, the participant stays `PARTICIPATING`
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P42` — a participant's expiry probe asks the other participant for its queued block; the proof does not verify: blacklisted with no strike, the requester stays `PARTICIPATING`
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P43` — a participant asks an outsider for an unknown block it authored; the outsider answers with more milestone snapshots than milestones: blacklisted with no strike, the participant stays `PARTICIPATING`
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P44` — a participant asks an outsider for an unknown block it authored; the outsider answers with more bytes than a sync answer may have, no sync payload: rejected for the size before decoding, blacklisted with no strike, the participant stays `PARTICIPATING`
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P45` — a participant asks an outsider for an unknown block it authored; the outsider's answer, within the size limit, names the same bytes many times: rejected as undecodable, blacklisted with no strike, the participant stays `PARTICIPATING`
- [x] `INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P46` — a participant asks an outsider for an unknown block it authored; the outsider's answer, within the size limit, claims 8 million messages it does not hold: rejected as undecodable, blacklisted with no strike, the participant stays `PARTICIPATING`
