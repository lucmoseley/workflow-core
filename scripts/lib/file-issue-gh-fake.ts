import fs from "node:fs";
import {
	type GhAnswer,
	ghComputed,
	ghServe,
	LINK_READ_FAKE,
	RECORDED_SHAPES,
} from "./gh-fake.ts";
import { installGhStubServer } from "./gh-stub.ts";

export const NEW = 561;
export const NEW_ID = 987_654;

const ROUTE = String.raw`function routeFileIssueGh(argv, input, fs, dir) {
	const at = (name) => dir + "/" + name;
	const has = (name) => fs.existsSync(at(name));
	const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
	const failed = (stderr) => ({ status: 1, stdout: "", stderr });
	const joined = argv.join(" ");
	fs.appendFileSync(at("gh-calls"), joined + "\n");
	if (joined.startsWith("issue create")) {
		fs.writeFileSync(at("body-seen"), input);
		fs.writeFileSync(at("created"), "");
		return ok(has("create-silent") ? "" : buildCreateAnswer("acme/widgets", ${NEW}));
	}
	const serveRows = (f, keep) => {
		const rows = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : [];
		return ok(asRecorded("issueListRows", rows.filter(keep).map((r) => askedFields(argv, r))) + "\n");
	};
	const flag = (name) => argv[argv.indexOf(name) + 1];
	if (joined.startsWith("issue list") && flag("--label") === "family-brake") {
		if (has("brakes-fail")) return failed("HTTP 502: Bad Gateway\n");
		const f = has("created") && has("brakes-after-create") ? at("brakes-after-create") : at("brakes");
		return serveRows(f, (r) => flag("--state") === "all" || r.state === "OPEN");
	}
	if (joined.startsWith("issue list") && (flag("--label") ?? "").startsWith("origin:"))
		return serveRows(at("window"), (r) => r.labels.some((l) => l.name === flag("--label")));
	if (joined.startsWith("issue comment")) {
		fs.appendFileSync(at("comments"), argv[2] + "\n" + input + "\n");
		return ok("https://github.com/acme/widgets/issues/" + argv[2] + "#issuecomment-1\n");
	}
	if (joined.startsWith("issue list")) {
		if (has("list-fails")) return failed("HTTP 502: Bad Gateway\n");
		const f = joined.includes("--state open --json number,title,state") ? at("issues-open") : at("issues");
		const rows = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : [];
		return ok(asRecorded("issueListRows", rows.map((r) => askedFields(argv, r))) + "\n");
	}
	if (joined.startsWith("issue edit"))
		return has("assign-fails") ? failed("HTTP 403: no\n") : ok("");
	if (joined.includes("--method POST")) {
		if (has("post-err")) return failed(fs.readFileSync(at("post-err"), "utf8"));
		fs.writeFileSync(at("linked"), "");
		return ok("");
	}
	const listed = /^repos\/([^/]+\/[^/]+)\/issues\/\d+\/sub_issues$/.exec(argv[1] ?? "");
	const read = answerLinkRead(argv, {
		id: buildJqLines(${NEW_ID}),
		children: !listed
			? failed("HTTP 404: Not Found\n")
			: has("linked") ? buildChildRows(listed[1], ${NEW}) : ok(""),
	});
	if (read) return read;
	if (argv[0] === "api") {
		const f = at("api/" + argv[1].replaceAll("/", "_"));
		if (!fs.existsSync(f)) return failed("HTTP 404: Not Found\n");
		const value = JSON.parse(fs.readFileSync(f, "utf8"));
		if (/^repos\/[^/]+\/[^/]+\/issues\/\d+$/.test(argv[1])) return ok(asRecorded("issue", value));
		if (argv[1].endsWith("/sub_issues")) return ok(asRecorded("subIssuesPage", value));
		if (argv[1].endsWith("/labels")) return ok(asRecorded("labelsPage", [value]));
		return ok(JSON.stringify(value));
	}
	return ok("");
}`;

const SOURCE = `${RECORDED_SHAPES}\n${LINK_READ_FAKE}\n${ROUTE}`;

const route = ghComputed(SOURCE, "routeFileIssueGh") as (
	argv: string[],
	input: string,
	fsys: typeof fs,
	dir: string,
) => GhAnswer;

export const fileIssueGh =
	(dir: string) =>
	(args: string[], opts: { input?: unknown } = {}): string =>
		ghServe(route(args, String(opts.input ?? ""), fs, dir))(args);

const HANDLER = `${SOURCE}
const a = routeFileIssueGh(argv, stdin, require("node:fs"), env.GH_STUB_DIR);
out(a.stdout);
err(a.stderr);
exit(a.status);
`;

export const installFileIssueGh = () => installGhStubServer(HANDLER);
