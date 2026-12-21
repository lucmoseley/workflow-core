#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { runCheck } = require("./lib/check");
const { heresySpec, listTreeFiles } = require("./lib/heresy-scan.js");
const { blankComments } = require("./lib/strip-comments.js");
const { isTestKind } = require("./lib/test-kind.mts");

const RELAY = "scripts/lib/desktop-session.js";
const HOST = "scripts/lib/windows-host.js";
const LAUNCH =
	/(?<![\w$.])(?:spawn|spawnSync|execFile|execFileSync|exec|execSync|spawnRaw|runCommand|spawnOutliving)\s*\(/g;
const BINDING = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;]*)/g;
const IDENT = /[A-Za-z_$][\w$]*/g;
const EXE = /([\w-]+)\.exe\b/gi;
const PS1 = /[\w-]+\.ps1\b/g;
const CONSOLE = new Set([
	"cdb",
	"cdbarm64",
	"cmd",
	"powershell",
	"pwsh",
	"reg",
	"schtasks",
	"symchk",
	"taskkill",
	"tasklist",
	"typeperf",
	"wevtutil",
	"where",
	"wsl",
]);
const SHELLS = new Set(["powershell", "pwsh"]);
const DESKTOP_MARKER =
	/UIAutomation|System\.Windows\.Automation|System\.Windows\.Forms|user32|Shell\.Application|Start-Process/;
// guess: the longest launch call in scripts/ is under 1,000 characters, #8347
const CALL_CHARS = 2000;
const DEPTH = 4;

const FIX = `build the launch with inDesktopSession from ${RELAY}, as scripts/lib/desktop-executor.mts does, so it runs in the desktop's session; a console-only program goes on CONSOLE in scripts/check-desktop-launches.js (#8347).`;

/**
 * @param {string} code
 * @returns {Map<string, string>}
 */
function readBindings(code) {
	/** @type {Map<string, string>} */
	const bound = new Map();
	for (const m of code.matchAll(BINDING))
		if (m[1] && m[2] !== undefined) bound.set(m[1], m[2]);
	return bound;
}

/**
 * @param {string} code
 * @param {number} open
 */
function readCallArgs(code, open) {
	let depth = 0;
	const end = Math.min(code.length, open + CALL_CHARS);
	for (let i = open; i < end; i++) {
		if (code[i] === "(") depth++;
		else if (code[i] === ")" && --depth === 0) return code.slice(open, i + 1);
	}
	return code.slice(open, end);
}

/**
 * @param {string} text
 * @param {(name: string) => string | undefined} lookup
 */
function expand(text, lookup) {
	const seen = new Set();
	let all = text;
	let frontier = text;
	for (let i = 0; i < DEPTH && frontier; i++) {
		const next = [];
		for (const [name] of frontier.matchAll(IDENT)) {
			const rhs = lookup(name);
			if (seen.has(name) || rhs === undefined) continue;
			seen.add(name);
			next.push(rhs);
		}
		frontier = next.join("\n");
		all += `\n${frontier}`;
	}
	return all;
}

/**
 * @param {string} root
 * @param {string} code
 * @param {Map<string, string>} scripts
 */
const readsDesktopScript = (root, code, scripts) =>
	[...code.matchAll(PS1)].some(([name]) => {
		const rel = scripts.get(name);
		return (
			rel !== undefined &&
			DESKTOP_MARKER.test(fs.readFileSync(path.join(root, rel), "utf8"))
		);
	});

/** @type {Map<string, Map<string, string>>} */
const scriptsByRoot = new Map();
/** @param {string} root */
function windowsScripts(root) {
	let found = scriptsByRoot.get(root);
	if (!found) {
		found = new Map(
			listTreeFiles(root, ["scripts"])
				.filter((rel) => rel.endsWith(".ps1"))
				.map((rel) => [path.basename(rel), rel]),
		);
		scriptsByRoot.set(root, found);
	}
	return found;
}

/** @type {import("./lib/check").CheckSpec} */
const SPEC = heresySpec({
	name: "desktop-launches",
	include: (rel) => !isTestKind(rel) && rel !== RELAY,
	reads: {
		paths: [HOST],
		parse: (texts) => readBindings(blankComments(texts.get(HOST) ?? "")),
	},
	breaches: [
		{
			tag: "DESKTOP-LAUNCH",
			sites({ code, root }, _rel, host) {
				const local = readBindings(code);
				/** @param {string} name */
				const lookup = (name) => local.get(name) ?? host?.get(name);
				const sites = [];
				for (const m of code.matchAll(LAUNCH)) {
					const open = m.index + m[0].length - 1;
					const call = expand(readCallArgs(code, open), lookup);
					if (/\binDesktopSession\b/.test(call)) continue;
					const programs = [...call.matchAll(EXE)].map(([, n]) =>
						String(n).toLowerCase(),
					);
					const gui = programs.find((p) => !CONSOLE.has(p));
					const desktopShell =
						programs.some((p) => SHELLS.has(p)) &&
						(DESKTOP_MARKER.test(call) ||
							readsDesktopScript(root, code, windowsScripts(root)));
					if (gui === undefined && !desktopShell) continue;
					sites.push({
						line: code.slice(0, m.index).split("\n").length,
						text: gui ? `${gui}.exe` : "powershell.exe on the desktop",
					});
				}
				return sites;
			},
			message: (rel, site) =>
				`${rel}:${site.line} launches ${site.text} outside the desktop-session relay, so from WSL's session 0 it never reaches the founder's desktop. Fix: ${FIX}`,
		},
	],
	summary: { phrase: "launch a Windows GUI program directly", fix: FIX },
	finish(_ctx, scanned) {
		return {
			okLine: `${scanned} program(s), every Windows GUI launch through the desktop-session relay.`,
			noun: "direct Windows GUI launch(es)",
		};
	},
});

module.exports = { SPEC };
if (require.main === module) runCheck(SPEC);
