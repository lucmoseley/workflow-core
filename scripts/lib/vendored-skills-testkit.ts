import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach } from "vitest";
import { GH_NOT_FOUND } from "./gh-fake.ts";
import {
	buildPrintedAnswer,
	type RouteAnswer,
	stubGhRoutes,
} from "./gh-stub.ts";
import { runInProcess } from "./run-in-process.js";

export const SCRIPT = path.join(__dirname, "../check-vendored-skills.js");

export const IN_REPO = "node scripts/check-vendored-skills.js";

export const ADOPTER = `node "${SCRIPT}"`;

export const temps: string[] = [];

export const sha256 = (s: string) =>
	crypto.createHash("sha256").update(s).digest("hex");

interface Edit {
	editedHash: string;
	issue: number;
	why: string;
}

export interface Fixture {
	disk: Record<string, string>;
	vendored?: Record<string, string>;
	edits?: Record<string, Edit>;
	locked?: string[];
	noSidecar?: boolean;
	lockHashes?: Record<string, string>;
	notices?: string;
}

export function folderHash(dir: string): string {
	const files: { rel: string; content: Buffer }[] = [];
	const walk = (cur: string) => {
		for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
			const p = path.join(cur, e.name);
			if (e.isDirectory()) walk(p);
			else if (e.isFile())
				files.push({
					rel: path.relative(dir, p).split(path.sep).join("/"),
					content: fs.readFileSync(p),
				});
		}
	};
	walk(dir);
	files.sort((a, b) => a.rel.localeCompare(b.rel));
	const h = crypto.createHash("sha256");
	for (const f of files) {
		h.update(f.rel);
		h.update(f.content);
	}
	return h.digest("hex");
}

export function build(fx: Fixture): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "vendored-skills-"));
	temps.push(root);
	for (const [rel, body] of Object.entries(fx.disk)) {
		const abs = path.join(root, ".agents/skills", rel);
		fs.mkdirSync(path.dirname(abs), { recursive: true });
		fs.writeFileSync(abs, body);
	}
	const source = fx.vendored ?? fx.disk;
	const vendored: Record<string, string> = {};
	for (const [rel, body] of Object.entries(source))
		vendored[`.agents/skills/${rel}`] = sha256(body);

	const skills = (
		fx.locked ?? Object.keys(fx.disk).map((r) => r.replace(/\/.*$/s, ""))
	)
		.filter((n, i, a) => a.indexOf(n) === i)
		.reduce<Record<string, object>>((acc, name) => {
			const dir = path.join(root, ".agents/skills", name);
			acc[name] = {
				source: "mattpocock/skills",
				skillPath: `skills/engineering/${name}/SKILL.md`,
				computedHash:
					fx.lockHashes?.[name] ??
					(fs.existsSync(dir) ? folderHash(dir) : "no directory to hash"),
			};
			return acc;
		}, {});
	fs.writeFileSync(
		path.join(root, "skills-lock.json"),
		JSON.stringify({ version: 1, skills }, null, "\t"),
	);
	fs.mkdirSync(path.join(root, ".claude/skills"), { recursive: true });
	fs.writeFileSync(
		path.join(root, ".claude/skills/THIRD-PARTY-NOTICES.md"),
		fx.notices ??
			`# Notices\n\n## mattpocock/skills\n\nSkills: ${Object.keys(skills).join(", ")}\n\nMIT License\n`,
	);

	if (!fx.noSidecar) {
		fs.mkdirSync(path.join(root, ".agents"), { recursive: true });
		fs.writeFileSync(
			path.join(root, ".agents/vendored-skill-edits.json"),
			JSON.stringify(
				{ vendoredAt: "abc1234", vendored, edits: fx.edits ?? {} },
				null,
				"\t",
			),
		);
	}
	return root;
}

export const SKILL = "---\nname: a\n---\n\nOriginal body.\n";

export function upstreamRoot(source: string) {
	const root = build({
		disk: { "a/SKILL.md": `${SKILL}Edited.\n` },
		vendored: { "a/SKILL.md": SKILL },
		edits: {
			".agents/skills/a/SKILL.md": {
				editedHash: sha256(`${SKILL}Edited.\n`),
				issue: 1,
				why: "declared",
			},
		},
	});
	const lockFile = path.join(root, "skills-lock.json");
	const lock = JSON.parse(fs.readFileSync(lockFile, "utf8"));
	lock.skills.a.source = source;
	lock.skills.a.skillPath = "skills/a/SKILL.md";
	fs.writeFileSync(lockFile, JSON.stringify(lock, null, "\t"));
	return root;
}

export const LICENCE = "MIT License\n";

export interface Gh {
	routes: Record<string, RouteAnswer>;
	log?: string;
}

export const content = (text: string) =>
	buildPrintedAnswer(`${Buffer.from(text).toString("base64")}\n`);

export function buildAnswering(
	body: string,
	log: string,
	licence = LICENCE,
	missing?: string,
): Gh {
	return {
		routes: {
			...(missing ? { [missing]: GH_NOT_FOUND } : {}),
			"*/license*": content(licence),
			"*": content(body),
		},
		log,
	};
}

export const stubGh = (root: string, { routes, log }: Gh) =>
	stubGhRoutes(root, routes, { log }).gh;

export function runUpstream(root: string, gh: Gh, extra: string[] = []) {
	const r = runInProcess(
		SCRIPT,
		["--root", root, "--upstream", "--json", ...extra],
		{ env: { ...process.env, WFC_GH: stubGh(root, gh) } },
	);
	const parsed = JSON.parse(r.stdout);
	const findings: { tag: string; message: string }[] = parsed.findings ?? [];
	return {
		code: r.status,
		outcome: parsed.outcome as string,
		tags: findings.map((f) => f.tag),
		text: `${parsed.summary}\n${findings.map((f) => f.message).join("\n")}`,
	};
}

export const RECORD = ".agents/vendored-upstream-pass.json";

export const SIDECAR = ".agents/vendored-skill-edits.json";

export const LOCK = "skills-lock.json";

export const NOTICES = ".claude/skills/THIRD-PARTY-NOTICES.md";

export function setUpVendoredRepo(): void {
	afterEach(() => {
		for (const t of temps.splice(0))
			fs.rmSync(t, { recursive: true, force: true });
	});
}
