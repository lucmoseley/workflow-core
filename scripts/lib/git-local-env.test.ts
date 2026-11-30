// @vitest-environment node

import { describe, expect, it } from "vitest";
import { readGitLocalEnvVars, withoutGitRedirects } from "./git-local-env.js";

describe("the git-local variables", () => {
	it("include GIT_CONFIG beside the repository locators", () => {
		expect(readGitLocalEnvVars()).toEqual(
			expect.arrayContaining(["GIT_CONFIG", "GIT_DIR", "GIT_WORK_TREE"]),
		);
	});

	it("are dropped from an env that keeps the config-injection pairs and every other variable", () => {
		const env = withoutGitRedirects({
			GIT_CONFIG: "/x",
			GIT_DIR: "/y",
			GIT_CONFIG_COUNT: "1",
			GIT_CONFIG_KEY_0: "gc.auto",
			GIT_CONFIG_VALUE_0: "0",
			GIT_CONFIG_PARAMETERS: "'a.b'='1'",
			GIT_AUTHOR_NAME: "a",
		});
		expect(env).toEqual({
			GIT_CONFIG_COUNT: "1",
			GIT_CONFIG_KEY_0: "gc.auto",
			GIT_CONFIG_VALUE_0: "0",
			GIT_CONFIG_PARAMETERS: "'a.b'='1'",
			GIT_AUTHOR_NAME: "a",
		});
	});
});
