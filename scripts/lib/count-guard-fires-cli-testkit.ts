import fs from "node:fs";
import path from "node:path";
import { corpus } from "./count-guard-fires-testkit.ts";

export const writeCommitDeny = () =>
	fs.writeFileSync(
		path.join(corpus, "s1.jsonl"),
		`${JSON.stringify({
			type: "user",
			uuid: "u1",
			timestamp: "2026-08-17T13:22:14.026Z",
			message: {
				content: [
					{
						type: "tool_result",
						is_error: true,
						content:
							'This commit form sweeps in every dirty tracked file: git commit -am "wip"',
					},
				],
			},
		})}\n`,
	);
