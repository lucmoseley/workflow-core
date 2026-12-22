import fs from "node:fs";
import path from "node:path";
import { freshSandbox } from "./arbiter-testkit.ts";
import { defineTemplate, emptyRepoTemplate } from "./git-fixture.ts";
import { morningReviewFixture } from "./morning-review-fixture.ts";
import { runInProcess } from "./run-in-process.js";

export const SCRIPT = path.resolve(__dirname, "../answer-review-reversals.js");

export const sb = freshSandbox();

const emptyRepo = defineTemplate(emptyRepoTemplate);

export const {
	ago,
	heldGh,
	home,
	readCreated,
	refillFile,
	run,
	buildRunEnv,
	seed,
	stub,
	wfc,
} = morningReviewFixture(sb, SCRIPT);

export const writeTrackerConfig = (root: string, tracker: string) => {
	fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(root, ".claude", "workflow-core.json"),
		JSON.stringify({ contract: 1, founder: "T", tracker }),
	);
};

export function runFromClone() {
	const clone = emptyRepo.instantiate(path.join(sb.dir, "clone"));
	writeTrackerConfig(clone, "Acme/WFC");
	const { CLAUDE_PROJECT_DIR: _harnessOnly, ...env } = buildRunEnv();
	return runInProcess(SCRIPT, [], { cwd: clone, env });
}

export const REQUEST_URL =
	"https://github.com/acme/wfc/issues/5#issuecomment-50";

export const buildOpenReview = () => ({
	number: 5,
	title: "Morning review — 2000-01-01",
	state: "OPEN",
	createdAt: ago(24),
	body: [
		"## Still-caught delegated decisions",
		"",
		"### acme/wfc",
		"",
		"1. acme/wfc#2 — `Inside the window` — taken: `(A) keep` (52%) — [#2 comment](https://github.com/acme/wfc/issues/2#issuecomment-1)",
		"",
	].join("\n"),
	comments: [{ url: REQUEST_URL, body: "reverse 1\nreverse 9" }],
});

export const readReplies = () =>
	JSON.parse(fs.readFileSync(stub("reviews.json"), "utf8"))
		.find((i: { number: number }) => i.number === 5)
		.comments.slice(1)
		.map((c: { body: string }) => c.body);
