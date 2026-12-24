# Specification Governance

> **Status:** Maintained policy. Engineer approval is required for normative behavior and risk acceptance.

## 1. Authority

Engineer-approved specification statements define intent. Source code records current implementation. Tests
provide evidence. Generated reports establish structural facts. None substitutes for the others.

Agents author and maintain all substantive layers, mappings, findings, and proposed dispositions. Agents must
not silently choose unresolved behavior, mark engineer approval, edit `audit/approvals.md`, or invoke
`tools/approve.js`.

## 2. Current identities

- `REQ-<AREA>-<n>-<suffix>` — normative requirement.
- `INV-<AREA>-<n>-<suffix>` — invariant.
- `<REQ-or-INV-ID>.T<n>` — a stable planned-test row owned directly by that requirement.
- `<REQ-or-INV-ID>.T<n>.P<n>` — an independently coverable permutation of that plan.
- `UNIT-TEST-<AREA>-<n>-<suffix>` and `INTEGRATION-TEST-<AREA>-<n>-<suffix>` — implementation test obligations; their permutations append `.P<n>`.
- `OQ-SPEC-*`, `OQ-IMPL-*`, `OQ-VER-*`, `OQ-AUDIT-*` — layer-owned questions, each ending in a suffix.
- `DEF-*` — preserved legacy finding; `FIND-<AREA>-<n>-<suffix>` — new finding.

The suffix is six random Crockford Base32 characters. It is part of the immutable root identity,
not a revision or checksum. The readable area and ordinal organize the document; the random suffix
makes independently allocated IDs overwhelmingly unlikely to collide when branches are edited in
parallel. Allocate a root with `yarn spec:id:new <semantic-sequential-stem>`, for example
`yarn spec:id:new REQ-X-10`. Never invent or change the suffix by hand.

Maintained documents contain only current items. Delete withdrawn or replaced definitions
and update all maintained references in the same change; Git history records the previous state.
Do not deliberately reuse a deleted root ID. Child test-plan and permutation IDs inherit the
collision-resistant root, so they remain simple and readable:
[`INV-DA-1-TS7HX2.T1`](specification/security/data-availability.md#inv-da-1-ts7hx2.t1)
and [`INV-DA-1-TS7HX2.T1.P1`](specification/security/data-availability.md#inv-da-1-ts7hx2.t1.p1).
Two branches adding children to the same existing root are editing the same owned table and should
resolve the normal Git conflict rather than hide it behind independently random child IDs.

The token at its canonical definition is plain inline code preceded by an explicit stable anchor.
Every other concrete ID occurrence is a linked inline-code label targeting that anchor;
IDs in `verification/tests/` reports stay bare, and `yarn spec:ids:fix` strips links there. Run
`yarn spec:ids:fix` after authoring to normalize anchors and references, and
`yarn spec:ids:check` to reject legacy collision-prone IDs, undefined references, duplicate
definitions or anchors, unlinked references outside test reports, and links to the wrong definition.

Use another test-plan item (`.T2`, `.T3`) only when the requirement needs a materially different
setup, stimulus, or oracle. Variations of the same obligation are `.P1`…`.PN` under that plan item.
Do not hide several independently auditable behaviors behind one vague permutation: split them when
their coverage could differ. Append new children after the highest allocated number. An ID is
immutable until deletion; deleting a child leaves a gap, and surviving IDs are never renumbered or
reused for another behavior.

## 3. Layer contracts

### Specification

Specification documents are implementation-neutral. Each owns assumptions, dependencies, limits,
constraints, normative behavior, failures, ordering, recovery, concurrency, and adversarial behavior.

Each document starts with a compact contents menu linking every top-level section and contains dedicated
top-level assumptions/constraints, security, and verification/test-plan sections. The verification plan covers
black-box interoperability plus relevant unit/property, integration, end-to-end, boundary, failure,
retry/recovery, concurrency/race, and adversarial families with exact oracles and explicit coverage gaps. The
security section identifies protected assets, trust boundaries, threats, defenses, and residual exposure.

Every planned test states its owning requirements/invariants, setup, stimulus, exact observable
result, and exhaustive permutations or an explicit coverage rule. Each document separately records
implementation traceability and test traceability. Concrete implementation links appear only in
those non-normative traceability sections.

### Implementation

The layer is repository-shaped: every `src/` and `contracts/` file has exactly one file report at
`implementation/source/<path>.md` (source extension retained). A file report holds only what
neither the code nor the specification says: its `> **Source:**` header, one `## Requirements`
bullet per requirement the file contributes to (with an indented hand-written `Contradicts:`,
`Partial:` or `Missing:` line where the code departs from it), or a single
`No specified behavior: <reason>.` line, and its `UNIT-TEST-*` families. A sentence that restates the
code does not belong in the layer. Integration views under `implementation/views/` each name their
specification owner and hold only `INTEGRATION-TEST-*` families and a `## Gaps` section for
divergences no single file owns; requirements and design live only in the specification. Layer relationships are carried by stable IDs, never by path
equality.

Each test family is one `## <family ID>` heading: its obligation, `- Setup:` and `- Oracle:`
bullets covering the real public entry point, valid domain setup, stimulus, oracle and forbidden
effects, then one bullet per independently coverable case (`` `<family ID>.P<n>` — <case> ``),
normal, no-op, boundary, invalid, failure, recovery and interleaving variants included. One family
has one heading; new cases are added as bullets under it. Every case bullet carries a checkbox and
`verification/requirements.md` carries each requirement's tested status; both are written by
`yarn spec:ids:fix` from the verification test bullets, checked by `yarn spec:ids:check`, and never
typed by hand. No author writes `Covered`.

### Verification

The layer is repository-shaped: every test file with executable declarations has exactly one report
at `verification/tests/<path>.md`; fixtures, harness code, utilities, runners, and configuration
are support code, not evidence units. Each report has a short overview and one bullet per
declaration, naming it and listing the permutation IDs that declaration covers **in full** —
the permutation is the unit of evidence (root test IDs only name the family and are never
assignable), partial credit is never recorded, each permutation is judged independently (siblings
left unassigned are the tracked gap, not a reason to withhold an earned assignment), and a
permutation ID may be assigned to at most one test declaration across the whole tree. Tests with
no assigned ID stay listed and are reported by static analysis. See `verification/README.md` for
the template and assignment rules. The layer also holds `verification/requirements.md`, one block
per requirement with its tested specification cases, derived from those bullets by
`yarn spec:ids:fix`.

A listed test ID is an exact mapping claim for that declaration; file and directory links map no
tests.

Obsolete compatibility permutations do not remain in maintained documents. Delete them, keep only
the exact current obligations, and update their mappings. Coverage reports count every maintained
permutation.

### Audit

Audit documents contain current semantic assessment, not history. They inspect specification neutrality and
completeness, implementation conformance and unit sufficiency, system verification boundaries and oracles,
security completeness, open findings/questions, and engineer approval.

## 4. Questions, findings, and decisions

Every open question has one primary layer, owning IDs/documents, affected cross-layer links, alternatives,
blocking effect, and requested engineer decision. Cross-reference rather than duplicate. When resolved, move
the decision into its owning document with provenance, strongest rejected alternative, consequences, and
affected layers; remove it from the open register while preserving its ID.

A demonstrable defect or omission is a finding, not a question. It remains open until its owning
specification, implementation, verification, and audit path is corrected or explicitly accepted.

## 5. Approvals and staleness

The shared graph computes a normalized fingerprint for every auditable item and dependency closure. A
requirement or planned test fingerprints its complete owning document, so changes to surrounding assumptions,
constraints, security analysis, or test plans cannot leave its approval apparently current. Implementation
implementation plans also depend on linked source; every plan depends on its exact mapped test declarations. Generated output,
formatting, approval fields, timestamps, and absolute paths are excluded. Real semantic fields, source, test
declarations, mappings, planned tests, questions, and findings are included.

Two registers carry engineer authority, both hash-bound and both stale-on-edit:

- **Document review** — `audit/review-state.json`, written only by
  `SPEC_REVIEWER="Name" node docs/spec/tools/review.js <file...>`; projected into
  `generated/pending-review.md`. A maintained document is pending until reviewed and returns to
  pending (stale) on any later edit.
- **Requirement approval** — only `audit/approvals.md` establishes engineer approval. An engineer invokes
  `SPEC_APPROVER="Name" node docs/spec/tools/approve.js <ID>`. A missing or unequal fingerprint means
  `Approval pending` or `Approval stale`; dependent audit paths are stale transitively. Code review remains the
  authorization boundary because repository writers can technically edit the register.

## 6. Generated analysis

All reports are projections of one shared documentation graph built from maintained docs, source, contracts,
tests, questions, findings, and approvals. Reports never generate substantive documentation.

`yarn spec:refresh` regenerates and checks all reports. It succeeds with visible completeness queues.
`yarn spec:refresh:strict` additionally fails on every unresolved structural gap, unaccounted source/test,
blocking question/finding, or absent/stale approval.

Static analysis cannot prove semantic correctness, sound oracles, conformance, or security. Agents assess
those claims; engineers approve them.

## 7. Atomic change review

Every implementation PR identifies affected IDs before changing behavior; updates specification,
implementation mirrors, planned tests, exact test mappings, questions/findings, and audit assessment in the same
change; reruns affected evidence; regenerates reports; and exposes every remaining gap. A required engineer
decision blocks implementation. A PR is not acceptable with a new or newly affected unresolved gap.

Run `yarn spec:impact` before committing to analyze the working tree, `yarn spec:impact --staged` for the
exact staged change, or `yarn spec:impact --base <merge-base-ref>` during PR review. The analyzer follows
changed specification documents, mirrors, source/contracts, planned tests, verification documents, and exact test
declarations through the shared graph and prints every requirement/invariant that must be semantically
rechecked, plus its planned tests and mapped tests. A changed `src/`, `contracts/`, or `test/` file with no path to a
requirement is a blocking traceability gap.

A current source report may declare `> **Replaces:**` followed by a removed source path in backticks when the prior report had no obligation IDs. The checker requires that report to identify an existing source and link live requirement IDs. This declaration cannot replace IDs that existed in the prior report. A removed source or test whose every ID was deleted, or whose retained ID records carry `**Deleted:** <reason>`, is listed for review and does not block; an ID the prior revision never defined is not a deletion, and a live record that still names a deleted ID blocks. Deleted test reports retain their impact through surviving planned-test IDs; deleted support files retain valid prior coverage-ignore reasons. A test report may identify affected requirements without assigning a Covers permutation: this accounts for change impact, not full test coverage.

Agents inspect every reported path, update the maintained layers and current audit, and rerun the mapped
evidence. If the intended behavior is ambiguous, they raise the appropriate open question and ask an engineer;
they do not guess. A changed linked plan, source, or test changes its fingerprint, so the aggregate path reads
`Reverification required` automatically. Preserve the old approval record as provenance: agents never edit it
to simulate pending status. An engineer approves the reviewed final fingerprint again.

Git and the PR are the historical record. Do not add a second change-review ledger to this tree.
