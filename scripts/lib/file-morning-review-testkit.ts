import path from "node:path";
import { freshSandbox } from "./arbiter-testkit.ts";
import { morningReviewFixture } from "./morning-review-fixture.ts";

// code-edges loads: ../check-idle-efforts.js
export const SCRIPT = path.resolve(__dirname, "..", "file-morning-review.js");

export const sb = freshSandbox();

export const {
	ago,
	readCreated,
	refillFile,
	run,
	buildRunEnv,
	seed,
	stub,
	wfc,
} = morningReviewFixture(sb, SCRIPT);

const localDate = (d: Date) =>
	[d.getFullYear(), d.getMonth() + 1, d.getDate()]
		.map((v) => String(v).padStart(2, "0"))
		.join("-");
export const TODAY = `Morning review — ${localDate(new Date())}`;
