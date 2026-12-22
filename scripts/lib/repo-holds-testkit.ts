import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { readGhAnswer } from "./gh-fake.ts";
import { buildPage, buildPrintedAnswer, stubGhRoutes } from "./gh-stub.ts";
import { ISSUE, LOGGED_OUT, NOW, probedCheckout } from "./repo-hold-fixture.ts";
import { buildHoldLines, holdsDir, tendHolds } from "./repo-holds.js";

export let dir: string;
export let repo: string;
export const at = (name: string) => path.join(dir, name);

export const writeConfig = (root: string) => {
	fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(root, ".claude", "workflow-core.json"),
		JSON.stringify({ tracker: "o/r" }),
	);
};

export const ghLog = () => at("gh-log");
export const readGhCalls = () =>
	fs.existsSync(ghLog())
		? fs.readFileSync(ghLog(), "utf8").split("\n").filter(Boolean)
		: [];
export const readFiled = () =>
	readGhCalls().filter((l) => l.startsWith("issue create"));

export const serve = ({
	open = [] as { number: number; title: string }[],
	isFiling = true,
	isClosing = true,
	states = {} as Record<number, string>,
} = {}) => {
	const routes = fs.mkdtempSync(path.join(dir, "gh-routes-"));
	const { gh } = stubGhRoutes(
		routes,
		{
			"issue list *": buildPrintedAnswer(JSON.stringify(open)),
			"repos/o/r/labels": isFiling
				? buildPage("labelsPage", [
						{ name: "takes:triage" },
						{ name: "origin:incident" },
					])
				: readGhAnswer(LOGGED_OUT),
			"issue create *": buildPrintedAnswer(
				`https://github.com/o/r/issues/${ISSUE}\n`,
			),
			...(isClosing
				? { [`issue close ${ISSUE} *`]: buildPrintedAnswer("") }
				: {}),
			...Object.fromEntries(
				Object.entries(states).map(([n, state]) => [
					`issue view ${n} *`,
					buildPrintedAnswer(`${state}\n`),
				]),
			),
			"*": readGhAnswer(LOGGED_OUT),
		},
		{ log: ghLog(), bodies: at("bodies") },
	);
	vi.stubEnv("WFC_GH", gh);
};

export const tick = (
	now = NOW,
	served = [repo],
	probe?: Parameters<typeof tendHolds>[3]["probe"],
) => {
	const lines: string[] = [];
	const broken = tendHolds(served, served, now, {
		log: (l) => lines.push(l),
		probe,
	});
	return { broken, text: lines.join("\n") };
};

export const status = (now = NOW, roots = [repo]) =>
	buildHoldLines(roots, now).join("\n");

export const dotGit = (name: string) => path.join(repo, ".git", name);
export const breakHead = () => fs.writeFileSync(dotGit("HEAD"), "junk\n");
export const store = () => holdsDir(repo);

export function repoHoldsSandbox() {
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "repo-holds-"));
		repo = at("repo");
		probedCheckout.instantiate(repo);
		writeConfig(repo);
		vi.stubEnv("WFC_REFILL_DIR", dir);
		vi.stubEnv("WFC_MODULES", "");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		fs.rmSync(dir, { recursive: true, force: true });
	});
}
