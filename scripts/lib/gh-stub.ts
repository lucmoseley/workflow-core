import type { ExecFileSyncOptions } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { dataOrNull, readText } from "./file-read.js";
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
} from "./gh-fake.ts";
import { shellQuote } from "./sh-quote.mts";
import {
	buildCallAnswer,
	buildServerClient,
	compileHandler,
	isStdinArg,
} from "./stub-server.js";
import {
	installStubServer,
	type StubServer,
	serveStub,
} from "./stub-server-kit.ts";

const GH_STUB_LABEL = "gh stub";

export const readGhLog = (log: string): string =>
	dataOrNull(readText(log)) ?? "";

export const serveGhServer = (handler: string): Promise<StubServer> =>
	serveStub(handler, { label: GH_STUB_LABEL });

export const installGhServer = (handler: string): (() => StubServer) =>
	installStubServer(handler, { label: GH_STUB_LABEL });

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

export const buildClosingGh = (log: string, refuses = "none") => `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
[ "$2" = view ] || exit 0
if [ "$3" != "${refuses}" ] && grep -q "^issue close $3 " '${log}'; then echo CLOSED; else echo OPEN; fi
`;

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
	installGhServer(ROUTES_GRAPHQL_HANDLER);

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
		graphql?: StubServer;
	} = {},
): StubGh {
	const arms = Object.entries(routes).map(
		([key, a]) =>
			`  ${casePattern(key)})\n${ghServeLines(routeAnswer(a))}    ;;`,
	);
	if (!graphql && !("graphql" in routes))
		arms.unshift(
			`  graphql) echo 'gh route stub: graphql needs the graphql option, from installGhRoutesGraphql' >&2; exit 1 ;;`,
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

export function buildHandlerPort(
	source: string,
	{ env, cwd }: { env: Record<string, string | undefined>; cwd: string },
): (args: string[], opts?: ExecFileSyncOptions) => string {
	const handler = compileHandler(source);
	return (args, opts = {}) => {
		const piped = args.some(isStdinArg);
		const stdin = piped ? String(opts.input ?? "") : "";
		const answered = buildCallAnswer(handler, {
			argv: args,
			env,
			cwd,
			stdin,
		});
		if (answered === null)
			throw new Error(
				`${GH_STUB_LABEL}: the handler held gh ${args.join(" ")} unanswered`,
			);
		const { status, stdout, stderr } = answered;
		if (status === 0) return stdout;
		throw Object.assign(
			new Error(`Command failed: gh ${args.join(" ")}\n${stderr}`),
			{ status, stdout, stderr, signal: null },
		);
	};
}

export function installGhStubServer(handler: string): (dir: string) => StubGh {
	const server = installGhServer(handler);
	return (dir) =>
		stubGhScript(
			dir,
			buildServerClient(server().port, {
				label: GH_STUB_LABEL,
				env: { GH_STUB_DIR: dir },
			}),
		);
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
