// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildBash,
	dir,
	emission,
	emptyRepo,
	type Payload,
	repoAtDir,
} from "./lib/guard-dispatch-testkit.ts";
import { gitIn } from "./lib/repo-tree-testkit.ts";
import { readRuleText } from "./lib/rule-text.js";

describe("the dot-read and wide-read cores through the hook line (#2791)", () => {
	it("leads a recursive grep at the payload's cwd with git's own expansion of the root, the heavy-tree rule beside it", () => {
		repoAtDir(emptyRepo);
		const git = (...args: string[]) => gitIn(dir, ...args);
		fs.mkdirSync(path.join(dir, "app"));
		fs.writeFileSync(path.join(dir, "app", "a.ts"), "x\n");
		fs.writeFileSync(path.join(dir, ".gitignore"), "scripts\nconfig/\n");
		git("add", "app/a.ts", ".gitignore");
		const out = emission({
			...buildBash({ command: "grep -rn PAT ." }),
			cwd: dir,
		});
		expect(out.permissionDecision).toBeUndefined();
		expect(out.additionalContext).toMatch(
			/^grep -rn PAT \.gitignore app\n\nThat is your search with its root expanded/,
		);
		expect(out.additionalContext).toContain(
			readRuleText("heavy-tree-search").trim(),
		);
	});

	it("passes rg at the root silent and warns on grep there, in default, acceptEdits and auto mode alike (#7229)", () => {
		repoAtDir(emptyRepo);
		const git = (...args: string[]) => gitIn(dir, ...args);
		fs.writeFileSync(path.join(dir, "a.ts"), "x\n");
		git("add", "a.ts");
		const run = (command: string, mode?: string) =>
			emission({
				...buildBash({ command }),
				cwd: dir,
				...(mode ? { permission_mode: mode } : {}),
			});
		for (const mode of [undefined, "acceptEdits", "auto"]) {
			expect(run("rg PAT .", mode), `rg in ${mode ?? "default"}`).toBeNull();
			expect(
				run("grep -rn PAT .", mode)?.additionalContext,
				`grep in ${mode ?? "default"}`,
			).toMatch(
				/^grep -rn PAT a\.ts[^\n]*\n\nThat is your search with its root expanded/,
			);
		}
	});

	it("warns once on a whole-file Read, measured on disk against the env's threshold and latched under the project", () => {
		const file = path.join(dir, "big.md");
		fs.writeFileSync(file, "x".repeat(1001));
		const call: Payload = {
			session_id: "s1",
			hook_event_name: "PreToolUse",
			tool_name: "Read",
			tool_input: { file_path: file },
		};
		const env = { WFC_WIDE_READ_TOOL_BYTES: "1000" };
		expect(emission(call, env).additionalContext).toContain(
			`This \`Read\` pours a whole file into context: ${file}, 1001 characters`,
		);
		expect(emission(call, env)).toBeNull();
	});
});
