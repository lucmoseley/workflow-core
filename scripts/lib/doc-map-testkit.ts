import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ignoreFailure } from "./caught.js";
import { REGISTER_HEADER } from "./doc-map.js";
import type { BuildFn } from "./git-fixture.ts";

export const emptyDataFile = (name: string) =>
	name === "doc-map-high-water.json" ? '{ "highWaterMark": 0 }\n' : "{}\n";

export const REGISTER_SEP = "|---|---|---|---|---|";

export const syntheticPaths = (count: number, prefix = "docs/synthetic-") =>
	Array.from({ length: count }, (_, i) => `${prefix}${i}.md`);

export const registerRow = (
	file: string,
	role = "a doc",
	cls = "free-edit",
): string => `| \`${file}\` | ${role} | \`${cls}\` | Direct | — |`;

export interface MapSubsection {
	heading: string;
	rows?: string[];
	list?: string[];
	listClass?: string;
}

export function syntheticDocMap(opts: {
	head?: string[];
	sectionA?: string;
	sectionAProse?: string[];
	subsections: MapSubsection[];
	after: string[];
}): string {
	const subsections = opts.subsections.flatMap((s) => [
		`### ${s.heading}`,
		"",
		...(s.list
			? [
					`<!-- register-list: ${s.listClass ?? "free-edit"} -->`,
					...s.list.map((p) => `- \`${p}\``),
					"<!-- /register-list -->",
				]
			: [REGISTER_HEADER, REGISTER_SEP, ...(s.rows ?? [])]),
		"",
	]);
	return [
		...(opts.head ?? ["# Doc map", ""]),
		opts.sectionA ?? "## Section A — document register",
		"",
		...(opts.sectionAProse ?? []),
		...subsections,
		...opts.after,
	].join("\n");
}

export const buildSidecarEntry = (over: Record<string, unknown> = {}) => ({
	section: "Docs",
	class: "free-edit",
	classQualifier: null,
	role: null,
	route: null,
	consumes: null,
	reader: null,
	...over,
});

export const syntheticSidecar = (
	paths: string[],
	entryFor: (file: string, i: number) => unknown = () => buildSidecarEntry(),
): Record<string, unknown> =>
	Object.fromEntries(paths.map((p, i) => [p, entryFor(p, i)]));

export const writeSidecar = (file: string, data: unknown) =>
	fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);

export const gitAt = (at: string, ...args: string[]) =>
	execFileSync("git", args, { cwd: at, encoding: "utf8" });

export const commitAt = (
	at: string,
	file: string,
	body: string,
	date?: Date,
) => {
	fs.mkdirSync(path.join(at, path.dirname(file)), { recursive: true });
	fs.writeFileSync(path.join(at, file), body);
	gitAt(at, "add", "--", file);
	const stamp = date?.toISOString();
	execFileSync("git", ["commit", "-qm", file, "--", file], {
		cwd: at,
		env: stamp
			? { ...process.env, GIT_AUTHOR_DATE: stamp, GIT_COMMITTER_DATE: stamp }
			: process.env,
	});
};

export const PRIMED_MAP = "docs/doc-map.md";
export const PRIMED_MARK = "docs/doc-map-high-water.json";

const configured: BuildFn = (at) => {
	gitAt(at, "init", "-q", "-b", "main", ".");
	gitAt(at, "config", "user.email", "test@example.com");
	gitAt(at, "config", "user.name", "test");
};

const mapped: BuildFn = (at) => {
	configured(at);
	commitAt(at, PRIMED_MAP, "# Doc map\n");
};

export const docRepoBuilds = {
	main: (at) => {
		gitAt(at, "init", "-q", "-b", "main", ".");
	},
	configured,
	mapped,
	marked: (at) => {
		mapped(at);
		commitAt(at, PRIMED_MARK, '{ "highWaterMark": 3 }\n');
	},
	conflicted: (at) => {
		configured(at);
		fs.writeFileSync(path.join(at, "clean.md"), "untouched\n");
		fs.writeFileSync(path.join(at, "contested.md"), "base\n");
		gitAt(at, "add", "--", "clean.md", "contested.md");
		gitAt(at, "commit", "-qm", "base");

		gitAt(at, "checkout", "-qb", "other");
		fs.writeFileSync(path.join(at, "contested.md"), "theirs\n");
		gitAt(at, "commit", "-qm", "theirs", "--", "contested.md");

		gitAt(at, "checkout", "-q", "main");
		fs.writeFileSync(path.join(at, "contested.md"), "ours\n");
		gitAt(at, "commit", "-qm", "ours", "--", "contested.md");

		ignoreFailure(() => gitAt(at, "merge", "other"));
	},
} satisfies Record<string, BuildFn>;
