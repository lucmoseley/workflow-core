#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { type CheckSpec, runCheck } from "./lib/check.js";
import { heresySpec, listTreeFiles } from "./lib/heresy-scan.js";
import { blankComments } from "./lib/strip-comments.js";
import { isTestKind } from "./lib/test-kind.mts";

const RELAY = "scripts/lib/desktop-session.mts";
const HOST = "scripts/lib/windows-host.js";
const LAUNCH =
	/(?<![\w$])(?:spawn|spawnSync|execFile|execFileSync|exec|execSync|spawnRaw|runCommand|spawnOutliving)\s*\(/g;
const BINDING = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;]*)/g;
const IDENT = /[A-Za-z_$][\w$]*/g;
const EXE = /(?<![\w-])([\w-]+)\.exe\b/gi;
const PS1 = /(?<![\w-])[\w-]+\.ps1\b/g;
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
// guess: the longest launch call in scripts/ is under 1,000 characters, workflow-core#8347
const CALL_CHARS = 2000;
// guess: the deepest chain in scripts/ is a launch through `launch` to `inDesktopSession`, two hops; twice that, workflow-core#8347
const DEPTH = 4;

const FIX = `build the launch with inDesktopSession from ${RELAY}, as scripts/lib/desktop-executor.mts does, so it runs in the desktop's session; a console-only program goes on CONSOLE in scripts/check-desktop-launches.mts (workflow-core#8347).`;

function parseBindings(code: string): Map<string, string> {
	const bound = new Map<string, string>();
	for (const m of code.matchAll(BINDING))
		if (m[1] && m[2] !== undefined) bound.set(m[1], m[2]);
	return bound;
}

function parseCallArgs(code: string, open: number) {
	let depth = 0;
	const end = Math.min(code.length, open + CALL_CHARS);
	for (let i = open; i < end; i++) {
		if (code[i] === "(") depth++;
		else if (code[i] === ")" && --depth === 0) return code.slice(open, i + 1);
	}
	return code.slice(open, end);
}

function expand(text: string, lookup: (name: string) => string | undefined) {
	const seen = new Set<string>();
	let all = text;
	let frontier = text;
	for (let i = 0; i < DEPTH && frontier; i++) {
		const next: string[] = [];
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

const hasDesktopScript = (code: string, desktopScripts: Set<string>) =>
	[...code.matchAll(PS1)].some(([name]) => desktopScripts.has(name));

const desktopScriptsByRoot = new Map<string, Set<string>>();
function readDesktopScripts(root: string) {
	let found = desktopScriptsByRoot.get(root);
	if (!found) {
		found = new Set(
			listTreeFiles(root, ["scripts"])
				.filter(
					(rel) =>
						rel.endsWith(".ps1") &&
						DESKTOP_MARKER.test(fs.readFileSync(path.join(root, rel), "utf8")),
				)
				.map((rel) => path.basename(rel)),
		);
		desktopScriptsByRoot.set(root, found);
	}
	return found;
}

export const SPEC: CheckSpec = heresySpec({
	name: "desktop-launches",
	include: (rel) => !isTestKind(rel) && rel !== RELAY,
	reads: {
		paths: [HOST],
		parse: (texts) => parseBindings(blankComments(texts.get(HOST) ?? "")),
	},
	breaches: [
		{
			tag: "DESKTOP-LAUNCH",
			sites({ code, root }, _rel, host) {
				const local = parseBindings(code);
				const lookup = (name: string) => local.get(name) ?? host?.get(name);
				const sites = [];
				for (const m of code.matchAll(LAUNCH)) {
					const open = m.index + m[0].length - 1;
					const call = expand(parseCallArgs(code, open), lookup);
					if (/\binDesktopSession\b/.test(call)) continue;
					const programs = [...call.matchAll(EXE)].map(([, n]) =>
						String(n).toLowerCase(),
					);
					const gui = programs.find((p) => !CONSOLE.has(p));
					const desktopShell =
						programs.some((p) => SHELLS.has(p)) &&
						(DESKTOP_MARKER.test(call) ||
							hasDesktopScript(code, readDesktopScripts(root)));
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

if (import.meta.main) runCheck(SPEC);
