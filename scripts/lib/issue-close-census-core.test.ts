// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { digestAt, readSnapshot } from "./census-digest.js";
import { git, lined, setUpCensus } from "./issue-close-census-testkit.ts";
import {
	faults,
	readDenyReason,
	shared,
	verdict,
} from "./issue-close-testkit.ts";

setUpCensus();

describe("the census rows it reads over a measured core's closure", () => {
	it("denies a close whose commit changed only the core a measured wrapper composes (#3129)", () => {
		const wrapper = "scripts/guard-three.js";
		const core = path.join(shared, "scripts/lib/three.js");
		fs.mkdirSync(path.dirname(core));
		fs.writeFileSync(
			path.join(shared, wrapper),
			'const { decide } = require("./lib/three.js");\n',
		);
		fs.writeFileSync(core, "module.exports = { decide: () => null };\n");
		fs.writeFileSync(
			path.join(shared, "scripts/instruction-surface-anchors.json"),
			JSON.stringify({
				guards: {
					[wrapper]: {
						digest: digestAt(readSnapshot(shared, "HEAD"), wrapper),
					},
				},
			}),
		);
		git("add", "-A");
		git("commit", "-qm", "anchor the wrapper");
		fs.writeFileSync(
			core,
			'module.exports = { decide: () => ({ deny: "no" }) };\n',
		);
		git("commit", "-qam", "Deny in the core (#12)");
		git("update-ref", "refs/remotes/origin/main", "HEAD");
		expect(readDenyReason("gh issue close 12", lined)).toContain(
			`  ${wrapper}\n`,
		);
	});

	const core = "scripts/lib/four.js";
	const lib = (name: string) => path.join(shared, "scripts/lib", name);
	const anchorCoreReachingDeeper = () => {
		fs.mkdirSync(lib(""));
		fs.writeFileSync(
			lib("four.js"),
			"module.exports = { decide: () => null };\n",
		);
		fs.writeFileSync(
			lib("four-host.js"),
			'const { refusal } = require("./deeper.js");\nmodule.exports = { buildHostPorts: () => ({ refusal }) };\n',
		);
		fs.writeFileSync(
			lib("deeper.js"),
			'module.exports = { refusal: () => readRuleTextOr("deep", "x") };\n',
		);
		fs.writeFileSync(
			lib("guard-cores.json"),
			JSON.stringify({
				PreToolUse: [
					{
						name: "four",
						core: "four.js",
						tools: "Bash",
						failure: "open",
						host: "four-host.js",
					},
				],
			}),
		);
		fs.mkdirSync(path.join(shared, "docs/agents/rules"), { recursive: true });
		fs.writeFileSync(
			path.join(shared, "docs/agents/rules/deep.txt"),
			"Deep.\n",
		);
		fs.writeFileSync(
			path.join(shared, "scripts/instruction-surface-anchors.json"),
			JSON.stringify({
				guards: {
					[core]: { digest: digestAt(readSnapshot(shared, "HEAD"), core) },
				},
			}),
		);
		git("add", "-A");
		git("commit", "-qm", "anchor the core");
	};

	it("denies a close whose commit reworded only a rule a measured core's host reaches through a deeper lib (#3167)", () => {
		anchorCoreReachingDeeper();
		fs.writeFileSync(
			path.join(shared, "docs/agents/rules/deep.txt"),
			"Deeper.\n",
		);
		git("commit", "-qam", "Reword the deep rule (#12)");
		git("update-ref", "refs/remotes/origin/main", "HEAD");
		expect(readDenyReason("gh issue close 12", lined)).toContain(`  ${core}\n`);
	});

	it("denies a close whose commit changed only a module deep in a measured core's closure (#5943)", () => {
		anchorCoreReachingDeeper();
		fs.writeFileSync(
			path.join(shared, "docs/agents/rules/deeper.txt"),
			"Deeper.\n",
		);
		git("add", "-A");
		git("commit", "-qm", "Add the deeper rule");
		fs.writeFileSync(
			lib("deeper.js"),
			'module.exports = { refusal: () => readRuleTextOr("deeper", "x") };\n',
		);
		git("commit", "-qam", "Print the deeper rule (#12)");
		git("update-ref", "refs/remotes/origin/main", "HEAD");
		expect(readDenyReason("gh issue close 12", lined)).toContain(`  ${core}\n`);
	});

	it("denies a close whose commit changed only the core manifest a measured core's host comes from (#5943)", () => {
		anchorCoreReachingDeeper();
		fs.writeFileSync(
			lib("guard-cores.json"),
			JSON.stringify({
				PreToolUse: [
					{ name: "four", core: "four.js", tools: "Bash", failure: "open" },
				],
			}),
		);
		git("commit", "-qam", "Drop the host (#12)");
		git("update-ref", "refs/remotes/origin/main", "HEAD");
		expect(readDenyReason("gh issue close 12", lined)).toContain(`  ${core}\n`);
	});

	it("allows a close whose commit added a module no measured row reaches (#5943)", () => {
		anchorCoreReachingDeeper();
		fs.writeFileSync(lib("unrelated.js"), "module.exports = {};\n");
		git("add", "-A");
		git("commit", "-qm", "Add an unrelated module (#12)");
		git("update-ref", "refs/remotes/origin/main", "HEAD");
		expect(verdict("gh issue close 12", lined)).toBe("allow");
		expect(faults).toEqual([]);
	});
});
