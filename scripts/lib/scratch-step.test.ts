import { describe, expect, it } from "vitest";
import { scratchStepRefusal } from "./scratch-step.mts";

const FILE = "/home/u/repo/.claude/tmp/pin-rationale-4d5e6849.js";

describe("scratchStepRefusal (#8276)", () => {
	it.each([
		[
			"#8030's comment",
			`**Waiting on the founder: one edit.**\n\nFounder step: \`! node ${FILE}\` — replaces only the clause, and checks the result still parses.\n\n**Left:** once that runs, re-copy the entry.`,
		],
		[
			"a `!` paste with no label",
			`Run this:\n\n\`\`\`\n! node ${FILE}\n\`\`\``,
		],
		["a labelled step in a terminal", `**Founder step:** \`node ${FILE}\``],
		[
			"a fence under the Outside line",
			`1. **Outside Claude Code:** run the script.\n\n\`\`\`bash\nnode ${FILE}\n\`\`\``,
		],
		[
			"a fence past the why in a takes:human body",
			`**Outside Claude Code:** run the script.\n\nThe pin's reason is wrong as of 2026-12-20.\n\n\`\`\`\nnode ${FILE}\n\`\`\`\n\n**Close when:** it prints ok.`,
		],
		[
			"a step under a heading",
			`## Founder step\n\nRun this:\n\n\`\`\`\nnode ${FILE}\n\`\`\``,
		],
		["a numbered label", `**Founder step 2:** \`node ${FILE}\``],
		["a copy from scratch", `\`! cp ${FILE} ~/.claude/settings.json\``],
		["a chained command", `\`! cd ~/repo && node "${FILE}"\``],
	])("refuses %s, naming the file and the fix", (_, text) => {
		const refusal = scratchStepRefusal(text);
		expect(refusal).toContain(`  - ${FILE}`);
		expect(refusal).toContain("SITS IN THE TICKET IN FULL");
	});

	it.each([
		["an artefact path", "Artefact: `.claude/tmp/research-x.md`"],
		[
			"a report that the file is gone",
			`The founder step #8030 hands over is \`node ${FILE}\`, and that file no longer exists (checked with \`ls\`).`,
		],
		["a session's own run", `I ran \`node ${FILE}\` and it passed.`],
		["a quoted old step", `> Founder step: \`! node ${FILE}\`\n\nGone now.`],
		[
			"prose after a labelled step",
			`Founder step: \`! npm run status\`\n\nI built it with \`node ${FILE}\`.`,
		],
		[
			"a path alone under a label",
			"Founder step: read the ticket; notes in `.claude/tmp/n.md`.",
		],
		[
			"a step whose flag writes its report there",
			"Founder step: `! node scripts/x.js --out .claude/tmp/report.md`",
		],
		[
			"a script given in full that names its own scratch file",
			'**Outside Claude Code:** run it.\n\n```js\nconst OUT = ".claude/tmp/out.json";\nfs.writeFileSync(".claude/tmp/out.json", text);\n```',
		],
		[
			"a command the why of a takes:human body cites",
			`**Outside Claude Code:** sign the form.\n\nI built it with \`node ${FILE}\`.\n\n**Close when:** signed.`,
		],
		[
			"a report that opens on the step's words",
			`The founder step #8030 handed over is gone: \`node ${FILE}\` has no file.`,
		],
		["a step that writes a log there", "`! npm test > .claude/tmp/out.txt`"],
		[
			"a paste that writes the script first",
			"```\n! cat > .claude/tmp/a.js <<'X'\n1\nX\nnode .claude/tmp/a.js\n```",
		],
		["a folder no sweep touches", "`! cat .claude/tmp/attachments/a.txt`"],
	])("passes %s", (_, text) => {
		expect(scratchStepRefusal(text)).toBeNull();
	});

	it("passes an edit to a body that held the step already", () => {
		const before = `Founder step: \`! node ${FILE}\``;
		expect(scratchStepRefusal(`${before}\n\nMore.`, before)).toBeNull();
	});
});
