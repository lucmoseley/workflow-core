import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll } from "vitest";
import {
	asRecorded,
	CITED_GRAPHQL_FAKE,
	type GhAnswer,
	ghAnswerHandler,
	ghFakeScript,
	ghServeLines,
	LINK_READS,
	LINKS_GRAPHQL_FAKE,
	type LinkReadAnswers,
	readGhAnswer,
	type SubIssuesAnswer,
	subIssuesAnswer,
} from "./gh-fake";
import { buildServerClient } from "./gh-server-stub.js";
import { shellQuote } from "./sh-quote.mts";

const LOGGED_OUT = path.join(__dirname, "fixtures/gh/logged-out.json");

const loggedOut = readGhAnswer(LOGGED_OUT);

export const GH_LOGGED_OUT_STDERR = loggedOut.stderr;

export const GH_LOGGED_OUT_EXIT = loggedOut.status;

export const GH_LOGGED_OUT_HANDLER = ghAnswerHandler(LOGGED_OUT);

export const GH_FAILING_SCRIPT = ghFakeScript(LOGGED_OUT);

export const catFixture = (file: string) =>
	`#!/bin/sh\ncat ${shellQuote(file)}\n`;

export interface StubGh {
	gh: string;
	env: { WFC_GH: string };
}

export function stubGhScript(
	dir: string,
	script: string,
	{ failing = false } = {},
): StubGh {
	const bin = path.join(dir, "bin");
	fs.mkdirSync(bin, { recursive: true });
	const gh = path.join(bin, "gh");
	fs.writeFileSync(gh, failing ? GH_FAILING_SCRIPT : script, { mode: 0o755 });
	return {
		gh,
		env: { WFC_GH: gh },
	};
}

export type RouteAnswer =
	| { kind: string; value: unknown; slurp?: boolean }
	| GhAnswer;

export const buildPage = (kind: string, rows: unknown[]): RouteAnswer => ({
	kind,
	value: [rows],
});

export const buildPrintedAnswer = (stdout = ""): GhAnswer => ({
	status: 0,
	stdout,
	stderr: "",
});

export const buildRefusedAnswer = (stderr: string): GhAnswer => ({
	status: 1,
	stdout: "",
	stderr: `${stderr}\n`,
});

const routeAnswer = (a: RouteAnswer): GhAnswer => {
	if ("status" in a) return a;
	const body = asRecorded(a.kind, a.value);
	return buildPrintedAnswer(a.slurp ? `[${body}]` : body);
};

const casePattern = (key: string) => key.split("*").map(shellQuote).join("*");

const LINK_LIST_ROUTE =
	/^repos\/([^/*]+\/[^/*]+)\/issues\/(\d+)(?:\/(dependencies\/blocked_by|sub_issues))?$/;

interface LinkNode {
	state?: string;
	body?: string;
	blockedBy?: unknown[];
	subIssues?: unknown[];
}

function issueNode(
	node: LinkNode | null | undefined,
	a: RouteAnswer,
): LinkNode | null | undefined {
	if ("status" in a || node === null) return node;
	const { state, body } = a.value as { state?: string; body?: string };
	return { ...node, state, body };
}

function linkListNode(
	node: LinkNode | null | undefined,
	a: RouteAnswer,
	field: "blockedBy" | "subIssues",
): LinkNode | null | undefined {
	if ("status" in a) return a.status === 0 ? node : null;
	if (node === null) return null;
	const rows = (a.value as Parameters<typeof buildBlockerRow>[0][][])
		.flat()
		.map(buildBlockerRow);
	return { ...node, [field]: rows };
}

function buildLinkNodes(routes: Record<string, RouteAnswer>) {
	const nodes: Record<string, LinkNode | null | undefined> = {};
	for (const [key, a] of Object.entries(routes)) {
		const m = key.match(LINK_LIST_ROUTE);
		if (!m) continue;
		const at = `${(m[1] as string).replace("{owner}/{repo}", "o/r").toLowerCase()}#${m[2]}`;
		nodes[at] =
			m[3] === undefined
				? issueNode(nodes[at], a)
				: linkListNode(
						nodes[at],
						a,
						m[3] === "sub_issues" ? "subIssues" : "blockedBy",
					);
	}
	return nodes;
}

const buildBlockerRow = (r: {
	number: number;
	state: string;
	repository_url?: string;
	title?: string;
	body?: string;
	labels?: { name: string }[];
}) => ({
	number: r.number,
	state: r.state,
	repo: r.repository_url?.replace("https://api.github.com/repos/", ""),
	title: r.title,
	body: r.body,
	labels: r.labels?.map((l) => l.name),
});

export interface CitedFixture {
	body?: string;
	comments?: string[];
}

const lowerKeys = <T>(o: Record<string, T>) =>
	Object.fromEntries(Object.entries(o).map(([k, v]) => [k.toLowerCase(), v]));

const ROUTES_GRAPHQL_HANDLER = `${CITED_GRAPHQL_FAKE}
${LINKS_GRAPHQL_FAKE}
const { links, cited } = JSON.parse(require("node:fs").readFileSync(env.GH_ROUTES_GRAPHQL, "utf8"));
const query = argv.find((a) => a.startsWith("query=")) ?? "";
serveHandlerAnswer(
	query.includes("issueOrPullRequest") && query.includes("comments(first: ")
		? answerCited(argv, cited)
		: answerLinks(argv, (repo, n) => links[repo.toLowerCase() + "#" + n] ?? null),
);
`;

export const installGhRoutesGraphql = () =>
	installStubServer(ROUTES_GRAPHQL_HANDLER);

export function stubGhRoutes(
	dir: string,
	routes: Record<string, RouteAnswer>,
	{
		log,
		bodies,
		failing = false,
		cited = {},
		checkoutRepos = {},
		graphql,
	}: {
		log?: string;
		bodies?: string;
		failing?: boolean;
		cited?: Record<string, Record<number, CitedFixture>>;
		checkoutRepos?: Record<string, string>;
		graphql?: GhStubServer;
	} = {},
): StubGh {
	const arms = Object.entries(routes).map(
		([key, a]) =>
			`  ${casePattern(key)})\n${ghServeLines(routeAnswer(a))}    ;;`,
	);
	if (graphql && !("graphql" in routes)) {
		const data = path.join(dir, "gh-routes-graphql.json");
		fs.writeFileSync(
			data,
			JSON.stringify({
				links: buildLinkNodes(routes),
				cited: lowerKeys(cited),
			}),
		);
		const client = path.join(dir, "gh-routes-graphql");
		fs.writeFileSync(client, graphql.script, { mode: 0o755 });
		arms.unshift(
			`  graphql) GH_ROUTES_GRAPHQL=${shellQuote(data)} exec ${shellQuote(client)} "$@" ;;`,
		);
	}
	const repoArms = Object.entries(checkoutRepos)
		.map(([at, repo]) => [fs.realpathSync(at), repo] as const)
		.sort(([a], [b]) => b.length - a.length)
		.map(
			([at, repo]) =>
				`    ${shellQuote(`${at}/`)}*) key="\${key%%"$placeholder"*}"${shellQuote(repo)}"\${key#*"$placeholder"}" ;;`,
		);
	const resolveRepo =
		repoArms.length === 0
			? ""
			: `  placeholder='{owner}/{repo}'
  case "$key" in *"$placeholder"*)
    case "$PWD/" in
${repoArms.join("\n")}
    esac ;;
  esac
`;
	const script = `#!/bin/sh
${log ? `printf '%s\\n' "$*" >> ${shellQuote(log)}\n` : ""}${bodies ? `case " $* " in *" --body-file - "*) cat >> ${shellQuote(bodies)} ;; esac\n` : ""}route_key() {
  [ "$1" = api ] || { printf '%s' "$*"; return; }
  [ "$2" = graphql ] && { printf graphql; return; }
  key=$2 sep='?' fields= get=
${resolveRepo}  case "$key" in *\\?*) sep='&' ;; esac
  shift 2
  while [ $# -gt 0 ]; do
    case "$1" in
      -f|-F|--field|--raw-field) key="$key$sep$2" sep='&' fields=1; shift ;;
      -X|--method) [ "$2" = GET ] && get=1; shift ;;
    esac
    shift
  done
  [ -n "$fields" ] && [ -z "$get" ] && key="POST $key"
  printf '%s' "$key"
}
case "$(route_key "$@")" in
${arms.join("\n")}
  *) printf 'gh route stub: no route for: %s\\n' "$*" >&2; exit 1 ;;
esac
`;
	return stubGhScript(dir, script, { failing });
}

export function stubGhHandler(dir: string, handler: string): StubGh {
	return stubGhScript(
		dir,
		`#!/usr/bin/env node
const argv = process.argv.slice(2);
const env = process.env;
const cwd = process.cwd();
const stdin = argv.some((x) => x === "-" || x.endsWith("@-")) ? require("node:fs").readFileSync(0, "utf8") : "";
const out = (s) => process.stdout.write(s);
const err = (s) => process.stderr.write(s);
const exit = (code) => process.exit(code);
${handler}`,
	);
}

export interface GhStubServer {
	port: number;
	script: string;
	close: () => Promise<void>;
}

export async function serveGhStub(handler: string): Promise<GhStubServer> {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gh-server-stub-"));
	const file = path.join(dir, "handler.js");
	fs.writeFileSync(file, handler);
	const child = spawn(
		process.execPath,
		[path.join(__dirname, "gh-server-stub.js"), file],
		{ stdio: ["pipe", "pipe", "inherit"] },
	);
	const exited = new Promise<void>((resolve) =>
		child.once("close", () => resolve()),
	);
	const close = async () => {
		child.stdin.end();
		child.kill();
		await exited;
		fs.rmSync(dir, { recursive: true, force: true });
	};
	const port = await new Promise<number>((resolve, reject) => {
		child.once("error", reject);
		child.once("exit", (code) =>
			reject(new Error(`gh-server-stub exited ${code} before listening`)),
		);
		child.stdout.once("data", (b: Buffer) => {
			const n = Number(String(b));
			if (Number.isInteger(n) && n > 0) resolve(n);
			else reject(new Error(`gh-server-stub printed no port: ${String(b)}`));
		});
	}).catch(async (e) => {
		await close();
		throw e;
	});
	return { port, script: buildServerClient(port), close };
}

export function installStubServer(handler: string): () => GhStubServer {
	let server: GhStubServer | undefined;
	beforeAll(async () => {
		server = await serveGhStub(handler);
	});
	afterAll(() => server?.close());
	return () => {
		if (!server)
			throw new Error(
				"installStubServer: the server is not up — call it at a test file's top level",
			);
		return server;
	};
}

export function installGhStubServer(handler: string): (dir: string) => StubGh {
	const server = installStubServer(handler);
	return (dir) => stubGhScript(dir, server().script);
}

export const HERE = "https://api.github.com/repos/o/here";
export const THERE = "https://api.github.com/repos/o/there";

export function writeSubIssues(
	dir: string,
	answers: Record<number, SubIssuesAnswer>,
) {
	for (const [n, a] of Object.entries(answers)) {
		const { status, stdout, stderr } = subIssuesAnswer(a);
		fs.writeFileSync(path.join(dir, `children-${n}.out`), stdout);
		fs.writeFileSync(path.join(dir, `children-${n}.err`), stderr);
		fs.writeFileSync(path.join(dir, `children-${n}.status`), String(status));
	}
}

export const subIssuesArm = (dir: string) => `  */sub_issues)
    n=$(echo "$2" | sed 's|.*/issues/||; s|/sub_issues||')
    if [ -f ${shellQuote(dir)}/children-$n.status ]; then
      cat ${shellQuote(dir)}/children-$n.out
      cat ${shellQuote(dir)}/children-$n.err >&2
      exit $(cat ${shellQuote(dir)}/children-$n.status)
    fi
    ${ghServeLines(subIssuesAnswer([]))}    ;;`;

export const buildLinkReadArms = (
	answers: LinkReadAnswers,
	{ childrenWhen }: { childrenWhen?: string } = {},
) =>
	Object.entries(LINK_READS)
		.map(([key, { jq, answer }]) => {
			const lines = ghServeLines(
				answers[key as keyof LinkReadAnswers] ?? answer,
			);
			const gated =
				key === "children" && childrenWhen
					? `if ${childrenWhen}; then\n${lines}fi\nexit 0\n`
					: lines;
			return `  *${shellQuote(` --jq ${jq}`)})\n${gated}    ;;`;
		})
		.join("\n");
