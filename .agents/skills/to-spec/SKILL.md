---
name: to-spec
description: "Turn the current conversation into a spec and publish it to the project issue tracker: no interview, just synthesis of what you've already discussed."
disable-model-invocation: true
---

This skill takes the current conversation context and codebase understanding and produces a spec. Do NOT interview the user; just synthesize what you already know.

The issue tracker and triage label vocabulary should have been provided to you. If not, tell the user to run `/setup-matt-pocock-skills`.

## Process

1. Explore the repo to understand the current state of the codebase, if you haven't already. Use the project's domain glossary vocabulary throughout the spec, and respect any ADRs in the area you're touching.

2. Sketch out the seams at which you're going to test the feature. Existing seams should be preferred to new ones. Use the highest seam possible. If new seams are needed, propose them at the highest point you can. The fewer seams across the codebase, the better - the ideal number is one.

Where research leaves the seams open, check with the user that they match their expectations.

3. Write the spec using the template below, then publish it to the project issue tracker. Apply the `ready-for-agent` triage label - no need for additional triage.

Every issue you file carries a `Rulings:` line naming the rulings-register entries (`.claude/rulings/register.jsonl`) on its subject: `Rulings: R<n>[, R<n>…]`; a departure from an evidence entry as `R<n> departed — superseded|modified|distinguished: <reason>`; or `Rulings: none — keys checked: <key>[, <key>…]`. Declare its subject keys on a `Keys:` line and the paths it governs on a `Paths:` line. An entry labelled binding on its goal (a yes to a recommended option) binds only on the goal, limit or preference it settles: depart from its means as `R<n> departed from its means — <effect>: <reason>`, the reason naming the goal kept. Any other binding entry, and such an entry's goal, is never departed from, narrowed or excepted: only a round asking the founder to reverse it gets past one; where goal and means cannot be told apart, treat it all as goal. `file-issue.js` refuses a line that leaves an entry out. Filing a spec first writes the whole in-force ruling set to a file: one fresh read-only subagent reads it against the draft, never you, as the filing's printed instruction says; then re-run with the `--rulings-read <digest>` it names.

<spec-template>

## Problem Statement

The problem that the user is facing, from the user's perspective.

## Solution

The solution to the problem, from the user's perspective.

## User Stories

A LONG, numbered list of user stories. Each user story should be in the format of:

1. As an <actor>, I want a <feature>, so that <benefit>

<user-story-example>
1. As a mobile bank customer, I want to see balance on my accounts, so that I can make better informed decisions about my spending
</user-story-example>

This list of user stories should be extremely extensive and cover all aspects of the feature.

## Implementation Decisions

A list of implementation decisions that were made. This can include:

- The modules that will be built/modified
- The interfaces of those modules that will be modified
- Technical clarifications from the developer
- Architectural decisions
- Schema changes
- API contracts
- Specific interactions

Do NOT include specific file paths or code snippets. They may end up being outdated very quickly.

Exception: if a prototype produced a snippet that encodes a decision more precisely than prose can (state machine, reducer, schema, type shape), inline it within the relevant decision and note briefly that it came from a prototype. Trim to the decision-rich parts, not a working demo, just the important bits.

## Testing Decisions

A list of testing decisions that were made. Include:

- A description of what makes a good test (only test external behavior, not implementation details)
- Which modules will be tested
- Prior art for the tests (i.e. similar types of tests in the codebase)

## Out of Scope

A description of the things that are out of scope for this spec.

## Further Notes

Any further notes about the feature.

## Values

The house and untraced values the spec relies on, one per line, each with its kind: `house: #N` names the ruling that made it a house decision; `untraced` marks a value with neither a source nor a house decision behind it. A sourced value is not listed; it keeps its source inline. Carry over each value's kind when lifting it from a brief or resolution. Write `none` where nothing is house or untraced.

- <value> — house: #N
- <value> — untraced

## Machinery assessment

Only where the spec adds a machinery unit a session pays for on every ticket — a hook entry or core, a commit-path row, a `.husky/` step, a line `resolve-ticket.js` requires or a refusal `file-issue.js` makes. One bullet per field `scripts/lib/rule-text.sh machinery-assessment` prints: Observed faults (by issue number), Overlap, T, c / I with the severity class, Verdict, Form, Review (a date and a success test). A ticket split from the spec carries its own unit's section: `scripts/check-machinery-assessment.mts` refuses the commit registering the unit unless a ticket its message cites carries one.

</spec-template>
