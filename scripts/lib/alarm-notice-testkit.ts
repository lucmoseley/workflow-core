import { answerRunsRead } from "./gh-runs-fake.js";
import { ALARMS } from "./queue-alarms.js";

export const NOW = Date.parse("2026-11-10T12:00:00Z");
export const at = (hoursAgo: number) =>
	new Date(NOW - hoursAgo * 3_600_000).toISOString();

export type Conclusion = "success" | "failure" | "cancelled";
export type Runs = [Conclusion, number][];
const ALARM_FILES = ALARMS.map((a) => a.file);
export type AlarmFile = (typeof ALARM_FILES)[number];
export interface Comment {
	created_at: string;
	body: string;
	user: { login: string };
}

export const fakeGitHub = (code: string, tracker: string, issue: number) => {
	const runs: Partial<Record<AlarmFile, Runs>> = {};
	const comments: Comment[] = [];
	const state = { runs, comments, clock: 0 };
	const commentsPath = `/repos/${tracker}/issues/${issue}/comments`;
	const get = async (p: string): Promise<unknown> => {
		const listed = answerRunsRead(
			["api", p.slice(1)],
			Object.fromEntries(
				ALARM_FILES.map((file) => [
					file,
					[
						{
							databaseId: 0,
							headBranch: "lander/batch-0",
							conclusion: "failure",
							updatedAt: at(0),
							url: `https://github.com/${code}/actions/runs/0`,
						},
						...(runs[file] ?? []).map(([conclusion, h], i) => ({
							databaseId: i + 1,
							conclusion,
							updatedAt: at(h),
							url: `https://github.com/${code}/actions/runs/${i + 1}`,
						})),
					],
				]),
			),
		);
		if (listed !== null && p.startsWith(`/repos/${code}/`))
			return JSON.parse(listed);
		const c = new RegExp(
			`^${commentsPath}\\?per_page=100&page=1(?:&since=([^&]+))?$`,
		).exec(p);
		if (c) {
			const since =
				c[1] === undefined
					? Number.NEGATIVE_INFINITY
					: Date.parse(decodeURIComponent(c[1]));
			return comments.filter((x) => Date.parse(x.created_at) >= since);
		}
		throw new Error(`unstubbed ${p}`);
	};
	const post = async (p: string, body: unknown): Promise<unknown> => {
		if (p !== commentsPath) throw new Error(`unstubbed post ${p}`);
		comments.push({
			created_at: at(state.clock),
			body: (body as { body: string }).body,
			user: { login: "github-actions[bot]" },
		});
		return {};
	};
	return { state, get, post };
};
