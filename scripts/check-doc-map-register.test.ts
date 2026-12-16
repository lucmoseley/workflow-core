// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	baselineRows,
	CLASSES,
	check,
	classesFor,
	repo,
	repoPerCase,
	row,
	SCRIPT,
	track,
	useGrace,
	write,
	writeClasses,
	writeMap,
} from "./lib/check-doc-map-testkit.ts";
import { scratchBase } from "./lib/git-fixture.ts";
import { noop } from "./lib/noop.js";
import { runInProcess } from "./lib/run-in-process.js";

repoPerCase();

describe("distinct register keys", () => {
	const withRepeat = (repeated: string) => {
		const data = classesFor(baselineRows) as Record<string, unknown>;
		const lines = Object.entries(data).map(
			([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`,
		);
		lines.push(
			`  ${JSON.stringify(repeated)}: ${JSON.stringify(data[repeated])}`,
		);
		return `{\n${lines.join(",\n")}\n}`;
	};

	it("passes on a sidecar whose keys are all distinct", () => {
		writeMap(baselineRows);
		expect(check().status).toBe(0);
	});

	it("fails on a key written twice, naming it", () => {
		writeMap(baselineRows);
		write(CLASSES, withRepeat("docs/notes.md"));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("1 key(s) appear twice in");
		expect(r.out).toContain("docs/notes.md");
	});

	it("says the region id is what a repeat breaks, not merely tidiness", () => {
		writeMap(baselineRows);
		write(CLASSES, withRepeat("docs/notes.md"));
		expect(check().out).toContain("arbiter region id");
	});

	it("counts the repeat in the summary tally", () => {
		writeMap(baselineRows);
		write(CLASSES, withRepeat("docs/notes.md"));
		expect(check().out).toContain("FAIL: 2 doc-map problem(s)");
	});

	it("does not read a key out of an override's own prose", () => {
		writeMap(baselineRows);
		const data = classesFor(baselineRows) as Record<
			string,
			Record<string, unknown>
		>;
		data["docs/notes.md"].role = '{ "docs/notes.md": "not a key" }';
		writeClasses(data);
		expect(check().status).toBe(0);
	});

	it("leaves a repeated §A row to the render-agreement assertion", () => {
		writeMap([...baselineRows, row("docs/notes.md")], "");
		const r = check();
		expect(r.out).not.toContain("appear twice in");
	});
});

describe("sidecar canonical serialisation", () => {
	const sortKeys = (data: Record<string, unknown>) => {
		const sorted: Record<string, unknown> = {};
		for (const key of Object.keys(data).sort()) sorted[key] = data[key];
		return sorted;
	};

	const canonicalBytes = (data: Record<string, unknown>) =>
		`${JSON.stringify(sortKeys(data), null, "\t")}\n`;

	it("passes on register-doc.js's own byte shape", () => {
		writeMap(baselineRows);
		expect(check().status).toBe(0);
	});

	it("fails when non-ASCII is escaped, naming the writer signature and the fix", () => {
		writeMap(baselineRows);
		const data = classesFor(baselineRows) as Record<
			string,
			Record<string, unknown>
		>;
		data["docs/notes.md"].section = "§Docs";
		write(CLASSES, canonicalBytes(data).replace("§Docs", "\\u00a7Docs"));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("is not register-doc.js's canonical serialisation");
		expect(r.out).toContain("ensure_ascii");
		expect(r.out).toContain("node scripts/register-doc.js");
	});

	it("fails on a two-space indent, counting the differing lines and naming the fix", () => {
		writeMap(baselineRows);
		write(CLASSES, JSON.stringify(sortKeys(classesFor(baselineRows)), null, 2));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toMatch(
			/\d+ of \d+ line\(s\) differ from the canonical form/,
		);
		expect(r.out).toContain("node scripts/register-doc.js");
	});

	it("counts it in the summary tally", () => {
		writeMap(baselineRows);
		write(CLASSES, JSON.stringify(sortKeys(classesFor(baselineRows)), null, 2));
		expect(check().out).toContain("FAIL: 1 doc-map problem(s)");
	});
});

describe("the reader field", () => {
	const sidecar = () =>
		classesFor(baselineRows) as Record<string, Record<string, unknown>>;

	it("passes on each of the three tokens", () => {
		writeMap(baselineRows);
		const data = sidecar();
		data["docs/notes.md"].reader = "human";
		data["CLAUDE.md"].reader = "both";
		writeClasses(data);
		expect(check().status).toBe(0);
	});

	it("fails a misspelt token, naming the path, and stands §A's render down", () => {
		writeMap(baselineRows);
		const data = sidecar();
		data["docs/notes.md"].reader = "humans";
		writeClasses(data);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("carry a reader outside the vocabulary");
		expect(r.out).toContain('docs/notes.md — "humans"');
		expect(r.out).toContain("1 unknown reader token(s)");
	});

	it("fails a prose key with no reader, naming the registration command", () => {
		writeMap(baselineRows);
		const data = sidecar();
		delete data["docs/notes.md"].reader;
		writeClasses(data);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain(".md or .html sidecar key(s) carry no reader");
		expect(r.out).toContain("  docs/notes.md");
		expect(r.out).toContain("--reader <token>");
	});

	it("fails a reader on a key that is not a prose document, naming the key", () => {
		const rows = [...baselineRows, row("docs/data.json")];
		writeMap(rows);
		track("docs/data.json", "{}\n");
		const data = classesFor(rows) as Record<string, Record<string, unknown>>;
		data["docs/data.json"].reader = "agent";
		writeClasses(data);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"carry a reader but are not a .md or .html document",
		);
		expect(r.out).toContain("  docs/data.json");
	});
});

describe("the page–source assertion", () => {
	const rows = [...baselineRows, row("docs/notes.html")];
	const withPage = (
		edit: (d: Record<string, Record<string, unknown>>) => void,
	) => {
		writeMap(rows);
		track("docs/notes.html", "<p>page</p>\n");
		const data = classesFor(rows) as Record<string, Record<string, unknown>>;
		data["docs/notes.html"].class = "derived";
		data["docs/notes.html"].reader = "both";
		data["docs/notes.html"].consumes = [{ kind: "path", ref: "docs/notes.md" }];
		data["docs/notes.md"].reader = "both";
		edit(data);
		writeClasses(data);
		return check();
	};

	it("passes a page whose source is registered and human-read", () => {
		expect(withPage(noop).status).toBe(0);
	});

	it("fails a page whose source has no key, naming the page and the source", () => {
		const r = withPage((d) => {
			(d["docs/notes.html"].consumes as { ref: string }[])[0].ref =
				"docs/gone.md";
		});
		expect(r.status).toBe(1);
		expect(r.out).toContain("docs/notes.html — source docs/gone.md has no key");
	});

	it("fails a page whose source is agent-read, naming the page and the source", () => {
		const r = withPage((d) => {
			d["docs/notes.md"].reader = "agent";
		});
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"docs/notes.html — source docs/notes.md is read by `agent` alone",
		);
	});

	it("resolves a suffix-spelt source ref to its one key, as assertion 25 does", () => {
		const r = withPage((d) => {
			(d["docs/notes.html"].consumes as { ref: string }[])[0].ref = "notes.md";
			d["docs/notes.md"].reader = "agent";
		});
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"docs/notes.html — source docs/notes.md is read by `agent` alone",
		);
	});
});

describe("the class vocabulary", () => {
	const withClass = (cls: unknown) => {
		const data = classesFor(baselineRows) as Record<
			string,
			Record<string, unknown>
		>;
		data["docs/notes.md"].class = cls;
		return data;
	};

	it("passes on the five documented tokens", () => {
		writeMap(baselineRows);
		const data = classesFor(baselineRows) as Record<
			string,
			Record<string, unknown>
		>;
		data["docs/notes.md"].class = "free-edit";
		data["CLAUDE.md"].class = "binary-asset";
		writeClasses(data);
		expect(check().status).toBe(0);
	});

	it("fails a token outside them, naming the path and the token", () => {
		writeMap(baselineRows);
		writeClasses(withClass("stable"));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("outside the documented vocabulary");
		expect(r.out).toContain("docs/notes.md — `stable`");
	});

	it("FAILs rather than aborting, so the rest of the run still reports", () => {
		writeMap(baselineRows);
		writeClasses(withClass("stable"));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("restatement path(s) across");
	});

	it("says §A's render and the role cap went unchecked while it stands", () => {
		writeMap(baselineRows);
		writeClasses(withClass("stable"));
		expect(check().out).toContain("unknown class token(s)");
	});

	it("counts the unknown token in the summary tally", () => {
		writeMap(baselineRows);
		writeClasses(withClass("stable"));
		expect(check().out).toContain("FAIL: 1 doc-map problem(s)");
	});

	it("takes a qualifier beside a real token, and does not vet it", () => {
		writeMap(baselineRows);
		const data = classesFor(baselineRows) as Record<
			string,
			Record<string, unknown>
		>;
		data["docs/notes.md"].classQualifier = "(for code rules) \u00b7 consumer";
		writeClasses(data);
		expect(check().status).toBe(0);
	});
});

describe("register-doc.js advice in an install", () => {
	let plugin: string;
	beforeEach(() => {
		plugin = fs.mkdtempSync(path.join(scratchBase(), "plugin-"));
		fs.symlinkSync(path.dirname(SCRIPT), path.join(plugin, "scripts"));
	});
	afterEach(() => fs.rmSync(plugin, { recursive: true, force: true }));

	const expectPluginCommand = (out: string) => {
		expect(out).toContain(`  node ${plugin}/scripts/register-doc.js <path>`);
		expect(out).not.toContain("node scripts/register-doc.js");
	};

	it("spells register-doc.js at the plugin root on an uncovered file, in a command that runs from the adopter", () => {
		track("docs/unregistered.md");
		writeMap(baselineRows);
		const r = check({ WFC_SCRIPT_ROOT: plugin });
		expect(r.out).toContain("have no doc-map register entry:");
		expectPluginCommand(r.out);
		const config = path.join(plugin, "config");
		fs.mkdirSync(config);
		const help = runInProcess(
			path.join(plugin, "scripts", "register-doc.js"),
			["--help"],
			{ cwd: repo, env: { ...process.env, CLAUDE_CONFIG_DIR: config } },
		);
		expect(help.stdout + help.stderr).toMatch(/^usage: /);
	});

	it("spells register-doc.js at the plugin root on an uncovered file inside the grace window", () => {
		useGrace("fresh-uncovered-file");
		const r = check({ WFC_SCRIPT_ROOT: plugin });
		expect(r.out).toContain("have no doc-map register entry yet");
		expectPluginCommand(r.out);
	});

	it("spells register-doc.js at the plugin root on a prose key with no reader", () => {
		writeMap(baselineRows);
		const data = classesFor(baselineRows) as Record<
			string,
			Record<string, unknown>
		>;
		delete data["docs/notes.md"].reader;
		writeClasses(data);
		const r = check({ WFC_SCRIPT_ROOT: plugin });
		expect(r.out).toContain("carry no reader");
		expectPluginCommand(r.out);
	});

	it("spells register-doc.js at the plugin root on a sidecar that is not canonical", () => {
		writeMap(baselineRows);
		write(CLASSES, JSON.stringify(classesFor(baselineRows), null, 2));
		const r = check({ WFC_SCRIPT_ROOT: plugin });
		expect(r.out).toContain("is not register-doc.js's canonical serialisation");
		expectPluginCommand(r.out);
	});
});
