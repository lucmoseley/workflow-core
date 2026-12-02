# One loaded copy of the machine-mirrored rules

This repo does not stop workflow-core and adopter sessions on the founder's machine loading the machine-mirrored rules twice (#6189). The rules are "Removal means gone", "Leading practice" and "Reports and paid data". They load once from `~/.claude/CLAUDE.md` and once from the repo copy: `docs/working-contract.md` here, `.claude/workflow-core.md` in an adopter.

## Why this is out of scope

Each copy has a reach the other lacks. #5344 (how the plugin ships the founder's machine rules) settled this in rulings 3 to 5:

- **The machine copy** reaches directories that are not adopters: claude-plugins, notes, teachspace-mantahostels and ad-hoc directories. The founder's goal in #2258 (the Leading practice spec), user story 6, is that the rule reaches them too.
- **The repo copy** reaches adopters on other machines. It is also the text `npm run check:settings` holds the machine copy to.

Ruling 4 priced the double load and accepted it: about 3.4 KB, roughly 850 tokens a session. #6183 (the per-turn context-weight study) found the time cost negligible, because the copy is read from cache.

Drift is already handled. `check-user-settings-drift.js` compares each machine section with its contract section word for word, ignoring the guard-registry markers. `adopter-rule-copies.test.ts` pins the adopter template to the contract.

A skip guard cannot work. `CLAUDE.md` imports are static, and no hook can remove text that has already loaded.

The one design that would leave a single copy is to move the machine sections out of `~/.claude/CLAUDE.md` and into a machine `SessionStart` hook. The hook would inject them only where no `.claude/workflow-core.json` exists and the directory is not workflow-core. It was turned down for three reasons:

- It adds a hook and a drift source to save about 1k cache-read tokens a turn.
- In non-adopter directories the rules would arrive as hook context rather than as `CLAUDE.md` instructions.
- It needs `check:settings` to read a new source.

Revisit if the mirrored sections grow enough that the cache-read tokens show up in a measured cost study, or if Claude Code gains conditional or deduplicated memory imports.
