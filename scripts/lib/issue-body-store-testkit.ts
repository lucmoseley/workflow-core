import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { asRecorded } from "./gh-fake.ts";
import { installGhStubServer } from "./gh-stub.ts";
import { runInProcess } from "./run-in-process.js";

export let dir: string;

export let store: string;

let counter: string;

export let gh: string;

const HANDLER = `const fs = require("node:fs");
const path = require("node:path");
const store = env.STUB_STORE;
const counter = env.STUB_COUNTER;
if (argv[0] === "issue" && argv[1] === "view") {
	out(JSON.stringify({ body: fs.readFileSync(store, "utf8"), title: "shell-parse: a corner" }));
	exit(0);
}
if (argv[0] === "repo" && argv[1] === "view") {
	if (env.STUB_REPO_FAILS) {
		err("gh stub: no default repo\\n");
		exit(1);
	}
	out(${JSON.stringify(asRecorded("repoView", { nameWithOwner: "acme/widgets" }))});
	exit(0);
}
if (argv[0] === "issue" && argv[1] === "edit") {
	if (env.STUB_EDIT_FAILS) {
		err("gh stub: an edit was attempted\\n");
		exit(1);
	}
	if (env.STUB_LOCK_SEEN && fs.existsSync(env.STUB_LOCK))
		fs.copyFileSync(env.STUB_LOCK, env.STUB_LOCK_SEEN);
	const n = Number(fs.readFileSync(counter, "utf8")) + 1;
	fs.writeFileSync(counter, String(n));
	const bodyFile = path.resolve(cwd, argv[argv.indexOf("--body-file") + 1]);
	fs.writeFileSync(store, fs.readFileSync(bodyFile, "utf8"));
	const on = (env.STUB_CLOBBER_ON || "").split(",").filter(Boolean);
	if (on.includes("all") || on.includes(String(n))) {
		fs.writeFileSync(store, env.STUB_CLOBBER_BODY);
	}
	exit(0);
}
err("gh stub: unsupported: " + argv.join(" ") + "\\n");
exit(1);
`;

const stubGh = installGhStubServer(HANDLER);

export const readEdits = () => Number(fs.readFileSync(counter, "utf8"));

export const readBody = () => fs.readFileSync(store, "utf8");

export const SCRIPT = path.join(__dirname, "../issue-body.js");

export const ib = (...args: string[]) =>
	runInProcess(SCRIPT, args, { env: process.env });

export function setUpIssueBody(): void {
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "issue-body-test-"));
		store = path.join(dir, "body.md");
		counter = path.join(dir, "edits");
		fs.writeFileSync(counter, "0");
		gh = stubGh(dir).gh;
		vi.stubEnv("WFC_GH", gh);
		vi.stubEnv("STUB_STORE", store);
		vi.stubEnv("STUB_COUNTER", counter);
		vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(dir, "config"));
		vi.stubEnv("CLAUDE_JOB_DIR", path.join(dir, "job"));
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});
}
