// @vitest-environment node
// #7986

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { stateDirFor } from "./lib/arbiter-core.js";
import { commitAll, gitRepo } from "./lib/arbiter-testkit.ts";
import { defineTemplate, identityRepoTemplate } from "./lib/git-fixture.ts";
import { hexShaCommit } from "./lib/hex-sha-fixture.ts";
import { hostRoot } from "./lib/host-root.js";
import { readJsonl } from "./lib/jsonl.js";
import { gitIn } from "./lib/repo-tree-testkit.ts";
import {
	COMMENT,
	resolveTicketSandbox,
	writeConfig,
} from "./lib/resolve-ticket-testkit.ts";

const {
	digestAt,
	ownDigestAt,
	readSnapshot,
}: typeof import("./lib/census-digest.js") = require("./lib/census-digest.js");

const { sb, setUp, run, untouched } = resolveTicketSandbox();

describe("census rows the ticket's commits expired (#1876)", () => {
	const guardRel = "scripts/guard-one.sh";
	const writeGuard = (body: string) => {
		fs.mkdirSync(path.join(sb.repo, "scripts"), { recursive: true });
		fs.writeFileSync(path.join(sb.repo, guardRel), body);
	};
	const writeAnchors = (root = sb.repo) =>
		fs.writeFileSync(
			path.join(root, "scripts/instruction-surface-anchors.json"),
			JSON.stringify({
				guards: {
					[guardRel]: {
						digest: digestAt(readSnapshot(root, "HEAD"), guardRel),
						verdict: "v",
					},
				},
			}),
		);
	const anchored = () => {
		gitRepo(sb);
		writeGuard("#!/bin/sh\necho rule one\n");
		commitAll(sb, "seed");
		writeAnchors();
		commitAll(sb, "anchor");
	};

	it("refuses a close whose commit changed what a measured guard prints, naming the row and the re-anchor", () => {
		setUp({ parentLabels: null });
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`  ${guardRel}\n`);
		expect(r.stderr).toContain(`--rebaseline --only ${guardRel}`);
		untouched();
	});

	it("refuses a close whose commit renamed a measured guard and left its row behind (#8299)", () => {
		setUp({ parentLabels: null });
		anchored();
		fs.renameSync(
			path.join(sb.repo, guardRel),
			path.join(sb.repo, "scripts/guard-renamed.sh"),
		);
		commitAll(sb, "Rename the guard (#534)");
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`  ${guardRel}\n`);
		untouched();
	});

	it("passes where the session's worktree holds the re-anchor the host checkout lacks (#5965; pair: refuses a close whose commit changed what a measured guard prints)", () => {
		setUp({ parentLabels: null });
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		const wt = path.join(sb.repo, ".claude", "worktrees", "q");
		execFileSync("git", ["worktree", "add", "-q", "--detach", wt], {
			cwd: sb.repo,
		});
		writeAnchors(wt);
		execFileSync("git", ["commit", "-qam", "Re-anchor the guard (#534)"], {
			cwd: wt,
		});
		const r = run([], COMMENT, wt);
		expect(r.status).toBe(0);
	});

	it("passes a close whose only expiring commit is dated before the issue was created (#5947)", () => {
		setUp({ parentLabels: null, createdAt: "2050-01-01T00:00:00Z" });
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		const r = run([]);
		expect(r.status).toBe(0);
	});

	it("skips the census check, saying so, where the issue gives no creation time (#5947)", () => {
		setUp({ parentLabels: null, createdAt: "" });
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"#534: census check skipped — #534 gives no creation time to bound its commit walk (none).",
		);
	});

	const malformAnchors = (anchors: string) => {
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		fs.writeFileSync(
			path.join(sb.repo, "scripts/instruction-surface-anchors.json"),
			anchors,
		);
		commitAll(sb, "Reword the guard and malform the anchors (#534)");
	};

	it.each([
		["{ not json", "scripts/instruction-surface-anchors.json will not parse: "],
		[
			'{"guards": []}',
			"scripts/instruction-surface-anchors.json's guards is not a JSON object",
		],
	])(
		"refuses a close over the committed anchors %s, naming the fault (#7998)",
		(anchors, why) => {
			setUp({ parentLabels: null });
			malformAnchors(anchors);
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("#534's census check cannot run");
			expect(r.stderr).toContain(why);
			untouched();
		},
	);

	it("refuses a close whose commit reworded a rule file a measured guard prints (#1914)", () => {
		setUp({ parentLabels: null });
		const rule = path.join(sb.repo, "docs/agents/rules/one.txt");
		fs.mkdirSync(path.dirname(rule), { recursive: true });
		fs.writeFileSync(rule, "Rule one.\n");
		gitRepo(sb);
		writeGuard("#!/bin/sh\nrule_text one\n");
		commitAll(sb, "seed");
		fs.writeFileSync(
			path.join(sb.repo, "scripts/instruction-surface-anchors.json"),
			JSON.stringify({
				guards: {
					[guardRel]: {
						digest: digestAt(readSnapshot(sb.repo, "HEAD"), guardRel),
						verdict: "v",
					},
				},
			}),
		);
		commitAll(sb, "anchor");
		fs.writeFileSync(rule, "Rule one, reworded.\n");
		commitAll(sb, "Reword the rule (#534)");
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`  ${guardRel}\n`);
		untouched();
	});

	it("names each row the ticket's commits expired, one through a rule file its core's deeper lib names (#3411)", () => {
		setUp({ parentLabels: null });
		const core = "scripts/lib/four.js";
		const write = (rel: string, body: string) => {
			fs.mkdirSync(path.dirname(path.join(sb.repo, rel)), { recursive: true });
			fs.writeFileSync(path.join(sb.repo, rel), body);
		};
		gitRepo(sb);
		writeGuard("#!/bin/sh\necho rule one\n");
		write(core, "module.exports = { decide: () => null };\n");
		write(
			"scripts/lib/four-host.js",
			'const { refusal } = require("./deeper");\nmodule.exports = { buildHostPorts: () => ({ refusal }) };\n',
		);
		write(
			"scripts/lib/deeper.js",
			'module.exports = { refusal: () => readRuleTextOr("deep") };\n',
		);
		write(
			"scripts/lib/guard-cores.json",
			JSON.stringify({
				PreToolUse: [
					{
						name: "four",
						core: "four.js",
						host: "four-host.js",
						tools: "Bash",
						failure: "open",
					},
				],
			}),
		);
		write("docs/agents/rules/deep.txt", "Deep.\n");
		commitAll(sb, "seed");
		write(
			"scripts/instruction-surface-anchors.json",
			JSON.stringify({
				guards: Object.fromEntries(
					[guardRel, core].map((rel) => [
						rel,
						{
							digest: digestAt(readSnapshot(sb.repo, "HEAD"), rel),
							verdict: "v",
						},
					]),
				),
			}),
		);
		commitAll(sb, "anchor");
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		write("docs/agents/rules/deep.txt", "Deep, reworded.\n");
		commitAll(sb, "Reword the deep rule (#534)");
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`  ${guardRel}\n`);
		expect(r.stderr).toContain(`  ${core}\n`);
		untouched();
	});

	describe("a reachReads record the ticket's commits drifted (#7726)", () => {
		const jsGuard = "scripts/guard-reads.js";
		const lib = "scripts/lib/reads.js";
		const write = (rel: string, body: string) => {
			fs.mkdirSync(path.dirname(path.join(sb.repo, rel)), { recursive: true });
			fs.writeFileSync(path.join(sb.repo, rel), body);
		};
		const reanchor = (reachReads: string[]) =>
			write(
				"scripts/instruction-surface-anchors.json",
				JSON.stringify({
					guards: {
						[jsGuard]: {
							digest: digestAt(readSnapshot(sb.repo, "HEAD"), jsGuard),
							verdict: "v",
							payloads: [
								{ name: "quiet", argv: ["node", "-e", ""], stdin: "" },
							],
						},
					},
					reachReads,
				}),
			);
		const buildNestedReadRepo = (reachReads: string[]) => {
			gitRepo(sb);
			write(jsGuard, 'require("./lib/reads.js");\n');
			write(lib, "module.exports = {};\n");
			write("docs/data.json", "{}\n");
			commitAll(sb, "seed");
			reanchor([]);
			commitAll(sb, "anchor");
			write(
				lib,
				'const path = require("node:path");\nmodule.exports = { at: (root) => path.join(root, "docs", "data.json") };\n',
			);
			commitAll(sb, "Read a nested file root-relative (#534)");
			reanchor(reachReads);
			const dirty = execFileSync("git", ["status", "--porcelain"], {
				cwd: sb.repo,
				encoding: "utf8",
			});
			if (dirty !== "") commitAll(sb, "Re-anchor the guard (#534)");
		};

		it("refuses a close whose commits left the record stale, naming the drift and --only reachReads", () => {
			setUp({ parentLabels: null });
			buildNestedReadRepo([]);
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("(+docs/data.json)");
			expect(r.stderr).toContain("--rebaseline --only reachReads");
			expect(r.stderr).not.toContain("Re-measure each");
			untouched();
		});

		it("passes where the re-anchor recorded the new read (pair: refuses a close whose commits left the record stale)", () => {
			setUp({ parentLabels: null });
			buildNestedReadRepo(["docs/data.json"]);
			const r = run([]);
			expect(r.status).toBe(0);
		});
	});

	const anchorsRel = "scripts/instruction-surface-anchors.json";
	const rewordAndReanchor = () => {
		const stale = fs.readFileSync(path.join(sb.repo, anchorsRel), "utf8");
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		writeAnchors();
		return stale;
	};

	it("passes where HEAD re-anchored the row and a neighbour's dirty copy holds the old digest (#3521)", () => {
		setUp({ parentLabels: null });
		anchored();
		const stale = rewordAndReanchor();
		commitAll(sb, "Re-anchor the guard (#534)");
		fs.writeFileSync(path.join(sb.repo, anchorsRel), stale);
		expect(run([]).status).toBe(0);
	});

	it("refuses where only a neighbour's dirty copy re-anchored the row (#3521)", () => {
		setUp({ parentLabels: null });
		anchored();
		rewordAndReanchor();
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`  ${guardRel}\n`);
		untouched();
	});

	it("passes where the ticket's commit only cut comments", () => {
		setUp({ parentLabels: null });
		anchored();
		writeGuard("#!/bin/sh\n# why it says so\necho rule one\n");
		commitAll(sb, "Explain the guard (#534)");
		expect(run([]).status).toBe(0);
	});

	it("passes where the change came from another tracker's #534", () => {
		setUp({ parentLabels: null });
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (gadgets#534)");
		expect(run([]).status).toBe(0);
	});

	describe("a payload replay through a file the digest leaves out (#7477)", () => {
		const jsGuard = "scripts/guard-words.js";
		const words = "scripts/lib/words.json";
		const write = (rel: string, body: string, root = sb.repo) => {
			fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
			fs.writeFileSync(path.join(root, rel), body);
		};
		const printsWord = [
			"node",
			"-e",
			'process.stdout.write(require("./scripts/lib/words.json").word)',
		];
		const writeRow = (
			verdict: string,
			root: string,
			argv: string[] | null = printsWord,
		) =>
			write(
				anchorsRel,
				JSON.stringify({
					guards: {
						[jsGuard]: {
							digest: digestAt(readSnapshot(root, "HEAD"), jsGuard),
							verdict,
							...(argv && { payloads: [{ name: "word", argv, stdin: "" }] }),
						},
					},
				}),
				root,
			);
		const wordsGuard =
			'const { word } = require("./lib/words.json");\nprocess.stdout.write(word);\n';
		const core = "scripts/lib/says.js";
		const say = "scripts/lib/say.js";
		const saying = (expr: string) =>
			`const { word } = require("./words.json");\nmodule.exports = { say: () => ${expr} };\n`;
		const printing = (expr: string) =>
			`const { say } = require("./say.js");\nprocess.stdout.write(${expr});\n`;
		const printer = "scripts/print-word.js";
		const dying = "scripts/die.js";
		const steady = "scripts/guard-steady.js";
		const seeded = (repo: string, files: Record<string, string>) => {
			identityRepoTemplate(repo);
			writeConfig(repo);
			for (const [rel, body] of Object.entries(files)) write(rel, body, repo);
			commitAll({ repo }, "seed");
		};
		const buildFaultingRow = (snap: ReturnType<typeof readSnapshot>) => ({
			digest: digestAt(snap, jsGuard),
			verdict: "v",
			payloads: {},
		});
		const repos = defineTemplate({
			words: (repo) => {
				seeded(repo, {
					[jsGuard]: wordsGuard,
					[words]: '{ "word": "one", "unread": 1 }\n',
				});
				writeRow("prints one", repo);
				commitAll({ repo }, "anchor");
			},
			ownWords: (repo) => {
				seeded(repo, {
					[jsGuard]: wordsGuard,
					[words]: '{ "word": "one", "unread": 1 }\n',
				});
				const snap = readSnapshot(repo, "HEAD");
				write(
					anchorsRel,
					JSON.stringify({
						guards: {
							[jsGuard]: {
								digest: digestAt(snap, jsGuard),
								ownDigest: ownDigestAt(snap, jsGuard),
								verdict: "prints one",
								anchoredAt: snap.commit,
								payloads: [
									{ name: "word", argv: ["node", jsGuard], stdin: "" },
								],
							},
						},
					}),
					repo,
				);
				commitAll({ repo }, "anchor");
			},
			saidThroughLib: (repo) => {
				seeded(repo, {
					[core]: printing("say()"),
					[say]: saying("word"),
					[words]: '{ "word": "one" }\n',
				});
				const snap = readSnapshot(repo, "HEAD");
				write(
					anchorsRel,
					JSON.stringify({
						guards: {
							[core]: {
								digest: digestAt(snap, core),
								ownDigest: ownDigestAt(snap, core),
								verdict: "prints one",
								anchoredAt: snap.commit,
								payloads: [{ name: "word", argv: ["node", core], stdin: "" }],
							},
						},
					}),
					repo,
				);
				commitAll({ repo }, "anchor");
			},
			unpaid: (repo) => {
				seeded(repo, {
					[jsGuard]: wordsGuard,
					[words]: '{ "word": "one", "unread": 1 }\n',
				});
				writeRow("prints one", repo, null);
				commitAll({ repo }, "anchor");
			},
			faultingReplay: (repo) => {
				seeded(repo, {
					[guardRel]: "#!/bin/sh\necho rule one\n",
					[jsGuard]: wordsGuard,
					[words]: '{ "word": "one" }\n',
				});
				const snap = readSnapshot(repo, "HEAD");
				write(
					anchorsRel,
					JSON.stringify({
						guards: {
							[guardRel]: { digest: digestAt(snap, guardRel), verdict: "v" },
							[jsGuard]: buildFaultingRow(snap),
						},
					}),
					repo,
				);
				commitAll({ repo }, "anchor");
			},
			faultBesideSteady: (repo) => {
				seeded(repo, {
					[steady]: 'process.stdout.write("steady");\n',
					[jsGuard]: wordsGuard,
					[words]: '{ "word": "one" }\n',
				});
				const snap = readSnapshot(repo, "HEAD");
				write(
					anchorsRel,
					JSON.stringify({
						guards: {
							[steady]: {
								digest: digestAt(snap, steady),
								verdict: "prints steady",
								anchoredAt: snap.commit,
								payloads: [{ name: "out", argv: ["node", steady], stdin: "" }],
							},
							[jsGuard]: buildFaultingRow(snap),
						},
					}),
					repo,
				);
				commitAll({ repo }, "anchor");
			},
			dying: (repo) => {
				seeded(repo, {
					[jsGuard]: wordsGuard,
					[words]: '{ "word": "one" }\n',
					[dying]: 'process.kill(process.pid, "SIGKILL");\n',
				});
				writeRow("prints one", repo, ["node", dying]);
				commitAll({ repo }, "anchor");
			},
			printer: (repo) => {
				seeded(repo, {
					[jsGuard]: 'process.stdout.write("guard");\n',
					[printer]: 'process.stdout.write("one");\n',
				});
				writeRow("prints one", repo, ["node", printer]);
				commitAll({ repo }, "anchor");
			},
		});
		const anchoredWords = () => repos.instantiate(sb.repo, "words");

		it("refuses a close whose commit moved a payload's outcome, naming the row, the class, the payload and the verdict to rewrite (#8179)", () => {
			setUp({ parentLabels: null });
			anchoredWords();
			write(words, '{ "word": "", "unread": 1 }\n');
			commitAll(sb, "Change the word (#534)");
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(`  ${jsGuard} at `);
			expect(r.stderr).toContain(
				"outcome-moved: word exit 0, stdout at its parent, exit 0, no stdout now",
			);
			expect(r.stderr).toContain(`rewrite its verdict in ${anchorsRel}`);
			expect(r.stderr).toContain(`--rebaseline --only ${jsGuard}`);
			untouched();
		});

		describe("at a merge that cites the ticket (#8318)", () => {
			const closeAtMerge = (
				rel: string,
				{ merged, resolved = merged }: { merged: string; resolved?: string },
			) => {
				setUp({ parentLabels: null });
				anchoredWords();
				const main = gitIn(sb.repo, "branch", "--show-current").trim();
				gitIn(sb.repo, "checkout", "-q", "-b", "side");
				write(rel, merged);
				commitAll(sb, "Change the side (#77)");
				gitIn(sb.repo, "checkout", "-q", main);
				write("README.md", "two\n");
				commitAll(sb, "Move main on (#77)");
				gitIn(sb.repo, "merge", "-q", "--no-commit", "side");
				write(rel, resolved);
				commitAll(sb, "Merge the side (#534)");
				return run([]);
			};
			const silent = '{ "word": "", "unread": 1 }\n';

			it.each([
				["through a file the digest leaves out", words, silent],
				["through its own code", jsGuard, 'process.stdout.write("");\n'],
			])(
				"passes one that brought in a merged branch's move %s",
				(_how, rel, merged) => {
					const r = closeAtMerge(rel, { merged });
					expect(r.status, r.stderr).toBe(0);
				},
			);

			it("refuses one that moved the row itself (pair: passes one that brought in a merged branch's move)", () => {
				const r = closeAtMerge(words, {
					merged: '{ "word": "one", "unread": 2 }\n',
					resolved: silent,
				});
				expect(r.status).toBe(2);
				expect(r.stderr).toContain("outcome-moved: word exit 0, stdout");
			});
		});

		it("refuses a close whose commit reached a row with no payloads only through such a file, naming it unchecked (#7746)", () => {
			setUp({ parentLabels: null });
			repos.instantiate(sb.repo, "unpaid");
			write(words, '{ "word": "one", "unread": 2 }\n');
			commitAll(sb, "Change the unread key (#534)");
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("so whether its output moved went unchecked");
			expect(r.stderr).toContain(`  ${jsGuard} at `);
			expect(r.stderr).toContain(`Give ${jsGuard} payloads in ${anchorsRel}`);
			expect(r.stderr).not.toContain("--rebaseline --only");
			untouched();
		});

		it("passes once a later commit gives the row payloads its output held through (pair: refuses a close whose commit reached a row with no payloads)", () => {
			setUp({ parentLabels: null });
			repos.instantiate(sb.repo, "unpaid");
			write(words, '{ "word": "one", "unread": 2 }\n');
			commitAll(sb, "Change the unread key (#534)");
			writeRow("prints one", sb.repo);
			commitAll(sb, "Give the row payloads (#534)");
			const r = run([]);
			expect(r.status).toBe(0);
		});

		const shadowLog = () =>
			path.join(stateDirFor(hostRoot(sb.repo)), "census-reworded-shadow.jsonl");
		const shadowRows = () => readJsonl(shadowLog())?.rows ?? [];

		it("passes a close whose commit only reworded a payload's output, writing one shadow row (#8179) (pair: refuses a close whose commit moved a payload's outcome)", () => {
			setUp({ parentLabels: null });
			anchoredWords();
			write(words, '{ "word": "two", "unread": 1 }\n');
			commitAll(sb, "Change the word (#534)");
			const sha = execFileSync("git", ["rev-parse", "HEAD"], {
				cwd: sb.repo,
				encoding: "utf8",
			}).trim();
			const r = run([]);
			expect(r.status).toBe(0);
			const rows = shadowRows().filter((row) => row.sha === sha);
			expect(rows).toEqual([
				expect.objectContaining({
					sha,
					ticket: 534,
					rows: [jsGuard],
					libraries: [words],
				}),
			]);
			expect(run([]).status).toBe(0);
			expect(shadowRows().filter((row) => row.sha === sha)).toHaveLength(1);
		});

		it("passes a close whose shadow row it cannot write, saying so (#8179) (pair: passes a close whose commit only reworded a payload's output)", () => {
			setUp({ parentLabels: null });
			anchoredWords();
			write(words, '{ "word": "two", "unread": 1 }\n');
			commitAll(sb, "Change the word (#534)");
			fs.mkdirSync(shadowLog(), { recursive: true });
			const r = run([]);
			expect(r.status).toBe(0);
			expect(r.stderr).toContain("census shadow row not written (");
		});

		it("refuses a close whose commit moved the guard's own code and its wording, naming the class (#8179, #8253)", () => {
			setUp({ parentLabels: null });
			repos.instantiate(sb.repo, "ownWords");
			write(
				jsGuard,
				'const { word } = require("./lib/words.json");\nprocess.stdout.write(word + "!");\n',
			);
			commitAll(sb, "Reword the guard (#534)");
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(`  ${jsGuard}`);
			expect(r.stderr).toContain("own-moved: word still exit 0, stdout");
			expect(r.stderr).toContain(`--rebaseline --only ${jsGuard}`);
			untouched();
		});

		describe("a row another ticket left owed (#8297)", () => {
			const closeAfter = (
				commits: { rel?: string; body: string; message: string }[],
			) => {
				setUp({ parentLabels: null });
				repos.instantiate(sb.repo, "saidThroughLib");
				for (const { rel = say, body, message } of commits) {
					write(rel, body);
					commitAll(sb, message);
				}
				return run([]);
			};
			const silenced = { body: saying('""'), message: "Silence it (#77)" };
			const tidied = {
				body: saying('"".trim()'),
				message: "Tidy the library (#534)",
			};

			it("passes a close whose commit moved it no further", () => {
				const r = closeAfter([silenced, tidied]);
				expect(r.status, r.stderr).toBe(0);
			});

			it.each([
				["before another ticket's outcome move", []],
				["on both sides of another ticket's outcome move", [tidied]],
			])("passes a close that only reworded the row %s", (_when, after) => {
				const r = closeAfter([
					{ body: saying('word + "!"'), message: "Reword it (#534)" },
					silenced,
					...after,
				]);
				expect(r.status, r.stderr).toBe(0);
			});

			it("refuses one whose commit moved it to a further outcome (pair: passes a close whose commit moved it no further)", () => {
				const r = closeAfter([
					silenced,
					{ body: saying("process.exit(3)"), message: "Break it (#534)" },
				]);
				expect(r.status).toBe(2);
				expect(r.stderr).toContain(`--rebaseline --only ${core}`);
			});

			it("refuses one whose own reword came before its own outcome move (pair: passes a close whose commit moved it no further)", () => {
				const r = closeAfter([
					{ body: saying('word + "!"'), message: "Reword it (#534)" },
					{ body: saying('""'), message: "Silence it (#534)" },
				]);
				expect(r.status).toBe(2);
				expect(r.stderr).toContain(`--rebaseline --only ${core}`);
			});

			it("refuses one that tidied the library after its own outcome move (pair: passes a close whose commit moved it no further)", () => {
				const r = closeAfter([
					{ ...silenced, message: "Silence it (#534)" },
					tidied,
				]);
				expect(r.status).toBe(2);
				expect(r.stderr).toContain(`--rebaseline --only ${core}`);
			});

			it("refuses one that then moved the outcome through a file the digest leaves out (pair: passes a close whose commit moved it no further)", () => {
				const r = closeAfter([
					{
						rel: core,
						body: printing("say() + say()"),
						message: "Say it twice (#77)",
					},
					{ body: saying("word.trim()"), message: "Tidy it (#534)" },
					{ rel: words, body: '{ "word": "" }\n', message: "Empty it (#534)" },
				]);
				expect(r.status).toBe(2);
				expect(r.stderr).toContain("outcome-moved");
			});
		});

		it("writes no shadow row where a later check refuses the close (#8253) (pair: passes a close whose commit only reworded a payload's output)", () => {
			setUp({ parentLabels: null });
			anchoredWords();
			execFileSync("git", ["update-ref", "refs/remotes/origin/main", "HEAD"], {
				cwd: sb.repo,
			});
			write(words, '{ "word": "two", "unread": 1 }\n');
			commitAll(sb, "Change the word (#534)");
			const sha = execFileSync("git", ["rev-parse", "HEAD"], {
				cwd: sb.repo,
				encoding: "utf8",
			}).trim();
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("#534's commit is not on origin/main");
			expect(shadowRows().filter((row) => row.sha === sha)).toEqual([]);
			untouched();
		});

		it("passes once a later commit rewrites the row's verdict (pair: refuses a close whose commit moved a payload's outcome)", () => {
			setUp({ parentLabels: null });
			anchoredWords();
			write(words, '{ "word": "", "unread": 1 }\n');
			commitAll(sb, "Change the word (#534)");
			writeRow("prints nothing", sb.repo);
			commitAll(sb, "Re-measure the guard (#534)");
			expect(run([]).status).toBe(0);
		});

		it("still refuses a digest-expired row where the replay faults (pair: refuses a close whose commit moved a payload's outcome)", () => {
			setUp({ parentLabels: null });
			repos.instantiate(sb.repo, "faultingReplay");
			writeGuard("#!/bin/sh\necho rule one, reworded\n");
			write(words, '{ "word": "two" }\n');
			commitAll(sb, "Reword the guard and the word (#534)");
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(`  ${guardRel}\n`);
			untouched();
		});

		const faultBesideSteady = () => {
			repos.instantiate(sb.repo, "faultBesideSteady");
			write(steady, 'process.stdout.write("st" + "eady");\n');
			write(words, '{ "word": "two" }\n');
			commitAll(sb, "Restate the steady guard and change the word (#534)");
		};

		it("refuses, naming the replay fault, where every digest-moved row replays unchanged at HEAD (#7997, #7998) (pair: still refuses a digest-expired row where the replay faults)", () => {
			setUp({ parentLabels: null });
			faultBesideSteady();
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("#534's census check cannot run");
			expect(r.stderr).toContain(`${jsGuard}'s payloads is not a list`);
			expect(r.stderr).not.toContain(`  ${steady}`);
			untouched();
		});

		it('refuses, naming the payload fault, where the faulting row\'s own digest moved (#7996) (pair: "refuses, naming the replay fault")', () => {
			setUp({ parentLabels: null });
			repos.instantiate(sb.repo, "faultBesideSteady");
			const anchors = path.join(sb.repo, anchorsRel);
			const live = JSON.parse(fs.readFileSync(anchors, "utf8"));
			live.guards[jsGuard].anchoredAt = execFileSync(
				"git",
				["rev-parse", "HEAD"],
				{ cwd: sb.repo, encoding: "utf8" },
			).trim();
			write(anchorsRel, JSON.stringify(live, null, "\t"));
			write(jsGuard, `${wordsGuard}process.stdout.write("!");\n`);
			commitAll(sb, "Reword the faulting guard (#534)");
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("#534's census check cannot run");
			expect(r.stderr).toContain(`${jsGuard}'s payloads is not a list`);
			untouched();
		});

		it("skips, saying so, where a payload is killed by a signal before it finishes (#7998) (pair: refuses, naming the replay fault)", () => {
			setUp({ parentLabels: null });
			repos.instantiate(sb.repo, "dying");
			write(words, '{ "word": "two" }\n');
			commitAll(sb, "Change the word (#534)");
			const r = run([]);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain("#534: census check skipped — ");
			expect(r.stdout).toContain("did not finish");
		});

		it('passes where only a past copy of the anchors was malformed, HEAD\'s sound (#7998) (pair: "refuses a close over the committed anchors")', () => {
			setUp({ parentLabels: null });
			anchoredWords();
			const sound = fs.readFileSync(path.join(sb.repo, anchorsRel), "utf8");
			write(anchorsRel, "{ not json");
			commitAll(sb, "Break the anchors (#534)");
			write(anchorsRel, sound);
			write(words, '{ "word": "one", "unread": 2 }\n');
			commitAll(sb, "Mend the anchors and change an unread key (#534)");
			const r = run([]);
			expect(r.stderr).not.toContain("census check cannot run");
			expect(r.status).toBe(0);
		});

		it("refuses a payload's moved output where the commit's parent held malformed anchors (#7998) (pair: \"passes where only a past copy of the anchors was malformed\")", () => {
			setUp({ parentLabels: null });
			anchoredWords();
			const sound = fs.readFileSync(path.join(sb.repo, anchorsRel), "utf8");
			write(anchorsRel, "{ not json");
			commitAll(sb, "Break the anchors (#534)");
			write(anchorsRel, sound);
			write(words, '{ "word": "", "unread": 1 }\n');
			commitAll(sb, "Mend the anchors and change the word (#534)");
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(`  ${jsGuard} at `);
			untouched();
		});

		it("refuses a close whose commit changed only the program a payload runs, naming the row and the payload", () => {
			setUp({ parentLabels: null });
			repos.instantiate(sb.repo, "printer");
			write(printer, "process.exit(3);\n");
			commitAll(sb, "Change the printer (#534)");
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(`  ${jsGuard} at `);
			expect(r.stderr).toContain(
				"outcome-moved: word exit 0, stdout at its parent, exit 3, no stdout now",
			);
			expect(r.stderr).toContain(`rewrite its verdict in ${anchorsRel}`);
			untouched();
		});

		it("passes where the commit changed the data file but no payload's output", () => {
			setUp({ parentLabels: null });
			anchoredWords();
			write(words, '{ "word": "one", "unread": 2 }\n');
			commitAll(sb, "Change the unread field (#534)");
			expect(run([]).status).toBe(0);
		});
	});
});

describe("commits the pushed ref lacks (#3101)", () => {
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: sb.repo, encoding: "utf8" }).trim();
	const push = () => git("update-ref", "refs/remotes/origin/main", "HEAD");
	const fix = () => {
		fs.writeFileSync(
			path.join(sb.repo, ".claude", "workflow-core.json"),
			JSON.stringify({
				contract: 1,
				founder: "T",
				tracker: "acme/widgets",
				modules: [],
			}),
		);
		gitRepo(sb);
		commitAll(sb, "seed");
		push();
		fs.writeFileSync(path.join(sb.repo, "fix.txt"), "fixed\n");
		commitAll(sb, "Fix the stop (#534)");
	};

	it("refuses a close whose commit is not on the pushed ref, naming it and the escape", () => {
		setUp({ parentLabels: null });
		fix();
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("#534's commit is not on origin/main");
		expect(r.stderr).toContain(" Fix the stop (#534)\n");
		expect(r.stderr).toContain("**Unlanded:**");
		untouched();
	});

	it("passes once the commit is pushed", () => {
		setUp({ parentLabels: null });
		fix();
		push();
		expect(run([]).status).toBe(0);
	});

	it("takes the pushed ref from the host root's config, not the worktree's (#4280)", () => {
		setUp({ parentLabels: null });
		fix();
		const wt = path.join(sb.repo, ".claude", "worktrees", "q");
		git("worktree", "add", "-q", "--detach", wt);
		fs.writeFileSync(
			path.join(wt, ".claude", "workflow-core.json"),
			JSON.stringify({ contract: 1, tracker: "acme/widgets", modules: [] }),
		);
		git("update-ref", "refs/remotes/origin/queue/q", "HEAD~1");
		const r = run([], COMMENT, wt);
		expect(r.stderr).toContain("#534's commit is not on origin/queue/q");
		untouched();
	});

	it("refuses a close whose comment names a commit off HEAD that origin/main lacks (#3092)", () => {
		setUp({ parentLabels: null });
		fix();
		push();
		git("checkout", "-q", "-b", "side");
		fs.writeFileSync(path.join(sb.repo, "side.txt"), "fixed\n");
		commitAll(sb, "Fix the stop");
		const sha = git("rev-parse", "HEAD");
		git("checkout", "-q", "-");
		const r = run(
			[],
			`${COMMENT}Fixed in ${sha}.\n**Door:** two-way — revert it.\n`,
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			`  ${git("rev-parse", "--short", sha)} Fix the stop\n`,
		);
		untouched();
	});

	it("refuses a close whose comment names such a commit by an all-digit short sha (#3230)", () => {
		setUp({ parentLabels: null });
		fix();
		push();
		git("checkout", "-q", "-b", "side");
		const { sha, short } = hexShaCommit(sb.repo, "Fix the stop", "digits");
		git("checkout", "-q", "-");
		const r = run([], `${COMMENT}Fixed in ${short}.\n`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			`  ${git("rev-parse", "--short", sha)} Fix the stop\n`,
		);
		untouched();
	});

	it("passes a comment whose Unlanded line says why", () => {
		setUp({ parentLabels: null });
		fix();
		expect(
			run([], `${COMMENT}**Unlanded:** a neighbour's cite in passing.\n`)
				.status,
		).toBe(0);
	});
});
