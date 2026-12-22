import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	buildTempRepo,
	registerTempCleanup,
} from "./precommit-gate-harness.js";
import { ROOT } from "./precommit-gate-testkit.ts";
import { shellQuote } from "./sh-quote.mts";

const MODULE = path.join(ROOT, "scripts", "lib", "commit-route.js");
const temps = registerTempCleanup(afterEach);

const HOOKS = [
	"applypatch-msg",
	"pre-applypatch",
	"post-applypatch",
	"pre-commit",
	"pre-merge-commit",
	"prepare-commit-msg",
	"commit-msg",
	"post-commit",
];

const ASK = `process.stdout.write(require(${JSON.stringify(MODULE)}).commitRoute(process.argv[1], process.argv[2]))`;

function markerHook(hook: string): string {
	const ask = `route="$(node -e ${shellQuote(ASK)} ${shellQuote(hook)} "$(git rev-parse --absolute-git-dir)")"`;
	const log = `echo "\${WFC_ASKER:+$WFC_ASKER>}${hook} $route" >> "$ROUTE_LOG"`;
	const nested =
		hook === "pre-merge-commit"
			? `WFC_ASKER=pre-merge-commit "$(dirname "$0")/pre-commit"\n`
			: "";
	return `#!/bin/sh\n[ "$LABEL" = act ] || exit 0\n${ask}\n${log}\n${nested}`;
}

type Git = (...args: string[]) => string;

function buildRouteRepo() {
	const { root } = buildTempRepo("commit-route-", temps);
	const log = path.join(root, ".git", "route.log");
	const hooks = path.join(root, ".git", "marker-hooks");
	fs.mkdirSync(hooks);
	for (const h of HOOKS)
		fs.writeFileSync(path.join(hooks, h), markerHook(h), { mode: 0o755 });
	let label = "setup";
	const buildEnv = () => ({
		...process.env,
		GIT_EDITOR: "true",
		LABEL: label,
		ROUTE_LOG: log,
	});
	const git: Git = (...args) =>
		execFileSync("git", args, { cwd: root, env: buildEnv(), encoding: "utf8" });
	const stops = (...args: string[]) =>
		expect(
			spawnSync("git", args, { cwd: root, env: buildEnv(), stdio: "ignore" })
				.status,
		).not.toBe(0);
	git("config", "core.hooksPath", hooks);
	const commit = (file: string, body: string) => {
		fs.writeFileSync(path.join(root, file), `${body}\n`);
		git("add", "--", file);
		git("commit", "-qm", `${file} ${body}`);
	};
	commit("f", "base");
	const base = git("symbolic-ref", "--short", "HEAD").trim();
	return {
		root,
		git,
		stops,
		commit,
		base,
		act: () => {
			label = "act";
		},
		routes: () =>
			fs.existsSync(log)
				? fs.readFileSync(log, "utf8").split("\n").filter(Boolean)
				: [],
	};
}

export type Repo = ReturnType<typeof buildRouteRepo>;

export function forked(r: Repo, files: string[], baseFile = "m"): void {
	r.git("checkout", "-q", "-b", "side");
	for (const f of files) r.commit(f, "side");
	r.git("checkout", "-q", r.base);
	r.commit(baseFile, "moved");
}

export const buildCommitHookLines = (route: string, from = "pre-commit") =>
	["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit"]
		.slice(["pre-commit", "prepare-commit-msg"].indexOf(from))
		.map((h) => `${h} ${route}`);

export const repeatTwice = (lines: string[]) => [...lines, ...lines];

export type RouteCase = [string, (r: Repo) => void, string[]];

export const describeHookRoutes = (cases: RouteCase[]) =>
	describe("the route each hook reads, through real git (#1503)", () => {
		it.each(cases)(
			"%s: each hook reads the route the marker table gives it",
			(_name, drive, expected) => {
				const r = buildRouteRepo();
				drive(r);
				expect(r.routes()).toEqual(expected);
			},
		);
	});
