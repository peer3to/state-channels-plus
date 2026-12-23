# AuditResultStorage.ts

> **Source:** [src/storage/AuditResultStorage.ts](../../../../../../src/storage/AuditResultStorage.ts)

## Requirements

- [`REQ-DSTORE-4-S6F2M4` (Audit results survive a proof replacement)](../../../../specification/storage/dispute-evidence.md#req-dstore-4-s6f2m4)
- [`REQ-STOR-4-MF6FT6` (Obligation-bounded retention)](../../../../specification/storage/durability.md#req-stor-4-mf6ft6)

## UNIT-TEST-AUDIT-RESULT-STORAGE-1-1TDVSQ

Audit results by fork

- Setup: Add snapshot hashes to two forks, add one twice, and delete one fork
- Oracle: Each fork returns its own hashes, each once; a fork with none returns an empty list; a deletion leaves the other fork

- [ ] `UNIT-TEST-AUDIT-RESULT-STORAGE-1-1TDVSQ.P1` — added hashes are read back for their fork, each once
- [ ] `UNIT-TEST-AUDIT-RESULT-STORAGE-1-1TDVSQ.P2` — a fork with no results returns an empty list
- [ ] `UNIT-TEST-AUDIT-RESULT-STORAGE-1-1TDVSQ.P3` — a deletion removes one fork's results alone
