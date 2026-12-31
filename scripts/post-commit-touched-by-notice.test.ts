// @vitest-environment node

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildHookEnv,
	programs,
	quietPrograms,
	type Result,
	runAfterCommit,
	SCRIPTS,
	SILENT,
	STEPS,
	stubCheck,
} from "./lib/post-commit-testkit.ts";
import {
	buildTempRepo,
	registerTempCleanup,
} from "./lib/precommit-gate-harness.js";
import { AFTER_COMMIT_CEILING_MS, SHADOW_LOG_FLAG } from "./lib/touched-by.js";

const temps = registerTempCleanup();
const load = createRequire(__filename);

const CHECKERS = [
	["check-instruction-surface.js", "instruction-surface", []],
	["check-guard-registry.js", "guard-registry", [SHADOW_LOG_FLAG]],
] as const;

const buildWarnResult = (argv: string[]): Result => ({
	exit: 0,
	stdout: "",
	stderr: `This commit changed a guard\n${argv.join(" ")}\nWARN: 1 finding this commit expired\n`,
});

describe.each(CHECKERS)(
	".husky/post-commit's --touched-by notice from %s",
	(checker, id, extra) => {
		function hookRepo(prefix: string) {
			const repo = buildTempRepo(prefix, temps);
			fs.writeFileSync(path.join(repo.root, "a.txt"), "x");
			repo.git("add", "-A");
			repo.git("commit", "-q", "-m", "one");
			return {
				root: repo.root,
				head: repo.git("rev-parse", "HEAD").toString().trim(),
			};
		}

		async function runStep(
			cwd: string,
			answer: (argv: string[]) => Result,
			env: NodeJS.ProcessEnv = {},
		) {
			const check = stubCheck((_spec, argv) => answer(argv));
			const r = await STEPS.touchedByRow(checker)(
				STEPS.buildRunIo({ cwd, env: buildHookEnv(env) }),
				programs,
			);
			expect(r.exit).toBe(0);
			expect(r.stderr).toBe("");
			return { out: r.stdout, check };
		}

		it("is wired: its after-commit row runs this checker's SPEC on the committed tree", async () => {
			const { root, head } = hookRepo("post-commit-touched-by-wired-");
			quietPrograms();
			const check = stubCheck(() => SILENT);
			const committed = path.join(root, "committed-tree");
			await runAfterCommit({ cwd: root, env: buildHookEnv() }, [id], {
				committedTree: () => committed,
			});
			const [spec, argv, opts] = check.mock.calls[0];
			expect(opts.script).toBe(path.join(SCRIPTS, checker));
			expect(spec).toBe(load(path.join(SCRIPTS, checker)).SPEC);
			expect(argv).toEqual([
				"--root",
				committed,
				"--touched-by",
				head,
				...extra,
			]);
		});

		it("runs the real checker in-process, silent on a repo it cannot read", async () => {
			const { root } = hookRepo("post-commit-touched-by-real-");
			expect(
				await STEPS.touchedByRow(checker)(
					STEPS.buildRunIo({ cwd: root, env: buildHookEnv() }),
					programs,
				),
			).toMatchObject(SILENT);
		}, 60_000);

		it("prints the checker's report, run on this commit alone", async () => {
			const { root, head } = hookRepo("post-commit-touched-by-warn-");
			const { out } = await runStep(root, buildWarnResult);
			expect(out).toContain("This commit changed a guard");
			expect(out).toContain(`--root ${root} --touched-by ${head}`);
			expect(out).toContain("WARN: 1 finding this commit expired");
		});

		it("unsets the three git redirects, so the checker's git reads resolve from its own root", async () => {
			const { root } = hookRepo("post-commit-touched-by-env-");
			const { out } = await runStep(
				root,
				() => ({
					...SILENT,
					stderr: `env: ${["GIT_INDEX_FILE", "GIT_DIR", "GIT_WORK_TREE"].map((k) => process.env[k] ?? "-").join(",")}\n`,
				}),
				{ GIT_DIR: ".git", GIT_WORK_TREE: "." },
			);
			expect(out).toBe("env: -,-,-\n");
		});

		it("hands the checker the after-commit ceiling, unless the env sets one (#7795)", async () => {
			const { root } = hookRepo("post-commit-touched-by-ceiling-env-");
			const buildEcho = () => ({
				...SILENT,
				stderr: `ceiling: ${process.env.WFC_TOUCHED_BY_CEILING_MS}\n`,
			});
			expect(
				(
					await runStep(root, buildEcho, {
						WFC_TOUCHED_BY_CEILING_MS: undefined,
					})
				).out,
			).toBe(`ceiling: ${AFTER_COMMIT_CEILING_MS}\n`);
			expect(
				(await runStep(root, buildEcho, { WFC_TOUCHED_BY_CEILING_MS: "5000" }))
					.out,
			).toBe("ceiling: 5000\n");
		});

		it("prints nothing on an OK run, the commit having expired nothing", async () => {
			const { root } = hookRepo("post-commit-touched-by-ok-");
			const { out } = await runStep(root, () => ({
				...SILENT,
				stderr: "OK: HEAD expired nothing.\n",
			}));
			expect(out).toBe("");
		});

		it("prints nothing where the checker is BROKEN or throws, as an adopter with no anchors file is", async () => {
			const { root } = hookRepo("post-commit-touched-by-broken-");
			for (const stderr of [
				"BROKEN: no baseline\n",
				"BROKEN: the check threw: Error: boom\n",
			])
				expect(
					(await runStep(root, () => ({ exit: 2, stdout: "", stderr }))).out,
				).toBe("");
		});

		it("prints the BROKEN line of a run its git ceiling stopped, so a stalled commit says why (#2210)", async () => {
			const line =
				"BROKEN: --touched-by passed its 30s ceiling waiting on git diff-tree HEAD, and killed it; nothing it found is reported.";
			const { root } = hookRepo("post-commit-touched-by-ceiling-");
			const { out } = await runStep(root, () => ({
				exit: 2,
				stdout: "",
				stderr: `${line}\n`,
			}));
			expect(out).toBe(`${line}\n`);
		});

		it.each([
			[
				"is BROKEN",
				(): Result => ({ exit: 2, stdout: "", stderr: "BROKEN\n" }),
			],
			[
				"throws",
				(): Result => {
					throw new Error("boom");
				},
			],
		])(
			"lists the step as not run, saying nothing, where an interrupted run's checker %s (#8724)",
			async (_how, answer) => {
				const { root } = hookRepo("post-commit-touched-by-interrupted-");
				quietPrograms();
				let signal: number | null = null;
				stubCheck(() => {
					signal = 143;
					return answer();
				});
				const stopped: string[] = [];
				const r = await runAfterCommit(
					{ cwd: root, env: buildHookEnv() },
					[id],
					{
						interrupted: async () => signal,
						stopped: (step) => stopped.push(step),
					},
				);
				expect(r.stdout).toBe("");
				expect(r.stderr).not.toContain("threw");
				expect(stopped).toEqual([id]);
			},
		);

		it("names a checker run that rejects in one line, and the other steps still run", async () => {
			const { root } = hookRepo("post-commit-touched-by-reject-");
			const quiet = quietPrograms();
			const check = stubCheck((_spec, _argv, { script }) => {
				if (script.endsWith(checker)) throw new Error("boom");
				return SILENT;
			});
			const r = await runAfterCommit({ cwd: root, env: buildHookEnv() });
			expect(r.exit).toBe(0);
			expect(r.stderr).toBe(`after-commit: the ${id} step threw: boom\n`);
			expect(quiet["report-new-shared-faults.js"]).toHaveBeenCalledOnce();
			expect(check).toHaveBeenCalledTimes(2);
		});

		it("prints the report through the after-commit run", async () => {
			const { root } = hookRepo("post-commit-touched-by-run-");
			quietPrograms();
			stubCheck((_spec, argv, { script }) =>
				script.endsWith(checker) ? buildWarnResult(argv) : SILENT,
			);
			const r = await runAfterCommit({ cwd: root, env: buildHookEnv() });
			expect(r.stdout).toContain("This commit changed a guard");
		});
	},
);

it("passes --shadow-log only to a guard-registry checker whose SPEC declares it, as an older worktree's does not (#8136)", async () => {
	const repo = buildTempRepo("post-commit-shadow-older-", temps);
	fs.writeFileSync(path.join(repo.root, "a.txt"), "x");
	repo.git("add", "-A");
	repo.git("commit", "-q", "-m", "one");
	const check = stubCheck(() => SILENT);
	const older = {
		...programs,
		load: () => ({ SPEC: { flags: ["--review"] } }),
	} as unknown as typeof programs;
	await STEPS.touchedByRow("check-guard-registry.js", [SHADOW_LOG_FLAG])(
		STEPS.buildRunIo({ cwd: repo.root, env: buildHookEnv() }),
		older,
	);
	const [, argv] = check.mock.calls[0];
	expect(argv).not.toContain(SHADOW_LOG_FLAG);
	expect(argv).toContain("--touched-by");
});

describe("the after-commit run's type-check", () => {
	it("says nothing of a config read an interrupted run could not make (#8724)", async () => {
		const repo = buildTempRepo("post-commit-typecheck-interrupted-", temps);
		fs.mkdirSync(path.join(repo.root, ".claude"));
		fs.writeFileSync(path.join(repo.root, ".claude/workflow-core.json"), "{");
		fs.writeFileSync(path.join(repo.root, "a.ts"), "x");
		repo.git("add", "-A");
		repo.git("commit", "-q", "-m", "one");
		let asked = 0;
		const stopped: string[] = [];
		const r = await runAfterCommit(
			{ cwd: repo.root, env: buildHookEnv() },
			["typecheck"],
			{
				interrupted: async () => (asked++ ? 143 : null),
				stopped: (step) => stopped.push(step),
			},
		);
		expect(r.stderr).not.toContain("could not be read");
		expect(stopped).toEqual(["typecheck"]);
	});
});
