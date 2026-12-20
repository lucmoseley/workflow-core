# Comment kinds

A comment in code is refused unless it is one of the eight kinds below (workflow-core#5455). A directive a tool reads is code, not a comment, and is not judged here: a JSDoc type annotation `checkJs` reads, a pragma such as `@vitest-environment`, the hook shim's mark, a guard's `DENIES-THROUGH: <path>` line, which `scripts/lib/deny-capable.js` reads, a `code-edges loads: <path> [<key>]` line in JS, TypeScript or shell and a `code-edges caller: <name>…` line in shell, which the verdict proof's walk reads, and a plugin checker's marker (`full-sweep-only:`, `Unbuilt caller: <path>`, a `<name>-exempt:` opt-out) followed by a bare pointer and nothing else, and a line opening on a marker the adopter's own checker reads, each declared as one word in `commentMarkers` in `.claude/workflow-core.json` (`"commentMarkers": ["@encodes"]`; workflow-core#5709). <!-- ruling:R7738-848 -->

**Tie rule: where you are unsure whether a comment is its kind, it is not, and the comment dies.** <!-- ruling:R7738-848 -->

| Kind | Keep it only when | Its form |
|---|---|---|
| K1 licence | it is a licence or copyright notice | an SPDX or copyright line at the top of the file |
| K2 forced from outside | it states a fact about something outside this repo that the code must obey and cannot reshape: an API's limit, a platform's quirk, a dependency's bug | it is at most two lines, and one of them names its source: a URL, other than a link behind a `#N` pointer, or a dependency in the manifest, in backticks as the manifest spells it. On a mixed comment the outside fact stays and the choice we built on it is cut |
| K3 suppression | it silences a lint rule that is style-only or faulty | the tool's own suppression naming the rule (`biome-ignore`, `noqa`, `shellcheck disable`). A suppression of a correctness rule is refused: fix the code. A `Stryker disable` clearing a mutant no test can kill is a faulty finding: a `//` or `/* */` comment whose value is `Stryker disable [next-line] <mutators|all>: <reason>`, spelt as Stryker reads it, refused with no reason after the colon |
| K4 outside contract | a party outside the repo relies on what it documents: an adopter importing the export, a hook runner, a person at the CLI, a tool reading the output | it sits on that export, entry point or output: a usage block, a hook's input and output, an exported function's behaviour. Atop a file, it is a usage block: a line invokes the file (its run or `source` line, a `require` or import of it, a call of its name), and no line cites an issue |
| K5 issue or RFC pointer | a reader would otherwise undo the code's shape, and the issue or RFC says why | the bare `#N` or RFC link, with no reasoning beside it. A test pinning the behaviour may cite the same `#N` beside its descriptive title |
| ADR pointer | as K5, for a decision recorded as an ADR | the bare `ADR-NNNN`, resolving to a file in `docs/adr/` |
| Value derivation | a chosen value (a threshold, a size, a timeout) whose origin its name cannot carry | one line on the constant holding the `#N` with the detail and one of `measured` and the figure, `guess`, or `ruled, #N Qk` for a house value, `Qk` the round that set it |
| Ruling anchor | the line states a rule a rulings-register entry or a delegated decision governs, and the anchor commit check must see a change to it (workflow-core#8175) | a trailing `ruling:R<id>` comment and nothing else, one token per id, in the line-comment syntax of the file; a line that cannot take a trailing comment without changing its content takes none |

A comment's form alone does not make it its kind: a URL that forces nothing is not K2, a doc comment on an export nothing outside the repo uses is not K4, and a `#N` no reader would undo the code without is not K5. <!-- ruling:R7738-853 -->

**What these refuse, most often:** what the code does; why our own code is shaped this way; a file header giving what the file is, its why or its ticket; a rejected alternative; a `TODO`; commented-out code.

**What replaces a refused comment:** nothing, or the name, type, test or check that can carry it, with the reasoning on the issue.
