import { buildFiledLine } from "./filed-line.js";
import type { gh as realGh } from "./gh.js";

export interface FiledAnswer {
	status: number | null;
	signal: NodeJS.Signals | null;
	stdout: string;
	stderr: string;
}

const valuesOf = (argv: string[], flag: string) =>
	argv.flatMap((x, i) => (argv[i - 1] === flag ? [x] : []));

export function fileIssueFake(gh: typeof realGh, repo: string) {
	return (argv: string[], body: string): FiledAnswer => {
		const [title = ""] = valuesOf(argv, "--title");
		const labels = [
			...valuesOf(argv, "--label"),
			...valuesOf(argv, "--origin").map((o) => `origin:${o}`),
		];
		const args = [
			"issue",
			"create",
			"--repo",
			repo,
			"--title",
			title,
			"--body-file",
			"-",
			...labels.flatMap((l) => ["--label", l]),
		];
		let created: string;
		try {
			created = gh(args, { input: body });
		} catch (e) {
			const { stderr = "" } = e as { stderr?: string };
			const reason = String(stderr).trim().split("\n").pop() ?? "";
			return {
				status: 1,
				signal: null,
				stdout: "",
				stderr: `file-issue: gh issue create failed (${reason}).\n`,
			};
		}
		const url = /https:\/\/\S+\/issues\/(\d+)/.exec(created);
		if (!url)
			return {
				status: 1,
				signal: null,
				stdout: "",
				stderr: "file-issue: gh issue create printed no issue URL.\n",
			};
		return {
			status: 0,
			signal: null,
			stdout: `${buildFiledLine(Number(url[1]), url[0])}\nlabels: ${labels.join(", ")}\n`,
			stderr: "",
		};
	};
}
