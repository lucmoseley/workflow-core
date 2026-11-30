// @vitest-environment node

import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { gitLocalEnvVars, withoutGitLocalEnv } from "./git-local-env.js";

describe("the git-local variables", () => {
	it("are every name git rev-parse --local-env-vars prints, GIT_CONFIG among them", () => {
		const live = execFileSync("git", ["rev-parse", "--local-env-vars"], {
			encoding: "utf8",
		})
			.split("\n")
			.filter(Boolean);
		expect(gitLocalEnvVars()).toEqual(live);
		expect(live).toContain("GIT_CONFIG");
	});

	it("are dropped from an env that keeps every other variable", () => {
		const env = withoutGitLocalEnv({
			GIT_CONFIG: "/x",
			GIT_DIR: "/y",
			GIT_AUTHOR_NAME: "a",
			PATH: "/bin",
		});
		expect(env).toEqual({ GIT_AUTHOR_NAME: "a", PATH: "/bin" });
	});
});
