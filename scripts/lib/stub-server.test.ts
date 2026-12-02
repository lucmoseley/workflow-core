// @vitest-environment node

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	buildHandlerPort,
	GH_STUB_LABEL,
	installGhStubServer,
	stubGhHandler,
	stubGhScript,
} from "./gh-stub";
import { buildServerClient } from "./stub-server.js";
import { installStubServer, serveStub } from "./stub-server-kit";

const HANDLER = String.raw`
if (argv[0] === "echo") { out(JSON.stringify({ argv, cwd, stdin, sb: env.SB }) + "\n"); err("on stderr\n"); exit(3); }
if (argv[0] === "throw") throw new Error("handler broke");
if (argv[0] === "nul") { out("a\0b"); exit(0); }
if (argv[0] === "hold") { require("node:fs").writeFileSync(env.HELD, ""); hold(); }
out("fell through\n");
`;

const stubGh = installGhStubServer(HANDLER);
const server = installStubServer(HANDLER, { label: "test stub" });

let dir: string;
beforeEach(() => {
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gh-stub-")));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const call = (args: string[], input?: string) =>
	spawnSync(stubGh(dir).gh, args, {
		cwd: dir,
		env: { ...process.env, SB: "a=b" },
		encoding: "utf8",
		input,
		maxBuffer: 8 * 1024 * 1024,
	});

it("hands the handler argv, cwd, the environment and a named stdin verbatim, and returns its streams and status", () => {
	const args = ["echo", "two words", "a\nnewline", "", "--body-file", "-"];
	const r = call(args, "body\n\nends\n");
	expect(r.stderr).toBe("on stderr\n");
	expect(r.status).toBe(3);
	expect(JSON.parse(r.stdout)).toEqual({
		argv: args,
		cwd: dir,
		stdin: "body\n\nends\n",
		sb: "a=b",
	});
});

it("reads no stdin where no argument names it", () => {
	const r = call(["echo"], "unread");
	expect(JSON.parse(r.stdout).stdin).toBe("");
});

it("exits 0 where the handler ends without exit, and 1 naming the error where it throws", () => {
	expect(call(["other"])).toMatchObject({
		status: 0,
		stdout: "fell through\n",
	});
	const r = call(["throw"]);
	expect(r.status).toBe(1);
	expect(r.stderr).toContain("Error: handler broke");
});

it("carries a body larger than one socket read whole, through the `x=@-` form too", () => {
	const body = "line of a long body\n".repeat(60_000);
	const r = call(["echo", "-F", "body=@-"], body);
	expect(r.status).toBe(3);
	expect(JSON.parse(r.stdout).stdin).toBe(body);
});

it("refuses, exit 1, an answer holding a NUL, naming why, rather than misaligning the streams", () => {
	const r = call(["nul"]);
	expect(r.status).toBe(1);
	expect(r.stdout).toBe("");
	expect(r.stderr).toBe(
		"gh stub: the handler answered a NUL, which the wire cannot carry\n",
	);
	expect(
		spawnSync(stubGhScript(dir, server().script).gh, ["nul"], {
			encoding: "utf8",
		}).stderr,
	).toBe(
		"test stub: the handler answered a NUL, which the wire cannot carry\n",
	);
});

it("exits 70 naming the port where no server answers", async () => {
	const gone = await serveStub(HANDLER, { label: GH_STUB_LABEL });
	await gone.close();
	const port = /tcp\/127\.0\.0\.1\/(\d+)/.exec(gone.script)?.[1];
	const r = spawnSync(stubGhScript(dir, gone.script).gh, ["echo"], {
		encoding: "utf8",
	});
	expect(r.status).toBe(70);
	expect(r.stderr).toBe(`gh stub: no answer from the server on port ${port}\n`);
	const labelled = buildServerClient(gone.port, { label: "test stub" });
	expect(
		spawnSync(stubGhScript(dir, labelled).gh, ["echo"], { encoding: "utf8" })
			.stderr,
	).toBe(`test stub: no answer from the server on port ${port}\n`);
});

it("answers as stubGhHandler's per-call gh does, for the same handler and call (#4311)", () => {
	const perCall = stubGhHandler(path.join(dir, "held"), HANDLER).gh;
	for (const [args, input] of [
		[["echo", "a b", "--body-file", "-"], "body\n"],
		[["echo", "--input", "x@-"], "piped\n"],
		[["echo"], "unread"],
		[["other"], undefined],
	] as const) {
		const opts = {
			cwd: dir,
			env: { ...process.env, SB: "a=b" },
			encoding: "utf8" as const,
			input,
		};
		const held = spawnSync(perCall, [...args], opts);
		const served = call([...args], input);
		expect([held.status, held.stdout, held.stderr]).toEqual([
			served.status,
			served.stdout,
			served.stderr,
		]);
	}
});

it("answers in-process as the served gh does, for the same handler and call (#5148)", () => {
	const port = buildHandlerPort(HANDLER, {
		env: { ...process.env, SB: "a=b" },
		cwd: dir,
	});
	const inProcess = (args: string[], input?: string) => {
		try {
			return { status: 0, stdout: port(args, { input }), stderr: "" };
		} catch (e) {
			const { status, stdout, stderr } = e as {
				status: number;
				stdout: string;
				stderr: string;
			};
			return { status, stdout, stderr };
		}
	};
	for (const [args, input] of [
		[["echo", "a b", "--body-file", "-"], "body\n"],
		[["echo", "--input", "x@-"], "piped\n"],
		[["echo"], "unread"],
		[["other"], undefined],
	] as const) {
		const served = call([...args], input);
		expect(inProcess([...args], input)).toEqual({
			status: served.status,
			stdout: served.stdout,
			stderr: served.stderr,
		});
	}
	const broke = inProcess(["throw"]);
	const served = call(["throw"]);
	expect([broke.status, broke.stderr.split("\n")[0]]).toEqual([
		served.status,
		served.stderr.split("\n")[0],
	]);
});

it("sends stdin on every call, under the variables it exports, where the client reads stdin always (#6153)", () => {
	const script = buildServerClient(server().port, {
		label: "test stub",
		stdin: "always",
		env: { SB: "it's set" },
	});
	const r = spawnSync(stubGhScript(dir, script).gh, ["echo"], {
		cwd: dir,
		encoding: "utf8",
		input: "unnamed\n",
	});
	expect(JSON.parse(r.stdout)).toMatchObject({
		stdin: "unnamed\n",
		sb: "it's set",
	});
});

it("leaves a held call unanswered until its caller is killed (#6153)", async () => {
	const held = path.join(dir, "held");
	const child = spawn(stubGh(dir).gh, ["hold"], {
		env: { ...process.env, HELD: held },
	});
	const closed = new Promise<NodeJS.Signals | null>((resolve) =>
		child.once("close", (_code, signal) => resolve(signal)),
	);
	// guess, #6153
	await vi.waitFor(() => expect(fs.existsSync(held)).toBe(true), 10_000);
	expect(child.exitCode).toBeNull();
	child.kill("SIGKILL");
	expect(await closed).toBe("SIGKILL");
	expect(call(["other"]).stdout).toBe("fell through\n");
	expect(() =>
		buildHandlerPort(HANDLER, { env: { HELD: held }, cwd: dir })(["hold"]),
	).toThrow("held gh hold unanswered");
});
