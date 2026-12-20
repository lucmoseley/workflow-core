// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildText,
	buildToolUse,
	declared,
	FIVE_MONTHS_AGO,
	list,
	repo,
	stop,
	stopLimbFixture,
	tmp,
	wrote,
} from "./lib/practice-guard-testkit.ts";

describe("the Stop limb", () => {
	const { code, fresh, clause, holds } = stopLimbFixture();

	describe("takes the latest line", () => {
		it("a later line that does not hold up beats an earlier one that does", () => {
			const blocks = [
				wrote(code()),
				declared("skipped — typo fix"),
				declared("skipped — big change"),
			];
			expect(stop(blocks)).toContain('"big change"');
		});

		const closeWith = (body: string) => {
			fs.writeFileSync(path.join(tmp, "close.md"), body);
			return JSON.stringify({
				type: "assistant",
				isSidechain: false,
				cwd: tmp,
				message: {
					content: [
						buildToolUse("Bash", {
							command:
								"node scripts/resolve-ticket.js 12 --comment-file close.md",
						}),
					],
				},
			});
		};

		it("a close comment's body file, after an earlier bad line", () => {
			const close = closeWith(
				`Shipped.\n\n**Practice:** covered — ${fresh}, ${FIVE_MONTHS_AGO}\n`,
			);
			expect(
				stop([wrote(code()), declared("skipped — big change"), close]),
			).toBeNull();
		});

		it("a gh comment's inline body", () => {
			const comment = buildToolUse("Bash", {
				command: 'gh issue comment 12 --body "**Practice:** skipped — revert"',
			});
			expect(stop([wrote(code()), comment])).toBeNull();
		});

		const ansiComment = (kind: string) =>
			buildToolUse("Bash", {
				command: `gh issue comment 12 --body $'Done.\\r\\n\\r\\n**Practice:** skipped — ${kind}'`,
			});

		it.each(["revert", "revert of x\\'s fix", "revert\\r\\n"])(
			"a gh comment's $'...' body, its \\r, \\n and \\' decoded: skipped — %s (#3491, #3594)",
			(kind) => {
				expect(stop([wrote(code()), ansiComment(kind)])).toBeNull();
			},
		);

		it.each([
			["revert and a new hook", "revert and a new hook", clause("revert")],
			[
				"revert of one commit\\x2c built a scheduler",
				"revert of one commit\\x2c built a scheduler",
				holds("\\"),
			],
			[
				"revert and a new hook\\r\\n",
				"revert and a new hook",
				clause("revert"),
			],
		])(
			"a gh comment's $'...' body, refused where a kept escape or a second clause follows the kind: skipped — %s (#3491, #3594)",
			(kind, named, says) => {
				const reason = stop([wrote(code()), ansiComment(kind)]);
				expect(reason).toContain(`skipped names "${named}", which ${says}`);
				expect(reason).toContain(list);
			},
		);

		it.each([
			["ran", () => `ran — ${fresh}`, () => [wrote(path.join(repo, fresh))]],
			["none-fits", () => "none-fits — nearest llm-agent-design", () => []],
		])(
			"a gh comment's inline %s body, its closing quote no part of it",
			(_, line, writes) => {
				const comment = buildToolUse("Bash", {
					command: `gh issue comment 12 --body "**Practice:** ${line()}"`,
				});
				expect(stop([wrote(code()), ...writes(), comment])).toBeNull();
			},
		);

		it("a declaration ending a sentence", () => {
			expect(stop([wrote(code()), declared(`covered — ${fresh}.`)])).toBeNull();
		});

		it("a none-fits line whose nearest opens a sentence", () => {
			const line = declared("none-fits — Nearest llm-agent-design.");
			expect(stop([wrote(code()), line])).toBeNull();
		});

		it("past a transcript line that is not JSON", () => {
			expect(stop(['{"type":"assist', wrote(code())])).toContain(
				"no **Practice:** line",
			);
		});

		it("but not a later line quoting the forms", () => {
			const quoted = buildText(
				"Forms: `**Practice:** ran — <note>`, and so on.",
			);
			expect(
				stop([wrote(code()), declared("skipped — revert"), quoted]),
			).toBeNull();
		});

		const markerProse = [
			{
				where: "mid-line",
				prose: "The hook reads the latest **Practice:** line.",
				ticket: "",
			},
			{
				where: "in quotes",
				prose: 'It reads a line like "**Practice:** skipped — big change".',
				ticket: " (#2656)",
			},
		];

		it.each(markerProse)(
			"but not prose that names the marker $where$ticket",
			({ prose }) => {
				expect(
					stop([wrote(code()), declared("skipped — revert"), buildText(prose)]),
				).toBeNull();
			},
		);

		it.each(markerProse)(
			"but not body-file prose that names the marker $where (#2601)",
			({ prose }) => {
				const close = closeWith(
					`Shipped.\n\n**Practice:** skipped — revert\n\n${prose}\n`,
				);
				expect(stop([wrote(code()), close])).toBeNull();
			},
		);

		it("but not an inline body quoting the marker mid-line (#2806)", () => {
			const comment = buildToolUse("Bash", {
				command:
					"gh issue comment 5 --body \"The hook takes a line like '**Practice:** skipped — big change' as the declaration.\"",
			});
			expect(
				stop([wrote(code()), declared("skipped — revert"), comment]),
			).toBeNull();
		});

		it.each([
			"--comment '**Practice:** skipped — revert'",
			'-b "**Practice:** skipped — revert"',
			'-c "**Practice:** skipped — revert"',
			'--body="**Practice:** skipped — revert"',
			'--comment "**Practice:** skipped — revert" --reason "not planned"',
			'--comment "Shipped.\n\n**Practice:** skipped — revert" --reason "not planned"',
			"--body 'It'\\''s done.\n\n**Practice:** skipped — revert'",
			'--comment "Fixed \\"x\\".\n\n**Practice:** skipped — revert" --reason "not planned"',
			"--body-file - <<'EOF'\nDone.\n\n**Practice:** skipped — revert\nEOF",
			"--body \"$(cat <<'EOF'\nDone.\n\n**Practice:** skipped — revert\nEOF\n)\"",
		])("an inline body under %s", (body) => {
			const close = buildToolUse("Bash", {
				command: `gh issue close 12 ${body}`,
			});
			expect(stop([wrote(code()), close])).toBeNull();
		});

		it.each([
			[
				"an inline body",
				"--body \"Use --body '**Practice:** skipped — big change' to declare.\"",
			],
			[
				"a heredoc body",
				"--body-file - <<'EOF'\nUse --body '**Practice:** skipped — big change' to declare.\nEOF",
			],
		])(
			"but not %s whose prose quotes a marker after a body flag (#3077)",
			(_, body) => {
				const comment = buildToolUse("Bash", {
					command: `gh issue comment 5 ${body}`,
				});
				expect(
					stop([wrote(code()), declared("skipped — revert"), comment]),
				).toBeNull();
			},
		);

		it("but not a line in a command that writes no tracker", () => {
			const grep = buildToolUse("Bash", {
				command: "grep '**Practice:** skipped — revert' notes.md",
			});
			expect(stop([wrote(code()), grep])).toContain("no **Practice:** line");
		});
	});
});
