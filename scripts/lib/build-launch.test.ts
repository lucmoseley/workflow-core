// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	readBuildArgs,
	readBuildStart,
	routedBuildArgs,
} from "./build-launch.mts";
import { writeBuildTranscript } from "./resume-io-fake.ts";

let dir: string;
let file: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "build-launch-"));
	file = path.join(dir, "s.jsonl");
	vi.stubEnv(
		"WFC_MODEL_ROUTING",
		path.resolve(__dirname, "../fixtures/model-routing/fixture.json"),
	);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const BUILD_ARGS = ["--model", "test-fable-1[1m]", "--effort", "low"];

describe("routedBuildArgs", () => {
	it.each(["/implement 7", "/workflow-core:implement 7", "/implement"])(
		"gives %s the build row's model and effort",
		(prompt) => {
			expect(routedBuildArgs(prompt, false, false)).toEqual(BUILD_ARGS);
		},
	);

	it.each([
		"/triage 7",
		"/pick-next",
		"/wayfinder 7",
		"/implementation 7",
		"run /implement 7",
	])("gives %s none", (prompt) => {
		expect(routedBuildArgs(prompt, false, false)).toEqual([]);
	});

	it("gives a copy-draft ticket's build none (ruling:R8723-2)", () => {
		expect(routedBuildArgs("/implement 7", false, true)).toEqual([]);
	});

	it("gives none where the mode has no build row", () => {
		expect(routedBuildArgs("/implement 7", true, false)).toEqual([]);
	});
});

describe("readBuildArgs", () => {
	it("reads the first model and effort, not a later turn's", () => {
		expect(readBuildArgs(writeBuildTranscript(file))).toEqual(BUILD_ARGS);
	});

	it.each([
		["another command's session", { command: "/triage" }],
		["a build started on the session default", { model: "test-haiku-1" }],
	])("gives none for %s", (_name, opts) => {
		expect(readBuildArgs(writeBuildTranscript(file, opts))).toEqual([]);
	});

	it("reads a copy headed by a compaction summary, its command gone, at the model it carries on", () => {
		writeBuildTranscript(file, { compacted: true });
		expect(readBuildArgs(file)).toEqual(BUILD_ARGS);
	});

	it("gives none where no turn ran on a model it knows", () => {
		writeBuildTranscript(file, { model: "gpt-4" });
		const text = fs.readFileSync(file, "utf8");
		fs.writeFileSync(file, text.replace("test-opus-2", "gpt-5"));
		expect(readBuildArgs(file)).toEqual([]);
	});

	it("moves a build started on a routed-away model to its standard row's", () => {
		writeBuildTranscript(file, { model: "test-sonnet-1", effort: "medium" });
		expect(readBuildArgs(file)).toEqual([
			"--model",
			"test-opus-2[1m]",
			"--effort",
			"medium",
		]);
	});

	it("gives none for a transcript that is not there, and throws on one that will not read", () => {
		expect(readBuildStart(path.join(dir, "absent.jsonl"))).toBeNull();
		expect(() => readBuildArgs(dir)).toThrow("EISDIR");
	});
});
