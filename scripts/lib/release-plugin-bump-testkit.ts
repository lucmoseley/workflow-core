import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LINKS_GRAPHQL_FAKE } from "./gh-fake.ts";
import { installGhServer, stubGhScript } from "./gh-stub.ts";
import { dir, git, landed, SCRIPT, write } from "./release-plugin-testkit.ts";
import {
	buildAdopter,
	buildHome,
	publishAdopter,
} from "./release-walk-testkit.ts";
import { runInProcess } from "./run-in-process.js";
import { shellQuote } from "./sh-quote.mts";

const linkReads = installGhServer(
	`${LINKS_GRAPHQL_FAKE}
const fs = require("node:fs");
const a = argv;
const j = a.join(" ");
if (a[1] === "graphql") serveHandlerAnswer(answerLinks(a, () => ({})));
const id = /^repos\\/[^/]+\\/[^/]+\\/issues\\/(\\d+)$/.exec(a[1] ?? "");
if (id && j.endsWith("--jq .id")) { const n = Number(id[1]); out((n === 100 ? 9100 : n * 100) + "\\n"); exit(0); }
const list = /^repos\\/([^/]+\\/[^/]+)\\/issues\\/(\\d+)\\/dependencies\\/blocked_by$/.exec(a[1] ?? "");
const posted = fs.readFileSync(env.GH_LINK_RECORD, "utf8").split("\\n")
	.map((l) => /^api --method POST (repos\\/[^ ]+\\/dependencies\\/blocked_by) -F issue_id=(\\d+)$/.exec(l))
	.filter((m) => m && m[1] === a[1])
	.map((m) => ({ number: m[2] === "9100" && !a[1].includes("/issues/100/") ? 100 : Number(m[2]) / 100, state: "open", repository_url: "https://api.github.com/repos/" + list[1] }));
out(JSON.stringify([posted]));
`,
);

const bumpStub = (stubDir: string, record: string, listed = "[]") => {
	const reads = path.join(stubDir, "link-reads");
	fs.writeFileSync(reads, linkReads().script, { mode: 0o755 });
	return stubGhScript(
		stubDir,
		`#!/bin/sh\nprintf '%s\\n' "$*" >> ${shellQuote(record)}\ncase "$*" in\n  "api graphql "*|*" --jq .id"|*"/dependencies/blocked_by --paginate --slurp") GH_LINK_RECORD=${shellQuote(record)} exec ${shellQuote(reads)} "$@" ;;\n  *"repos/adopter-b/forbidden-repo/issues -f"*) echo "gh: HTTP 403: Resource not accessible" >&2; exit 1 ;;\n  *"repos/adopter-d/numberless-repo/issues -f"*) echo '{"id":9100}' ;;\n  *garbled-repo/issues\\?*) echo "<html>" ;;\n  *"/issues?"*) printf '%s' ${shellQuote(`[${listed}]`)} ;;\n  *"POST repos/"*"/issues -f"*) echo '{"number":100,"id":9100}' ;;\nesac\nexit 0\n`,
	);
};

const buildAdopters = (tmp: string, repos: (string | null)[]) =>
	repos.forEach((tracker, i) => {
		const root = buildAdopter(tmp, "v1.0.0", `a${i}`);
		fs.writeFileSync(
			path.join(root, ".claude", "workflow-core.json"),
			JSON.stringify(
				tracker === null ? {} : { tracker: tracker.replace(/^core:/, "") },
			),
		);
		if (tracker === "worktree:") {
			fs.writeFileSync(path.join(root, ".git"), "gitdir: elsewhere\n");
			return;
		}
		if (tracker?.startsWith("core:")) {
			fs.mkdirSync(path.join(root, ".claude-plugin"));
			fs.writeFileSync(
				path.join(root, ".claude-plugin", "plugin.json"),
				JSON.stringify({ name: "workflow-core" }),
			);
		}
		publishAdopter(tmp, root);
	});

export const fileBumps = (gh: string, repos: (string | null)[]) => {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bump-home-"));
	try {
		buildAdopters(tmp, repos);
		return runInProcess(SCRIPT, ["--file-bump-issues"], {
			cwd: dir,
			env: {
				...process.env,
				CLAUDE_PROJECT_DIR: dir,
				HOME: buildHome(tmp),
				WFC_GH: gh,
				WFC_LINK_SLEEP: "0",
			},
		});
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
};

export const withBumpStub = (
	listed: string,
	fn: (gh: string, calls: () => string) => void,
) => {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gh-stub-"));
	const record = path.join(tmp, "calls.jsonl");
	try {
		write("scripts/lib/resolve-core.js", "process.exit(0);\n");
		git("add", "--all");
		git("commit", "-qm", "ship an upgrade that changes nothing");
		landed();
		fn(bumpStub(tmp, record, listed).gh, () => fs.readFileSync(record, "utf8"));
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
};

export const buildBump = (
	number: number,
	tag: string,
	assignees: string[] = [],
) => ({
	number,
	id: number * 100,
	title: `Bump workflow-core to ${tag}`,
	assignees,
});
