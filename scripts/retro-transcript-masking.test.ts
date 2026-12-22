// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildAssistant,
	buildUser,
	logs,
	readTranscript,
	repo,
	run,
	SID,
	sessionLog,
	T,
	toolResult,
	toolUse,
	writeLog,
} from "./lib/retro-transcript-testkit.ts";
import { buildBashCall } from "./lib/transcript-testkit.ts";

const TOKENS: [string, string][] = [
	["huggingface", `hf_${"Qm7pXz2Lr9KfT4vWn8BcYd3Hs6Ja1EuGo5"}`],
	["anthropic", `sk-ant-${"api03-Zx8Kq2Wm9Lr4Tp7Vn3Bc6Yd1Hs5Ja0Eu"}`],
	["openai", `sk-proj-${"Fz3Rt8Lm2Wq9Kp4Vn7Bc1Yd6Hs0Ja5Eu"}`],
	["github", `ghp_${"Kd9Wq3Lr7Tp2Vn8Bc4Yd6Hs1Ja5EuGo0Mx3Z"}`],
	["github", `ghs_${"Rt5Lm8Wq2Kp7Vn4Bc9Yd1Hs6Ja3EuGo0Mx2Q"}`],
	["github-pat", `github_pat_${"11ABCDEFG0aBcDeFgHiJkL_mNoPqRsTuVwXyZ012345"}`],
	["aws", `AKIA${"Z3XQ7LMNB4RTVKWD"}`],
];

describe("token masking (#1031)", () => {
	it("writes no raw token from a founder line, a tool input, a tool result or a subagent", () => {
		const log = sessionLog(
			TOKENS.flatMap(([, token]) => [
				buildUser(`here is the key ${token} thanks`, {
					origin: { kind: "human" },
				}),
				buildBashCall(`echo ${token} > .env`, "t", { timestamp: T }),
				toolResult(`wrote ${token}`),
			]),
		);
		fs.mkdirSync(path.join(logs, SID, "subagents"), { recursive: true });
		writeLog(path.join(logs, SID, "subagents", "agent-x1.jsonl"), [
			{
				...buildAssistant([{ type: "text", text: TOKENS[0][1] }]),
				isSidechain: true,
			},
		]);
		const r = run([log]);
		expect(r.status).toBe(0);
		const out = readTranscript(r.stdout).join("\n");
		for (const [rule, token] of TOKENS) {
			expect(out).not.toContain(token);
			expect(out).toContain(`[REDACTED:${rule}]`);
		}
		expect(r.stdout).toMatch(
			new RegExp(
				`, ${TOKENS.length * 3 + 1} token-shaped substrings masked\\n$`,
			),
		);
	});

	it("masks the value of a name the secrets file holds, in any shape (#3661)", () => {
		const value = `vck_${"aB3".repeat(16)}`;
		fs.writeFileSync(path.join(repo, "secrets.env"), "AI_GATEWAY_API_KEY=x\n");
		const log = sessionLog([
			buildBashCall(`AI_GATEWAY_API_KEY=${value} node a.js`, "t", {
				timestamp: T,
			}),
		]);
		const r = run([log]);
		expect(r.status).toBe(0);
		const out = readTranscript(r.stdout).join("\n");
		expect(out).not.toContain(value);
		expect(out).toContain("AI_GATEWAY_API_KEY=[REDACTED:stored]");
	});

	it.each([
		["CR alone", "\r"],
		["U+2028", "\u2028"],
	])(
		"masks the value of a name in a secrets file split by %s (#3710)",
		(_name, br) => {
			const value = `vck_${"aB3".repeat(16)}`;
			fs.writeFileSync(
				path.join(repo, "secrets.env"),
				`OTHER=y${br}AI_GATEWAY_API_KEY=x${br}`,
			);
			const log = sessionLog([toolResult(`AI_GATEWAY_API_KEY=${value}`)]);
			const r = run([log]);
			expect(r.status).toBe(0);
			const out = readTranscript(r.stdout).join("\n");
			expect(out).not.toContain(value);
			expect(out).toContain("AI_GATEWAY_API_KEY=[REDACTED:stored]");
		},
	);

	it.each([
		["a subscript", (v: string) => `os.environ["AI_GATEWAY_API_KEY"]="${v}"`],
		["a URL-encoded =", (v: string) => `AI_GATEWAY_API_KEY%3D${v}`],
		["a label", (v: string) => `AI_GATEWAY_API_KEY: ${v}`],
		["no name at all", (v: string) => `Authorization: Bearer ${v}`],
	])("writes no stored value after %s (#3821)", (_name, spell) => {
		const value = `vck_${"aB3".repeat(16)}`;
		fs.writeFileSync(
			path.join(repo, "secrets.env"),
			`AI_GATEWAY_API_KEY=${value}\n`,
		);
		const log = sessionLog([toolResult(spell(value))]);
		const r = run([log]);
		expect(r.status).toBe(0);
		const out = readTranscript(r.stdout).join("\n");
		expect(out).not.toContain(value);
		expect(out).toContain("[REDACTED:stored]");
	});

	it.each([
		[
			"a UTF-16 file with its mark",
			(v: string) =>
				Buffer.from(`\uFEFFAI_GATEWAY_API_KEY=${v}\r\n`, "utf16le"),
			"utf16",
		],
		[
			"a UTF-16 file without its mark",
			(v: string) => Buffer.from(`AI_GATEWAY_API_KEY=${v}\n`, "utf16le"),
			"utf16",
		],
		[
			"a file holding an invalid UTF-8 byte",
			(v: string) =>
				Buffer.concat([
					Buffer.from(`AI_GATEWAY_API_KEY=${v}\nA=caf`),
					Buffer.from([0xe9]),
				]),
			"invalid",
		],
	])("stops before writing a line on %s (#3821)", (_name, bytes, fault) => {
		const value = `vck_${"aB3".repeat(16)}`;
		fs.writeFileSync(path.join(repo, "secrets.env"), bytes(value));
		const log = sessionLog([toolResult(`AI_GATEWAY_API_KEY=${value}`)]);
		const r = run([log]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(`secrets.env is not clean UTF-8 (${fault})`);
		expect(r.stderr).toContain("Re-save it as UTF-8");
		expect(r.stderr).not.toContain(value);
		expect(r.stdout).toBe("");
	});

	it("refuses a secrets file it cannot read by name, with the way out (#3661, #3908)", () => {
		fs.writeFileSync(path.join(repo, "secrets.env"), "K=v\n", { mode: 0o000 });
		const log = sessionLog([toolResult("AI_GATEWAY_API_KEY=x")]);
		const r = run([log]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("retro-transcript: refused:");
		expect(r.stderr).toContain("secrets.env cannot be read (EACCES)");
		expect(r.stderr).toContain("Make it a readable regular file");
		expect(r.stderr).not.toMatch(/^\s+at /m);
		expect(r.stdout).toBe("");
	});

	it("leaves a prior --out file untouched where the secrets file is refused (#3908)", () => {
		const out = path.join(repo, ".claude/tmp/prior.txt");
		fs.mkdirSync(path.dirname(out), { recursive: true });
		fs.writeFileSync(out, "prior transcript\n");
		fs.writeFileSync(
			path.join(repo, "secrets.env"),
			Buffer.from("K=madeupvalue\n", "utf16le"),
		);
		const r = run([sessionLog([toolResult("hello")]), "--out", out]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			"retro-transcript: refused: " +
				`${path.join(repo, "secrets.env")} is not clean UTF-8 (utf16)`,
		);
		expect(r.stderr).toContain("Re-save it as UTF-8");
		expect(r.stderr).not.toMatch(/^\s+at /m);
		expect(r.stderr).not.toContain("madeupvalue");
		expect(fs.readFileSync(out, "utf8")).toBe("prior transcript\n");
	});

	it.each([
		["no space before its #", "THR=threadmadeup#note", "threadmadeup"],
		["backticks", "K=`backtickmadeup`", "backtickmadeup"],
		["spaces inside its quotes", 'K=" spacedmadeup "', "spacedmadeup"],
		["a # inside its quotes", 'Q="q madeup #inner" # note', "q madeup #inner"],
	])(
		"masks the bare value of a stored line with %s (#3908)",
		(_n, line, value) => {
			fs.writeFileSync(path.join(repo, "secrets.env"), `${line}\n`);
			const r = run([
				sessionLog([toolResult(`the log holds (${value}) here`)]),
			]);
			expect(r.status).toBe(0);
			const out = readTranscript(r.stdout).join("\n");
			expect(out).toContain("the log holds ([REDACTED:stored]) here");
		},
	);

	it.each([
		["a hyphened name", "my-key=abcdefghij", "abcdefghij"],
		["a dotted name", "my.key=abcdefghij", "abcdefghij"],
		["a colon for its =", "K: abcdefghij", "abcdefghij"],
		["a commenting #", "# K=abcdefghij", "abcdefghij"],
		["a line break inside its quotes", 'K="abcdefgh\nijklmnopq"', "ijklmnopq"],
		["a U+2028 inside its quotes", 'K="abcdefgh ijklmnopq"', "ijklmnopq"],
		["a CRLF inside its quotes", 'K="abcdefgh\r\nijklmnopq"', "ijklmnopq"],
	])(
		"masks the bare value of a stored line with %s (#3917)",
		(_n, line, value) => {
			fs.writeFileSync(path.join(repo, "secrets.env"), `${line}\n`);
			const r = run([
				sessionLog([toolResult(`the log holds (${value}) here`)]),
			]);
			expect(r.status).toBe(0);
			const out = readTranscript(r.stdout).join("\n");
			expect(out).toContain("the log holds ([REDACTED:stored]) here");
		},
	);

	it.each([
		["a line break", "\n", "\n"],
		["a U+2028", " ", " "],
		["a CRLF, as a reader that normalises it hands on", "\r\n", "\n"],
	])(
		"masks a value split by %s joined, leaving no half (#3917)",
		(_n, stored, logged) => {
			fs.writeFileSync(
				path.join(repo, "secrets.env"),
				`K="abcdefgh${stored}ijklmnopq"\n`,
			);
			const r = run([
				sessionLog([toolResult(`(abcdefgh${logged}ijklmnopq) and (abcdefgh)`)]),
			]);
			expect(r.status).toBe(0);
			const out = readTranscript(r.stdout).join("\n");
			expect(out).toContain("([REDACTED:stored]) and ([REDACTED:stored])");
		},
	);

	it.each([
		["an escaped backslash", 'K="abcdefgh\nijklmnop\\\\"', "ijklmnop\\"],
		["its only, escaped, quote", 'K="abcdefgh\nijklmnop\\"', "ijklmnop\\"],
		["no quote, split by U+2028", "K=abcdefgh\u2028ijklmnop", "ijklmnop"],
	])(
		"masks the later half of a value closed by %s (#3917)",
		(_n, line, value) => {
			fs.writeFileSync(path.join(repo, "secrets.env"), `${line}\n`);
			const r = run([sessionLog([toolResult(`half (${value}) end`)])]);
			expect(r.status).toBe(0);
			expect(readTranscript(r.stdout).join("\n")).toContain(
				"half ([REDACTED:stored]) end",
			);
		},
	);

	it.each([
		["its later line", "# ijklmnopq", "ijklmnopq"],
		["it joined", "# ijklmnopq", "abcdefgh\nijklmnopq"],
		["it joined, its indent kept", "#  ijklmnopq", "abcdefgh\n  ijklmnopq"],
		["it joined, a toggle's `# ` off", "#  ijklmnopq", "abcdefgh\n ijklmnopq"],
		["it joined, every space off", "#  ijklmnopq", "abcdefgh\nijklmnopq"],
		["it joined, indented", "  # ijklmnopq", "abcdefgh\n  ijklmnopq"],
	])(
		"masks a value commented out line by line: %s (#3999)",
		(_n, later, logged) => {
			fs.writeFileSync(
				path.join(repo, "secrets.env"),
				`# K="abcdefgh\n${later}"\n`,
			);
			const r = run([sessionLog([toolResult(`held (${logged}) end`)])]);
			expect(r.status).toBe(0);
			expect(readTranscript(r.stdout).join("\n")).toContain(
				"held ([REDACTED:stored]) end",
			);
		},
	);

	const pemBody = "QUFBQUFBQUFBQUFBQUFBQUFBQUFB";
	const pemLast = "ZmFrZWtleW1hZGV1cGZvcnRlc3Q";
	const pem = `-----BEGIN X-----\n${pemBody}\n${pemLast}==\n-----END X-----`;
	const escapedPem =
		'K="-----BEGIN X-----\\nAAAAmadeupkeyline\\nBBBBmadeupkeyline\\n-----END X-----"';
	it.each([
		[
			"a # in it, then a comment",
			"K=pass#wordwordword # rotated",
			"pass#wordwordword",
		],
		["a # in a long word", "K=abcdefgh#ijklmnop # note", "abcdefgh#ijklmnop"],
		[
			"a U+2028, then a comment",
			"K=abcdefghij\u2028klmnopqrst # note",
			"klmnopqrst",
		],
		[
			"a quote after an escaped backslash, closed on a later line",
			'K="abcdefghij\\\\"\nklmnopqrst"',
			"klmnopqrst",
		],
		["a key line that reads as an assignment", `K="${pem}"`, `${pemLast}==`],
		["that key whole", `K="${pem}"`, pem],
		["that key whole as JSON", `K="${pem}"`, JSON.stringify(pem).slice(1, -1)],
		["a line of a key its escapes break", escapedPem, "BBBBmadeupkeyline"],
		[
			"that key whole, printed with CRLF",
			escapedPem,
			"-----BEGIN X-----\r\nAAAAmadeupkeyline\r\nBBBBmadeupkeyline\r\n-----END X-----",
		],
	])("masks a stored value held by %s (#4048)", (_n, stored, logged) => {
		fs.writeFileSync(path.join(repo, "secrets.env"), `${stored}\n`);
		const r = run([sessionLog([toolResult(`held (${logged}) end`)])]);
		expect(r.status).toBe(0);
		const out = readTranscript(r.stdout).join("\n");
		expect(out).toContain("held ([REDACTED:stored]");
		expect(out).not.toContain(logged);
		expect(out).not.toMatch(/madeupkeyline|ZmFrZWtleW1h/);
	});

	it.each([
		[
			"a key line closed by an even backslash run before a later quote",
			'K="-----BEGIN X-----\nQUFBQUFBQUFBQUFB\nlastlinesecret\\\\" # rotated\nM="xyzxyzxyzxyz"',
			"lastlinesecret\\\\",
		],
		[
			"a lower-case name commented out",
			"# db_password=MadeUpValue2026",
			"MadeUpValue2026",
		],
		[
			"a mixed-case name commented out",
			"#Api_Key=MadeUpValue2026",
			"MadeUpValue2026",
		],
		[
			"a commented key opening on a bare quote",
			'# private_key="\n# MIIEvQIBADANBgkqhkiG9w0BAQEF\n# "',
			"MIIEvQIBADANBgkqhkiG9w0BAQEF",
		],
		[
			"a commented passphrase opening a quote",
			'# db_password="correct horse\n# Battery9Staple"',
			"Battery9Staple",
		],
		[
			"a commented hyphened passphrase",
			"# wifi_pass=correct-horse-battery-staple",
			"correct-horse-battery-staple",
		],
		[
			"a commented one-word password",
			"# db_password=letmeinplease",
			"letmeinplease",
		],
		[
			"an assignment inside a quoted value, a log running past it",
			'K="first line here\nL=abcdefgh\nlast line here"',
			"set L=abcdefghMORESECRET",
		],
		[
			"a value that holds an assignment, a log running past it",
			'K=abcdefghTAILSECRET\nL="x K=abcdefgh"',
			"x K=abcdefghTAILSECRET",
		],
	])("masks the stored value of %s (#4048)", (_n, stored, logged) => {
		fs.writeFileSync(path.join(repo, "secrets.env"), `${stored}\n`);
		const r = run([sessionLog([toolResult(`held (${logged}`)])]);
		expect(r.status).toBe(0);
		const out = readTranscript(r.stdout).join("\n");
		expect(out).not.toMatch(
			/lastlinesecret|MadeUpValue2026|MORESECRET|TAILSECRET|MIIEvQ|Battery9|horse-battery|letmeinplease/,
		);
	});

	it("leaves a word a comment assigns in lower case bare (#4048)", () => {
		fs.writeFileSync(
			path.join(repo, "secrets.env"),
			"# scope=repository\nK=abcdefghij\n",
		);
		const r = run([sessionLog([toolResult("the repository holds it")])]);
		expect(r.status).toBe(0);
		expect(readTranscript(r.stdout).join("\n")).toContain(
			"the repository holds it",
		);
	});

	it("masks a stored value an object's JSON text escapes (#3908)", () => {
		const value = 'abcd"madeupvalue';
		fs.writeFileSync(path.join(repo, "secrets.env"), `K='${value}'\n`);
		const log = sessionLog([toolUse("t", "Grep", { pattern: value })]);
		const r = run([log]);
		expect(r.status).toBe(0);
		expect(readTranscript(r.stdout).join("\n")).toContain(
			'TOOL Grep: {"pattern":"[REDACTED:stored]"}',
		);
	});

	it("masks a stored value's expanded escape in a log (#3908)", () => {
		fs.writeFileSync(
			path.join(repo, "secrets.env"),
			'K="abcd\\"madeupvalue"\n',
		);
		const r = run([sessionLog([toolResult('(abcd"madeupvalue)')])]);
		expect(readTranscript(r.stdout).join("\n")).toContain(
			"([REDACTED:stored])",
		);
	});

	it("refuses a store whose symlink target is gone, writing nothing (#3908)", () => {
		fs.symlinkSync(path.join(repo, "gone"), path.join(repo, "secrets.env"));
		const r = run([sessionLog([toolResult("hello")])]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("secrets.env cannot be read (ENOENT)");
		expect(r.stdout).toBe("");
	});

	it("exits 1 on names too many to compile, leaving a prior --out as it was (#4047)", () => {
		const names = Array.from({ length: 120 }, (_, i) =>
			`NAME_${i}`.padEnd(20, "X"),
		);
		fs.writeFileSync(
			path.join(repo, "secrets.env"),
			names.map((n) => `${n}=v\n`).join(""),
		);
		const out = path.join(repo, ".claude/tmp/prior.txt");
		fs.mkdirSync(path.dirname(out), { recursive: true });
		fs.writeFileSync(out, "prior\n");
		const r = run([sessionLog([toolResult("hello")]), "--out", out]);
		expect(r.status).toBe(1);
		expect(r.stderr).toBe(
			`retro-transcript: refused: the secrets file's 120 names make a masking pattern too large to compile. Fix or trim ${path.join(repo, "secrets.env")}, then rerun.\n`,
		);
		expect(fs.readFileSync(out, "utf8")).toBe("prior\n");
	});

	it("masks a token on its own line inside an object tool input", () => {
		const token = TOKENS[0][1];
		const log = sessionLog([
			toolUse("t", "mcp__github__create_issue", { body: `line one\n${token}` }),
		]);
		const r = run([log]);
		expect(readTranscript(r.stdout).join("\n")).not.toContain(token);
	});

	it("leaves no fragment of a token straddling the 300-character cut", () => {
		const token = TOKENS[0][1];
		const log = sessionLog([toolResult(`${"a".repeat(287)} ${token} tail`)]);
		const r = run([log]);
		expect(r.status).toBe(0);
		const [line] = readTranscript(r.stdout);
		expect(line).not.toContain(token.slice(0, 10));
		expect(line).toContain("[REDACTED:hu");
	});

	it.each([
		"task-notification",
		"sk-learn",
		"risk-assessment-for-the-long-hyphenated-phrase-2",
		`hf_${"Short12"}`,
	])("leaves %s unmasked", (text) => {
		const log = sessionLog([buildUser(text, { origin: { kind: "human" } })]);
		const r = run([log]);
		expect(readTranscript(r.stdout)).toEqual([`L1 09:00:00 FOUNDER: ${text}`]);
		expect(r.stdout).not.toMatch(/masked/);
	});
});
