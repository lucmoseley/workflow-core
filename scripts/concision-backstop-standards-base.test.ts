// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	BIG_CODE,
	backstopFixture,
	buildEnv,
	cfg,
	dir,
	INJECTOR,
	ME,
	record,
	repo,
	run,
	spawnBackstop,
	write,
} from "./lib/concision-backstop-testkit.ts";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import { installLib } from "./lib/lib-install-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

backstopFixture();

describe("attribution — the mantahostels#114 regression", () => {
	describe("the standards base and local file (#965)", () => {
		const core = () => path.join(dir, "core");
		const basePath = () => path.join(core(), "docs", "code-standards-base.md");
		const withBase = () => {
			fs.mkdirSync(path.dirname(basePath()), { recursive: true });
			fs.writeFileSync(basePath(), "base\n");
		};
		const nag = () => {
			write("scripts/mine.ts", `${BIG_CODE}\n`);
			record("scripts/mine.ts", ME);
			return run("stop", ME, { WFC_SCRIPT_ROOT: core() }) as string;
		};
		const readLog = () => readGuardErrorsLog(cfg);
		const readInjected = () => {
			const opener =
				"You invoked /code-review, whose vendored skill file cannot carry project rules. ";
			const ctx = JSON.parse(
				runInProcess(INJECTOR, [], {
					cwd: repo,
					stdin: JSON.stringify({
						prompt: "/code-review",
						hook_event_name: "UserPromptSubmit",
						session_id: "injector-twin",
					}),
					env: {
						...buildEnv(),
						WFC_SCRIPT_ROOT: core(),
						WFC_GH: "false",
						WFC_REVIEW_TIER_HOOK: path.join(dir, "no-tier-hook"),
					},
				}).stdout,
			).hookSpecificOutput.additionalContext as string;
			const at = ctx.indexOf(opener) + opener.length;
			return ctx.slice(at, ctx.indexOf(" Reviewer type", at));
		};
		const expectInjectorText = (reason: string) =>
			expect(reason).toContain(`${readInjected()} Then run the concision-pass`);

		it("both present: hands over both paths", () => {
			withBase();
			write("docs/code-standards.md", "standards\n");
			const reason = nag();
			expectInjectorText(reason);
			expect(reason).toContain(
				`Hand the Standards axis, in its prompt, base \`${basePath()}\` and local \`docs/code-standards.md\`.`,
			);
			expect(reason).toContain('"§X2 (base), excepted by local row 2"');
			expect(reason).toContain('"Smells not raised" (or "Suppressions")');
			expect(reason).toContain("`Base unreadable: <path>`");
			expect(readLog()).not.toContain("standards base absent");
		});

		it("base only: hands over the base and says it applies unchanged", () => {
			withBase();
			const reason = nag();
			expectInjectorText(reason);
			expect(reason).toContain(
				`Hand the Standards axis the base \`${basePath()}\``,
			);
			expect(reason).toContain(
				"`No local standards file: the base applies unchanged.`",
			);
			expect(readLog()).not.toContain("standards base absent");
		});

		it("local only: hands over the local file, names the absent base and logs it", () => {
			write("docs/code-standards.md", "standards\n");
			const reason = nag();
			expectInjectorText(reason);
			expect(reason).toContain(
				"hand the Standards axis only the local `docs/code-standards.md`",
			);
			expect(reason).toContain(
				`\`No standards base: ${basePath()} is absent.\``,
			);
			expect(reason).not.toContain("Hand the Standards axis the base");
			expect(readLog()).toContain("standards base absent");
			expect(readLog()).toContain(basePath());
		});

		it("neither: hands over neither path and names both missing", () => {
			const reason = nag();
			expectInjectorText(reason);
			expect(reason).toContain("hand the Standards axis neither.");
			expect(reason).toContain(
				`\`No standards base or local file: ${basePath()} and docs/code-standards.md are absent.\``,
			);
			expect(reason).not.toContain("No standards file:");
			expect(readLog()).toContain("standards base absent");
		});

		it("names the host's GLOSSARY.md for base §G8 where it exists (#1373)", () => {
			withBase();
			write("GLOSSARY.md", "# Glossary\n");
			const reason = nag();
			expect(reason).toContain(
				"Hand the Standards axis `GLOSSARY.md` too, for base §G8.",
			);
			expectInjectorText(reason);
		});

		it("names no glossary where the host has none (#1373)", () => {
			withBase();
			expect(nag()).not.toContain("GLOSSARY.md");
		});

		it("spells the default base at the install root when review-standards.sh cannot be sourced (#2096)", () => {
			const install = path.join(dir, "install");
			fs.mkdirSync(path.join(install, "scripts", "lib"), { recursive: true });
			for (const f of ["concision-backstop.sh", "session-arbiter.js"])
				fs.symlinkSync(
					path.join(__dirname, f),
					path.join(install, "scripts", f),
				);
			installLib(path.join(install, "scripts", "lib"), {
				keep: (f) => f !== "review-standards.sh",
				link: true,
			});
			write("scripts/mine.ts", `${BIG_CODE}\n`);
			record("scripts/mine.ts", ME);
			const r = spawnBackstop(
				"stop",
				ME,
				{},
				path.join(install, "scripts", "concision-backstop.sh"),
			);
			const reason = JSON.parse(r.stdout).reason as string;
			expect(reason).toContain(
				`base \`${install}/docs/code-standards-base.md\``,
			);
		});

		it("logs nothing at a Stop that does not nag", () => {
			run("stop", ME, { WFC_SCRIPT_ROOT: core() });
			expect(readLog()).not.toContain("standards base absent");
		});
	});
});
