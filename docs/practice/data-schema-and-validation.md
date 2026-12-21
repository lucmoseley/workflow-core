# data-schema-and-validation

Researched: 2026-12-11

## Ids for records minted on concurrent branches

- Never mint an id as max+1 on a branch: two branches from one state mint the same id. Rails moved migrations to UTC timestamps "to as good as eliminate the problem of multiple migrations getting the same version assigned in different branches" (github.com/rails/rails, 2-1-stable activerecord/CHANGELOG); log4brains dropped `NNNN` numbering for `YYYYMMDD-slug` over merge conflicts (github.com/thomvaill/log4brains README and ADR 20201016); Beads replaced `bd-1` with short hash ids (github.com/steveyegge/beads CHANGELOG) [named expert].
- Mint from no shared counter: a central minter such as the tracker number (towncrier names fragments by issue, github.com/twisted/towncrier docs/tutorial.rst), a random name (changesets: the id "merely needs to be a unique hash to avoid git conflicts", packages/write/src/index.ts) or a time prefix [named expert]. UUIDv7 and ULID need no coordination but run 26–36 characters, long for a commit trailer (RFC 9562 [standard or field body]; github.com/ulid/spec [named expert]).
- No source renumbers after a collision. Every switch kept old ids valid and changed only how a new one is minted [named expert, the sources above].
- One JSON Lines file edited in place merges safely only through an id-aware merge. git's `merge=union` keeps both versions of a line two branches changed, with no conflict marker, and leaves lines in random order (git Documentation/gitattributes.adoc) [standard or field body]. A custom merge driver lives in each clone's git config. Django and Alembic instead detect two heads after a merge and refuse until a merge record joins them (django docs/topics/migrations.txt; alembic docs) [named expert].
- In this repo: the rulings register mints `R<ticket>-<k>` from the ticket in hand, with `k` drawn from a mint ledger every session on the machine shares, and the lander and a session's land merge the register and key list row by row in plugin code, so no clone needs a driver installed.

## Correcting a record in an append-only register

- An accepted record is not edited: a correction is a new record that supersedes it, and the old one keeps its text with a superseded status linking its successor. AWS: "When the team accepts an ADR, it becomes immutable" and a new one supersedes it (docs.aws.amazon.com/prescriptive-guidance/latest/architectural-decision-records/adr-process.html); Azure Well-Architected: "Don't go back and edit accepted records" (learn.microsoft.com/azure/well-architected/architect-role/architecture-decision-record); GDS lets an unimplemented record be updated, an implemented one only superseded (gds-way.digital.cabinet-office.gov.uk/standards/architecture-decisions.html) [named expert].
- In this repo: a mislabelled rulings-register entry is corrected by `record-ruling.mts --supersedes`, the statement unchanged unless the entry joins two kinds and splits into one per kind (R7906-2).

## Form checks and tree checks on a path reference

- Validate in two layers: syntactic (type, format, length) and semantic (the value makes sense in its context). OWASP's Input Validation Cheat Sheet and MDN both name the split; the UK NCSC puts syntax in a strict parser and meaning in a separate schema check (cheatsheetseries.owasp.org Input_Validation_Cheat_Sheet; developer.mozilla.org Web/Security/Defenses/Input_validation; ncsc.gov.uk securing-http-based-apis/4-input-validation) [standard or field body].
- A file of path references is parsed for form only; whether each path names a real file is a separate check run where the tree is at hand. GitHub's CODEOWNERS parser skips a line of bad syntax and flags it, and GitLab's does not check patterns against the repository's files, an existence check being asked for as its own validation (docs.github.com about-code-owners; gitlab.com/gitlab-org/gitlab/-/issues/520107) [standard or field body].
- In this repo: `parseRegister` tests a `governs` element's form only; the rulings writers test each element against the work tree when they write it (#8375).
