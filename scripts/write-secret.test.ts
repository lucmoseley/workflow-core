// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { errorLog } from "./lib/arbiter-core.js";
import {
	readEnvFileValue,
	readStoredSecrets,
	secretsFile,
} from "./lib/env-file.js";
import { readKey } from "./lib/jev-gateway.js";
import { keptSpawn } from "./lib/kept-spawn.js";
import { noop } from "./lib/noop.js";
import { LOCK_WAIT_MS } from "./lib/pid-lock.js";
import { plantLiveLock } from "./lib/pid-lock-testkit.ts";
import { SETTLE_MS } from "./lib/read-hidden-testkit.ts";
import { runInProcess, runInProcessAsync } from "./lib/run-in-process.js";
import { plantSocket } from "./lib/socket-fixture.ts";
import {
	buildIsolatedEnv,
	config,
	host,
	makeStoreDir,
	read,
	refused,
	repoTemplate,
	run,
	SCRIPT,
	SECRET,
	store,
	storeIn,
	writeSecretFixture,
} from "./write-secret-testkit.ts";

writeSecretFixture();

const gitIn =
	(cwd: string) =>
	(...args: string[]) =>
		execFileSync("git", args, { cwd, env: buildIsolatedEnv() });

const seed = (text: string) => {
	makeStoreDir();
	fs.writeFileSync(store(), text);
};
const UTF16_WHY = `it opens with a UTF-16 mark or holds a NUL byte, so it looks saved as UTF-16 (Notepad's "Unicode"), which a rewrite would mangle. Re-save it as UTF-8, then re-run.`;
const readFromStore = () => {
	vi.stubEnv("XDG_CONFIG_HOME", config);
	vi.stubEnv("WFC_SECRETS_FILE", undefined);
	vi.stubEnv("AI_GATEWAY_API_KEY", undefined);
};
const modeOf = (p: string) => fs.statSync(p).mode & 0o777;

describe("write-secret", () => {
	it("creates the secrets file owner-only in an owner-only directory, holding exactly the one line, and nothing in the host root", () => {
		const r = run(["API_KEY"], `${SECRET}\n`);
		expect(r.status).toBe(0);
		expect(read()).toBe(`API_KEY=${SECRET}\n`);
		expect(modeOf(store())).toBe(0o600);
		expect(modeOf(path.dirname(store()))).toBe(0o700);
		expect(r.stdout).toBe(`write-secret: added API_KEY in ${store()}\n`);
		expect(r.stderr).toBe("");
		expect(fs.readdirSync(host)).toEqual([".git"]);
	});

	it("leaves every stored secret readable to its readers after a stray `echo X > .env` in the host root (#3161)", () => {
		expect(run(["AI_GATEWAY_API_KEY"], SECRET).status).toBe(0);
		expect(run(["SEAT_KEY"], "seat-value").status).toBe(0);
		execFileSync("sh", ["-c", "echo X=1 > .env"], { cwd: host });
		expect(fs.readFileSync(path.join(host, ".env"), "utf8")).toBe("X=1\n");
		readFromStore();
		expect(readKey()).toBe(SECRET);
		expect(readEnvFileValue(secretsFile(), "SEAT_KEY")).toBe("seat-value");
	});

	it.each([
		["a missing", noop],
		[
			"a symlinked",
			() =>
				fs.symlinkSync(
					path.join(config, "elsewhere"),
					path.join(path.dirname(store()), ".gitignore"),
				),
		],
		[
			"a blanked",
			() =>
				fs.writeFileSync(path.join(path.dirname(store()), ".gitignore"), ""),
		],
		[
			"an unreadable",
			() =>
				fs.writeFileSync(
					path.join(path.dirname(store()), ".gitignore"),
					"*\n",
					{
						mode: 0o000,
					},
				),
		],
	])(
		"the Stop guard's key read writes %s .gitignore beside a store from before #3539, keeping the value (#3663, #3822)",
		(_l, plantIgnore) => {
			seed(`AI_GATEWAY_API_KEY=${SECRET}\n`);
			plantIgnore();
			readFromStore();
			expect(readKey()).toBe(SECRET);
			const ignore = path.join(path.dirname(store()), ".gitignore");
			expect(fs.lstatSync(ignore).isFile()).toBe(true);
			expect(fs.readFileSync(ignore, "utf8")).toBe("*\n");
			expect(read()).toBe(`AI_GATEWAY_API_KEY=${SECRET}\n`);
		},
	);

	it("the Stop guard's key read keeps the value where its .gitignore cannot be written, and logs the fault for check:guard-errors (#3716)", () => {
		vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(config, "claude"));
		vi.stubEnv("CLAUDE_PROJECT_DIR", host);
		seed(`AI_GATEWAY_API_KEY=${SECRET}\n`);
		const dir = path.dirname(store());
		fs.chmodSync(dir, 0o500);
		try {
			readFromStore();
			expect(readKey()).toBe(SECRET);
		} finally {
			fs.chmodSync(dir, 0o700);
		}
		expect(fs.existsSync(path.join(dir, ".gitignore"))).toBe(false);
		expect(fs.readFileSync(errorLog(), "utf8")).toMatch(
			/\tenv-file ignoreStore\t.*EACCES/,
		);
	});

	const runWithReaderGone = async (gone: ("stdout" | "stderr")[]) => {
		const child = keptSpawn("fd").spawn(process.execPath, [SCRIPT, "K"], {
			cwd: host,
			env: buildIsolatedEnv({ CLAUDE_PROJECT_DIR: host }),
			stdio: "pipe",
		});
		let stderr = "";
		if (!gone.includes("stderr"))
			child.stderr.on("data", (d) => {
				stderr += d;
			});
		const exited = new Promise<number | null>((resolve) =>
			child.on("close", resolve),
		);
		await Promise.all(
			gone.map(
				(name) =>
					new Promise((closed) => child[name].destroy().once("close", closed)),
			),
		);
		child.stdin.end(SECRET);
		return { status: await exited, stderr };
	};

	it("exits 0 and says so on stderr where stdout's reader has gone before the success line (#3716, #3823)", async () => {
		const r = await runWithReaderGone(["stdout"]);
		expect(r.status).toBe(0);
		expect(r.stderr).toBe(
			`write-secret: K is stored in ${store()}, but its success line could not be printed (EPIPE).\n`,
		);
		expect(read()).toBe(`K=${SECRET}\n`);
	});

	it("exits 0 with the value stored where stderr's reader has gone as well (#3823)", async () => {
		const r = await runWithReaderGone(["stdout", "stderr"]);
		expect(r.status).toBe(0);
		expect(read()).toBe(`K=${SECRET}\n`);
	});

	it("uses ~/.config where XDG_CONFIG_HOME is unset or relative", () => {
		const home = path.join(config, "home");
		for (const xdg of [undefined, "", "relative/dir"]) {
			const env: Record<string, string> = buildIsolatedEnv({
				CLAUDE_PROJECT_DIR: host,
				HOME: home,
			});
			if (xdg === undefined) delete env.XDG_CONFIG_HOME;
			else env.XDG_CONFIG_HOME = xdg;
			const r = runInProcess(SCRIPT, ["K"], { cwd: host, env, stdin: SECRET });
			expect(r.status).toBe(0);
			expect(r.stdout).not.toContain(SECRET);
			expect(r.stderr).not.toContain(SECRET);
		}
		expect(fs.readFileSync(storeIn(path.join(home, ".config")), "utf8")).toBe(
			`K=${SECRET}\n`,
		);
	});

	it("replaces only that name's value, keeping every other byte, the order and the missing final newline, and tightens the mode to owner-only", () => {
		seed("# keys\nA=1\r\nexport API_KEY = old\r\n\nB='two words'");
		fs.chmodSync(store(), 0o640);
		const r = run(["API_KEY"], SECRET);
		expect(r.status).toBe(0);
		expect(read()).toBe(
			`# keys\nA=1\r\nexport API_KEY = ${SECRET}\r\n\nB='two words'`,
		);
		expect(modeOf(store())).toBe(0o600);
		expect(r.stdout).toBe(`write-secret: replaced API_KEY in ${store()}\n`);
	});

	it("leaves every line only the masker reads as it found it (#3917)", () => {
		const others =
			"my-key=abcdefghij\nmy.key=abcdefghij\nM: abcdefghij\n# K=abcdefghij\n";
		seed(others);
		expect(run(["K"], SECRET).status).toBe(0);
		expect(read()).toBe(`${others}K=${SECRET}\n`);
	});

	it("replaces only the first line of a value a break splits (#3917)", () => {
		seed('K="abcdefgh\nijklmnopq"\n');
		expect(run(["K"], SECRET).status).toBe(0);
		expect(read()).toBe(`K=${SECRET}\nijklmnopq"\n`);
	});

	it("writes a CRLF line its reader reads back (#3542)", () => {
		seed("A=1\r\nK=old\r\n");
		expect(run(["K"], SECRET).status).toBe(0);
		expect(read()).toBe(`A=1\r\nK=${SECRET}\r\n`);
		expect(readEnvFileValue(store(), "K")).toBe(SECRET);
		expect(readEnvFileValue(store(), "A")).toBe("1");
	});

	it("replaces a BOM-led line rather than appending a second, keeping the BOM (#3542)", () => {
		seed("\uFEFFK=old\nA=1\n");
		const r = run(["K"], SECRET);
		expect(r.stdout).toBe(`write-secret: replaced K in ${store()}\n`);
		expect(read()).toBe(`\uFEFFK=${SECRET}\nA=1\n`);
		expect(readEnvFileValue(store(), "K")).toBe(SECRET);
	});

	it.each([
		[
			"a BOM mid-file, as `cat` of two files leaves",
			"A=1\n\uFEFFK=old\n",
			"A=1\n\uFEFFK=",
		],
		["a no-break space before the =", "K\u00A0=old\n", "K\u00A0="],
	])("replaces a line led or spaced by %s (#3542)", (_l, before, prefix) => {
		seed(before);
		const r = run(["K"], SECRET);
		expect(r.stdout).toBe(`write-secret: replaced K in ${store()}\n`);
		expect(read()).toBe(`${prefix}${SECRET}\n`);
		expect(readEnvFileValue(store(), "K")).toBe(SECRET);
	});

	it.each([
		["a CR-only file", "A=1\rK=old\r", 1],
		["a U+2028 inside the line", "A=1\nK=old\u2028tail\n", 2],
	])(
		"refuses with exit 1 a line assigning the name across %s (#3542)",
		(_l, before, line) => {
			seed(before);
			const r = run(["K"], SECRET);
			expect(r.status).toBe(1);
			expect(r.stderr).toBe(
				refused(
					`line ${line} assigns K across a line break (CR, U+2028 or U+2029) that no reader reads past, so its old value would stay in the file. Fix that line by hand, then re-run.`,
				),
			);
			expect(read()).toBe(before);
		},
	);

	it.each([
		[
			'a UTF-16 LE file, as Notepad saves "Unicode"',
			Buffer.from("\uFEFFA=1\r\nK=old\r\n", "utf16le"),
			UTF16_WHY,
		],
		[
			"a UTF-16 LE file without its mark, which decodes as UTF-8",
			Buffer.from("A=1\nK=old\n", "utf16le"),
			UTF16_WHY,
		],
		[
			"a file holding an invalid UTF-8 byte",
			Buffer.concat([
				Buffer.from("A=caf"),
				Buffer.from([0xe9]),
				Buffer.from("\nK=old\n"),
			]),
			"it holds bytes that are not valid UTF-8, which a rewrite would replace with U+FFFD. Re-save it as UTF-8, then re-run.",
		],
	])(
		"refuses with exit 1 %s, its bytes unchanged (#3550)",
		(_l, before, why) => {
			makeStoreDir();
			fs.writeFileSync(store(), before);
			const r = run(["K"], SECRET);
			expect(r.status).toBe(1);
			expect(r.stderr).toBe(refused(why));
			expect(fs.readFileSync(store())).toEqual(before);
		},
	);

	it("writes the first line after a lone BOM (#3542)", () => {
		seed("\uFEFF");
		expect(run(["K"], SECRET).status).toBe(0);
		expect(read()).toBe(`\uFEFFK=${SECRET}\n`);
	});

	it("a second run for the same name replaces the first value", () => {
		run(["API_KEY"], "first-value");
		fs.appendFileSync(store(), "OTHER=x\n");
		run(["API_KEY"], SECRET);
		expect(read()).toBe(`API_KEY=${SECRET}\nOTHER=x\n`);
	});

	it("does not match a name that only shares a prefix", () => {
		seed("API_KEY_OLD=x\nXAPI_KEY=y\n");
		expect(run(["API_KEY"], SECRET).status).toBe(0);
		expect(read()).toBe(`API_KEY_OLD=x\nXAPI_KEY=y\nAPI_KEY=${SECRET}\n`);
	});

	it.each([
		["with a final newline", "A=1\n", `A=1\nK=${SECRET}\n`],
		["without one", "A=1", `A=1\nK=${SECRET}`],
	])(
		"appends a new name to a file %s, keeping that ending",
		(_l, before, after) => {
			seed(before);
			expect(run(["K"], SECRET).status).toBe(0);
			expect(read()).toBe(after);
		},
	);

	it("trims the value, as the readers do", () => {
		run(["K"], `  ${SECRET} \n`);
		expect(read()).toBe(`K=${SECRET}\n`);
	});

	it.each([
		["plain", "a-b_c.d/e+f=", "a-b_c.d/e+f="],
		["with inner spaces", "two words", "two words"],
		["with a #", "pa#ss", "'pa#ss'"],
		["with a $", "pa$ss", "'pa$ss'"],
		["with a backtick", "pa`ss", "'pa`ss'"],
		["ending in a double quote", 'pass"', `'pass"'`],
		["with an inner single quote only", "it's", "it's"],
	])(
		"writes a value %s so the readers get it back: %j",
		(_l, value, written) => {
			expect(run(["K"], value).status).toBe(0);
			expect(read()).toBe(`K=${written}\n`);
			expect(readEnvFileValue(store(), "K")).toBe(value);
		},
	);

	it.each([
		["1KEY"],
		["API-KEY"],
		["API KEY"],
		[""],
		[SECRET],
		[],
		["K", SECRET],
		[`-${SECRET}`],
		[`--${SECRET}`],
		["K", `--${SECRET}=x`],
		["ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"],
	])(
		"refuses the arguments %j with exit 2 and the usage, naming none of them (#3663)",
		(...argv) => {
			seed("A=1\n");
			const r = run(argv, "unused-value");
			expect(r.status).toBe(2);
			expect(r.stderr).toBe(
				refused(
					"it takes one argument, a shell variable name (letters, digits and underscores, not starting with a digit), and shows none it is given, as one may be the secret. The value is asked for afterwards, never given on the command line.",
				) +
					"\nusage: write-secret.js <NAME>\n  <NAME>  a shell variable name; the value is then asked for with typing hidden\n",
			);
			expect(r.stdout).toBe("");
			expect(read()).toBe("A=1\n");
		},
	);

	it("prints the usage on --help, writing nothing", () => {
		const r = run(["--help"], "");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("usage: write-secret.js <NAME>");
		expect(fs.existsSync(store())).toBe(false);
	});

	it.each([
		...[
			["a line break", "one\ntwo\n"],
			["a U+2028 (#3542)", "one\u2028two"],
			["a U+2029 (#3542)", "one\u2029two"],
		].map(([what, stdin]) => [
			`a value holding ${what}`,
			stdin,
			"the value holds a line break (CR, LF, U+2028 or U+2029), which one line cannot carry. Re-run and give it on one line.",
		]),
		...[
			["(#3817)", "-----BEGIN PRIVATE KEY-----\n"],
			["whose label holds a hyphen (#3904)", "-----BEGIN X-KEY-----\n"],
			[
				"in RFC 4716's form (#3904)",
				"---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----\n",
			],
		].map(([what, stdin]) => [
			`a PEM header alone ${what}`,
			stdin,
			"the value is only the first line of a PEM key, which one line cannot carry. Re-run and give the whole key base64-encoded onto one line.",
		]),
		[
			"a value needing quotes that holds a single quote",
			"it's#mine",
			"the value holds a single quote as well as #, $, a backtick or a quote at an end, which no .env quoting reads back intact. Store it elsewhere, or rotate to a value without them.",
		],
	])("refuses %s with exit 2, the file untouched", (_l, stdin, why) => {
		seed("A=1\n");
		const r = run(["K"], stdin);
		expect(r.status).toBe(2);
		expect(r.stderr).toBe(refused(why));
		expect(r.stdout).toBe("");
		expect(read()).toBe("A=1\n");
	});

	it.each([
		["a NUL byte", Buffer.from("a\0b\n")],
		["bytes that are not UTF-8", Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])],
		["a U+FFFD a lossy decode left", Buffer.from("caf\uFFFD\n")],
	])(
		"refuses a piped value holding %s with exit 2, the file untouched and readable to the next run (#3663)",
		(_l, stdin) => {
			seed("A=1\n");
			const r = run(["K"], stdin);
			expect(r.status).toBe(2);
			expect(r.stderr).toBe(
				refused(
					"the value is not valid UTF-8, or holds a NUL byte or U+FFFD, which the file could not carry intact. Re-run and give it as UTF-8 text.",
				),
			);
			expect(read()).toBe("A=1\n");
			expect(run(["K"], SECRET).status).toBe(0);
		},
	);

	it.each([
		["an empty", ""],
		["a whitespace-only", "  \n"],
	])(
		"refuses %s value on a stdin that is no terminal, naming that cause and the own-terminal line, the file untouched (#2554)",
		(_l, stdin) => {
			seed("A=1\n");
			const r = run(["K"], stdin);
			expect(r.status).toBe(2);
			expect(r.stderr).toBe(
				refused(
					"the value for K is empty: stdin is not a terminal, as under Claude Code's `!` prefix, so no hidden prompt could ask for it. " +
						`Run this in your own terminal instead:\ncd ${host} && node ${SCRIPT} K`,
				),
			);
			expect(r.stdout).toBe("");
			expect(read()).toBe("A=1\n");
		},
	);

	const typeAtPrompt = async (
		bytes: number[],
		whilePromptOpen: () => void = noop,
	) => {
		let opened = false;
		const tty = Object.assign(new PassThrough(), {
			isTTY: true,
			setRawMode(raw: boolean) {
				if (raw && !opened) {
					opened = true;
					whilePromptOpen();
					tty.write(Buffer.from(bytes));
				}
				return tty;
			},
		});
		const real = Object.getOwnPropertyDescriptor(process, "stdin");
		if (real === undefined) throw new Error("process.stdin has no descriptor");
		Object.defineProperty(process, "stdin", { value: tty, configurable: true });
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			let done = false;
			const running = runInProcessAsync(SCRIPT, ["K"], {
				cwd: host,
				env: buildIsolatedEnv({ CLAUDE_PROJECT_DIR: host }),
			}).finally(() => {
				done = true;
			});
			while (!done) {
				await new Promise(setImmediate);
				await vi.advanceTimersByTimeAsync(SETTLE_MS);
			}
			return await running;
		} finally {
			vi.useRealTimers();
			Object.defineProperty(process, "stdin", real);
		}
	};
	const Prompt = "Value for K (typing hidden, Enter to finish): \n";

	it("stores a whole key on one line, past its header (#3904)", () => {
		const key = "-----BEGIN X-KEY----- abc -----END X-KEY-----";
		const r = run(["K"], `${key}\n`);
		expect(r.status).toBe(0);
		expect(read()).toBe(`K=${key}\n`);
	});

	it("stores, rather than crashing on, megabytes of hyphen-separated runs after a BEGIN (#3904)", () => {
		const value = `-----BEGIN ${"-a".repeat(10_000_000)}`;
		const r = run(["K"], `${value}\n`);
		expect(r.status).toBe(0);
		expect(read()).toBe(`K=${value}\n`);
	});

	it("stores a multibyte value typed at the hidden prompt", async () => {
		seed("A=1\n");
		const r = await typeAtPrompt([...Buffer.from("café\r")]);
		expect(r.status).toBe(0);
		expect(r.stderr.startsWith(Prompt)).toBe(true);
		expect(r.stdout).not.toContain("café");
		expect(r.stderr).not.toContain("café");
		expect(read()).toBe("A=1\nK=café\n");
	});

	it.each([
		[
			"bytes that are not UTF-8, naming that cause (#3708)",
			[0x61, 0xe9, 0x0d],
			"the typed value holds bytes that are not valid UTF-8, as a terminal set to another encoding sends. Set the terminal to UTF-8, then re-run.",
		],
		[
			"a Ctrl-C as interrupted",
			[0x61, 0x03],
			"interrupted. Re-run to enter the value.",
		],
	])(
		"refuses %s at the hidden prompt with exit 2, the file untouched",
		async (_l, bytes, why) => {
			seed("A=1\n");
			const r = await typeAtPrompt(bytes);
			expect(r.status).toBe(2);
			expect(r.stdout).toBe("");
			expect(r.stderr).toBe(`${Prompt}${refused(why)}`);
			expect(read()).toBe("A=1\n");
		},
	);

	it.each([
		[
			"its directory's mode is loosened",
			() => fs.chmodSync(path.dirname(store()), 0o755),
			() =>
				`its directory ${path.dirname(store())} gives access to others, so another user could read or swap the file. Make ${path.dirname(store())} yours with no access for anyone else (\`chmod 700\`), on a filesystem that keeps modes, then re-run.`,
		],
		[
			"a `git init` puts it in a working tree",
			() => gitIn(config)("init", "-q"),
			() =>
				`it lies in the git working tree at ${config}, so a commit there could take it. Point XDG_CONFIG_HOME at a directory in no working tree, then re-run.`,
		],
	])(
		"refuses with exit 1, the file untouched, where %s while the hidden prompt waits (#3539)",
		async (_l, change, why) => {
			seed("A=1\n");
			const r = await typeAtPrompt([...Buffer.from("v\r")], change);
			expect(r.status).toBe(1);
			expect(r.stderr).toBe(`${Prompt}${refused(why())}`);
			expect(read()).toBe("A=1\n");
		},
	);

	it("refuses with exit 1, rather than copying the target into the store, where the file is swapped for a symlink while the hidden prompt waits", async () => {
		seed("A=1\n");
		const target = path.join(config, "elsewhere.env");
		fs.writeFileSync(target, "B=2\n", { mode: 0o600 });
		const r = await typeAtPrompt([...Buffer.from("v\r")], () => {
			fs.rmSync(store());
			fs.symlinkSync(target, store());
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toBe(
			`${Prompt}${refused("it could not be written (ELOOP). Check it is a regular file you can write, then re-run.")}`,
		);
		expect(fs.lstatSync(store()).isSymbolicLink()).toBe(true);
		expect(fs.readFileSync(target, "utf8")).toBe("B=2\n");
	});

	it("refuses with exit 1, reading nothing, where stderr's reader has gone before the hidden prompt, unlike a prompt shown (#6432)", async () => {
		seed("A=1\n");
		let rawMode = false;
		const tty = Object.assign(new PassThrough(), {
			setRawMode(raw: boolean) {
				rawMode ||= raw;
				return tty;
			},
		});
		const attempted: string[] = [];
		const closeStderrOnTtyCheck = () => {
			const captured = fs.writeSync;
			vi.spyOn(fs, "writeSync").mockImplementation((fd, ...rest) => {
				if (fd === 2) {
					attempted.push(String(rest[0]));
					throw Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
				}
				return (captured as (...a: unknown[]) => number)(fd, ...rest);
			});
			return true;
		};
		Object.defineProperty(tty, "isTTY", { get: closeStderrOnTtyCheck });
		const real = Object.getOwnPropertyDescriptor(process, "stdin");
		if (real === undefined) throw new Error("process.stdin has no descriptor");
		Object.defineProperty(process, "stdin", { value: tty, configurable: true });
		try {
			const r = await runInProcessAsync(SCRIPT, ["K"], {
				cwd: host,
				env: buildIsolatedEnv({ CLAUDE_PROJECT_DIR: host }),
			});
			expect(r.status).toBe(1);
		} finally {
			Object.defineProperty(process, "stdin", real);
		}
		expect(rawMode).toBe(false);
		expect(attempted).toContain(
			refused("its prompt could not be shown (EPIPE)."),
		);
		expect(read()).toBe("A=1\n");
	});

	it("refuses an empty value without creating the file", () => {
		const r = run(["K"], "");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			`refused, ${store()} untouched — the value for K is empty`,
		);
		expect(fs.existsSync(store())).toBe(false);
	});

	it("refuses with exit 1 where piped stdin cannot be read", () => {
		seed("A=1\n");
		const dir = fs.openSync(os.tmpdir(), "r");
		try {
			const r = keptSpawn("timeout").spawnSync(
				process.execPath,
				[SCRIPT, "K"],
				{
					cwd: host,
					env: buildIsolatedEnv({ CLAUDE_PROJECT_DIR: host }),
					stdio: [dir, "pipe", "pipe"],
					encoding: "utf8",
					timeout: 10_000,
				},
			);
			expect(r.status).toBe(1);
			expect(r.stderr).toBe(
				refused(
					"stdin could not be read (EISDIR). Re-run in your own terminal.",
				),
			);
		} finally {
			fs.closeSync(dir);
		}
		expect(read()).toBe("A=1\n");
	});

	it("refuses with exit 1 where the file would lie in a git working tree, writing nothing", () => {
		const r = run(["K"], SECRET, { XDG_CONFIG_HOME: path.join(host, "cfg") });
		expect(r.status).toBe(1);
		expect(r.stderr).toBe(
			refused(
				`it lies in the git working tree at ${host}, so a commit there could take it. Point XDG_CONFIG_HOME at a directory in no working tree, then re-run.`,
				storeIn(path.join(host, "cfg")),
			),
		);
		expect(fs.existsSync(path.join(host, "cfg"))).toBe(false);
	});

	it("refuses with exit 1 where the config directory is a symlink into a git working tree", () => {
		const dots = path.join(config, "dots");
		fs.mkdirSync(path.join(dots, "config"), { recursive: true });
		repoTemplate.instantiate(dots, "work");
		const link = path.join(config, "linked");
		fs.symlinkSync(path.join(dots, "config"), link);
		const r = run(["K"], SECRET, { XDG_CONFIG_HOME: link });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(`it lies in the git working tree at ${dots},`);
		expect(fs.existsSync(path.join(dots, "config", "workflow-core"))).toBe(
			false,
		);
	});

	it("refuses with exit 1, writing nothing, where the config path runs through a regular file", () => {
		const blocker = path.join(config, "blocker");
		fs.writeFileSync(blocker, "");
		const r = run(["K"], SECRET, { XDG_CONFIG_HOME: blocker });
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/could not be written \(ENOTDIR\)/);
		expect(fs.readFileSync(blocker, "utf8")).toBe("");
	});

	it("refuses a symlinked file with exit 1, leaving its target untouched", () => {
		const target = path.join(config, "real.env");
		fs.writeFileSync(target, "A=1\n");
		makeStoreDir();
		fs.symlinkSync(target, store());
		const r = run(["K"], SECRET);
		expect(r.status).toBe(1);
		expect(r.stderr).toBe(
			refused(
				"it is a symlink, whose target may lie in a working tree. Replace it with a regular file, then re-run.",
			),
		);
		expect(fs.readFileSync(target, "utf8")).toBe("A=1\n");
	});

	const notRegular =
		"it is no regular file (a FIFO, socket, device or directory), so it can hold no secrets. Remove it, then re-run.";

	const plantFifo = () =>
		execFileSync("mkfifo", [store()], { env: buildIsolatedEnv() });

	it("refuses by name with exit 1 where the file is a FIFO, without hanging (#3822)", () => {
		makeStoreDir();
		plantFifo();
		const r = keptSpawn("timeout").spawnSync(process.execPath, [SCRIPT, "K"], {
			cwd: host,
			env: buildIsolatedEnv({ CLAUDE_PROJECT_DIR: host }),
			input: SECRET,
			encoding: "utf8",
			timeout: 10_000,
		});
		expect(r.signal).toBeNull();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(notRegular);
		expect(fs.readdirSync(path.dirname(store()))).toEqual(["secrets.env"]);
	});

	it.each([
		["a directory", () => fs.mkdirSync(store(), { mode: 0o700 })],
		["a socket", () => plantSocket(store(), buildIsolatedEnv())],
	])(
		"refuses by name with exit 1 where the file is %s, without hanging (#3822)",
		(_l, plantStore) => {
			makeStoreDir();
			plantStore();
			const r = run(["K"], SECRET);
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(notRegular);
			expect(fs.readdirSync(path.dirname(store()))).toEqual(["secrets.env"]);
		},
	);

	it("the Stop guard's key read treats a FIFO at the file as no key, without hanging (#3822)", () => {
		makeStoreDir();
		plantFifo();
		readFromStore();
		expect(readKey()).toBeNull();
	});

	it("a stored-names read throws on a FIFO at the file rather than hanging, so no masker masks fewer (#3822)", () => {
		makeStoreDir();
		plantFifo();
		readFromStore();
		expect(() => readStoredSecrets()).toThrow(/is no regular file/);
	});

	it.each([
		[0o000, "000"],
		[0o600, "600"],
	])(
		"refuses by name with exit 1 where the file's directory has mode %i (%s), so no search (#3822)",
		(mode) => {
			const dir = makeStoreDir();
			fs.writeFileSync(
				path.join(dir, ".secrets.env.999999.0a1b2c3d.tmp"),
				"A=1\n",
			);
			fs.chmodSync(dir, mode);
			try {
				const r = run(["K"], SECRET);
				expect(r.status).toBe(1);
				expect(r.stderr).toContain(
					`its directory ${dir} cannot be searched (EACCES), so no file in it can be read or written. Give yourself access (\`chmod 700 ${dir}\`), then re-run.`,
				);
			} finally {
				fs.chmodSync(dir, 0o700);
			}
			expect(fs.existsSync(store())).toBe(false);
		},
	);

	it("refuses naming the .gitignore, with exit 1, where it is a directory it cannot replace (#3822)", () => {
		const ignore = path.join(makeStoreDir(), ".gitignore");
		fs.mkdirSync(ignore);
		const r = run(["K"], SECRET);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(`${ignore} could not be made to hold \`*\``);
		expect(fs.existsSync(store())).toBe(false);
	});

	it("refuses with exit 1 when the file cannot be written, leaving no temp file or lock", () => {
		seed("A=1\n");
		fs.chmodSync(store(), 0o000);
		const r = run(["K"], SECRET);
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(
			/could not be written \(E[A-Z]+\)\. Check it is a regular file you can write, then re-run\.\n$/,
		);
		expect(fs.readdirSync(path.dirname(store())).sort()).toEqual([
			".gitignore",
			"secrets.env",
		]);
	});

	const runConcurrently = (names: string[], xdg: string) =>
		Promise.all(
			names.map(
				(name) =>
					new Promise<number | null>((resolve) => {
						const child = keptSpawn("concurrent").spawn(
							process.execPath,
							[SCRIPT, name],
							{
								cwd: host,
								env: buildIsolatedEnv({ CLAUDE_PROJECT_DIR: host }, xdg),
								stdio: ["pipe", "ignore", "ignore"],
							},
						);
						child.on("close", resolve);
						child.stdin.end(`${name.toLowerCase()}-value\n`);
					}),
			),
		);

	// guess, #7679: one wave of 4 writers crosses the real lock end to end; the held-lock test below proves it is taken
	const Writers = ["K1", "K2", "K3", "K4"];

	it("keeps every key when runs write at once (#3539)", async () => {
		expect(await runConcurrently(Writers, config)).toEqual(
			Writers.map(() => 0),
		);
		for (const name of Writers)
			expect(readEnvFileValue(store(), name)).toBe(
				`${name.toLowerCase()}-value`,
			);
		expect(fs.readdirSync(path.dirname(store())).sort()).toEqual([
			".gitignore",
			"secrets.env",
		]);
	});

	it("refuses with exit 1 while another live run holds the lock past the wait, the file and its lock untouched (#7679)", async () => {
		seed("A=1\n");
		const lockFile = `${store()}.lock`;
		await plantLiveLock(lockFile, SCRIPT);
		const holderRecord = fs.readFileSync(lockFile, "utf8");
		let now = 0;
		const clock = vi.spyOn(performance, "now").mockImplementation(() => {
			now += LOCK_WAIT_MS + 1;
			return now;
		});
		let r: ReturnType<typeof run>;
		try {
			r = run(["K"], SECRET);
		} finally {
			clock.mockRestore();
		}
		expect(r.status).toBe(1);
		expect(r.stderr).toBe(
			refused(
				`another write-secret run (pid ${holderRecord}) has held ${lockFile} for ${LOCK_WAIT_MS / 1000}s. Re-run once it finishes.`,
			),
		);
		expect(read()).toBe("A=1\n");
		expect(fs.readFileSync(lockFile, "utf8")).toBe(holderRecord);
	});

	it("takes over a lock a dead run left (#3539)", () => {
		makeStoreDir();
		fs.writeFileSync(`${store()}.lock`, String(DeadPid));
		expect(run(["K"], SECRET).status).toBe(0);
		expect(read()).toBe(`K=${SECRET}\n`);
		expect(fs.existsSync(`${store()}.lock`)).toBe(false);
	});

	it("refuses with exit 1 where the lock's path is a directory, moving nothing (#3663)", () => {
		seed("A=1\n");
		fs.mkdirSync(`${store()}.lock`);
		const r = run(["K"], SECRET);
		expect(r.status).toBe(1);
		expect(r.stderr).toBe(
			refused(
				`${store()}.lock is not a regular file, so it is no lock any run can take. Remove it by hand, then re-run.`,
			),
		);
		expect(read()).toBe("A=1\n");
		expect(fs.readdirSync(path.dirname(store())).sort()).toEqual([
			"secrets.env",
			"secrets.env.lock",
		]);
	});

	const PipedBytes = 4 << 20;
	const FirstPart = 1 << 20;
	const DryMs = 200;

	it("reads a piped value to its end where the non-blocking pipe runs dry mid-way (#3663)", async () => {
		const big = "v".repeat(PipedBytes);
		const status = await new Promise<number | null>((resolve) => {
			const child = keptSpawn("fd").spawn(process.execPath, [SCRIPT, "BIG"], {
				cwd: host,
				env: buildIsolatedEnv({ CLAUDE_PROJECT_DIR: host }),
				stdio: ["pipe", "ignore", "ignore"],
			});
			child.on("close", resolve);
			child.stdin.on("error", noop);
			child.stdin.write(big.slice(0, FirstPart));
			setTimeout(() => child.stdin.end(`${big.slice(FirstPart)}\n`), DryMs);
		});
		expect(status).toBe(0);
		expect(readEnvFileValue(store(), "BIG")).toBe(big);
	}, 30_000);

	it("leaves the directory's own .gitignore alone under WFC_SECRETS_FILE, as the reader does (#3715)", () => {
		const dir = makeStoreDir();
		const ignore = path.join(dir, ".gitignore");
		fs.writeFileSync(ignore, "node_modules\n");
		const r = run(["K"], SECRET, { WFC_SECRETS_FILE: store() });
		expect(r.status).toBe(0);
		expect(fs.readFileSync(ignore, "utf8")).toBe("node_modules\n");
		expect(read()).toBe(`K=${SECRET}\n`);
	});

	it("checks and writes WFC_SECRETS_FILE as one resolved path where `..` follows a symlink in it (#3715)", () => {
		const shared = path.join(config, "shared");
		const sub = path.join(shared, "x", "sub");
		fs.mkdirSync(sub, { recursive: true, mode: 0o700 });
		fs.chmodSync(shared, 0o777);
		const home = path.join(config, "home");
		fs.mkdirSync(home, { mode: 0o700 });
		fs.symlinkSync(sub, path.join(home, "lnk"));
		const r = run(["K"], SECRET, {
			WFC_SECRETS_FILE: `${home}/lnk/../secrets.env`,
		});
		expect(r.status).toBe(0);
		expect(readEnvFileValue(path.join(home, "secrets.env"), "K")).toBe(SECRET);
		expect(fs.readdirSync(path.join(shared, "x"))).toEqual(["sub"]);
	});

	it("replaces a symlinked .gitignore, which git does not follow, keeping the file out of a bare dotfiles repository's `add -A` (#3663)", () => {
		const dots = repoTemplate.instantiate(path.join(host, "dots.git"), "bare");
		const target = path.join(config, "ignore-target");
		fs.writeFileSync(target, "*\n");
		const ignore = path.join(makeStoreDir(), ".gitignore");
		fs.symlinkSync(target, ignore);
		expect(run(["K"], SECRET).status).toBe(0);
		expect(fs.lstatSync(ignore).isFile()).toBe(true);
		expect(fs.readFileSync(ignore, "utf8")).toBe("*\n");
		const staged = execFileSync(
			"git",
			[`--git-dir=${dots}`, `--work-tree=${config}`, "add", "-A", "--dry-run"],
			{ cwd: config, env: buildIsolatedEnv(), encoding: "utf8" },
		);
		expect(staged).not.toContain("secrets.env");
	});

	it("keeps the file out of a bare dotfiles repository's `add -A` (#3539)", () => {
		const dots = repoTemplate.instantiate(path.join(host, "dots.git"), "bare");
		const cfg = (...args: string[]) =>
			execFileSync(
				"git",
				[`--git-dir=${dots}`, `--work-tree=${config}`, ...args],
				{
					cwd: config,
					env: buildIsolatedEnv(),
					encoding: "utf8",
				},
			);
		expect(run(["K"], SECRET).status).toBe(0);
		fs.writeFileSync(path.join(config, "tracked.txt"), "x");
		cfg("add", "-A");
		cfg("add", ".");
		expect(cfg("ls-files").split("\n").filter(Boolean)).toEqual([
			"tracked.txt",
		]);
		expect(
			fs.readFileSync(path.join(path.dirname(store()), ".gitignore"), "utf8"),
		).toBe("*\n");
	});

	it("refuses with exit 1 where the mount ignores modes, so the written file would be loose, the file untouched (#3539)", () => {
		seed("A=1\n");
		const writeFileSync = fs.writeFileSync;
		vi.spyOn(fs, "chmodSync").mockImplementation(noop);
		vi.spyOn(fs, "writeFileSync").mockImplementation((p, data, options) =>
			writeFileSync(
				p,
				data,
				String(p).endsWith(".tmp") ? { flag: "wx", mode: 0o644 } : options,
			),
		);
		try {
			const r = run(["K"], SECRET);
			expect(r.status).toBe(1);
			expect(r.stderr).toBe(
				refused(
					`the file as written gives access to others, so another user could read or swap the file. Make ${path.dirname(store())} yours with no access for anyone else (\`chmod 700\`), on a filesystem that keeps modes, then re-run.`,
				),
			);
		} finally {
			vi.restoreAllMocks();
		}
		expect(read()).toBe("A=1\n");
		expect(fs.readdirSync(path.dirname(store())).sort()).toEqual([
			".gitignore",
			"secrets.env",
		]);
	});

	it.each([
		["group-readable", 0o750],
		["world-writable", 0o777],
	])(
		"refuses with exit 1 where the existing directory is %s, the file untouched (#3539)",
		(_l, mode) => {
			seed("A=1\n");
			fs.chmodSync(path.dirname(store()), mode);
			const r = run(["K"], SECRET);
			expect(r.status).toBe(1);
			expect(r.stderr).toBe(
				refused(
					`its directory ${path.dirname(store())} gives access to others, so another user could read or swap the file. Make ${path.dirname(store())} yours with no access for anyone else (\`chmod 700\`), on a filesystem that keeps modes, then re-run.`,
				),
			);
			expect(read()).toBe("A=1\n");
			expect(fs.readdirSync(path.dirname(store()))).toEqual(["secrets.env"]);
		},
	);

	const StaleCopy = "OLD_KEY=stale-copy-value\n";
	// Above Linux's 2^22 PID_MAX_LIMIT:
	// https://man7.org/linux/man-pages/man5/proc_sys_kernel.5.html
	const DeadPid = 4_194_305;

	const aside = (pid: number, tag = "0a1b2c3d") =>
		path.join(config, "workflow-core", `.secrets.env.${pid}.${tag}.tmp`);
	const left = "a copy of the secrets file an earlier interrupted write left";
	const plant = (p: string) => {
		makeStoreDir();
		fs.writeFileSync(p, StaleCopy);
	};

	it("removes an aside an earlier run left, naming it (#2320)", () => {
		const stale = aside(DeadPid);
		plant(stale);
		const r = run(["K"], SECRET);
		expect(r.status).toBe(0);
		expect(r.stderr).toBe(`write-secret: removed ${stale}, ${left}.\n`);
		expect(fs.existsSync(stale)).toBe(false);
		expect(read()).toBe(`K=${SECRET}\n`);
	});

	it("removes a stale aside on a run that then refuses a symlinked file (#2320)", () => {
		const stale = aside(DeadPid);
		plant(stale);
		fs.symlinkSync(path.join(config, "elsewhere"), store());
		const r = run(["K"], SECRET);
		expect(r.status).toBe(1);
		expect(
			r.stderr.startsWith(`write-secret: removed ${stale}, ${left}.\n`),
		).toBe(true);
		expect(fs.existsSync(stale)).toBe(false);
	});

	it("names and leaves an aside whose pid is running (#2320)", () => {
		const live = aside(process.pid);
		plant(live);
		const r = run(["K"], SECRET);
		expect(r.status).toBe(0);
		expect(r.stderr).toBe(
			`write-secret: left ${live}, a copy of the secrets file: its pid ${process.pid} is running, so it may be a run still writing. Delete it once no write-secret runs.\n`,
		);
		expect(fs.readFileSync(live, "utf8")).toBe(StaleCopy);
	});

	it("leaves a near-shaped name, a symlink and a directory under an aside's name (#2320)", () => {
		const near = aside(DeadPid, "notahex1");
		const link = aside(DeadPid);
		const dir = aside(DeadPid, "ffffffff");
		const target = path.join(config, "outside");
		plant(near);
		fs.writeFileSync(target, StaleCopy);
		fs.symlinkSync(target, link);
		fs.mkdirSync(dir);
		const r = run(["K"], SECRET);
		expect(r.status).toBe(0);
		expect(r.stderr).toBe("");
		expect(fs.readFileSync(near, "utf8")).toBe(StaleCopy);
		expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
		expect(fs.readFileSync(target, "utf8")).toBe(StaleCopy);
		expect(fs.statSync(dir).isDirectory()).toBe(true);
	});

	it("names a stale aside it cannot remove (#2320)", () => {
		const stale = aside(DeadPid);
		plant(stale);
		fs.chmodSync(path.dirname(stale), 0o555);
		try {
			const r = run(["K"], SECRET);
			expect(
				r.stderr.startsWith(
					`write-secret: warning — ${stale}, ${left}, could not be removed (EACCES). Delete it by hand.\n`,
				),
			).toBe(true);
		} finally {
			fs.chmodSync(path.dirname(stale), 0o700);
		}
		expect(fs.readFileSync(stale, "utf8")).toBe(StaleCopy);
	});
});
