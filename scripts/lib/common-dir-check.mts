import { caught } from "./caught.js";
import type { Ctx } from "./check.js";
import { gitCommonDirOrThrow } from "./git.js";
import { hostRoot } from "./host-root.js";

export function commonDirOrSkip(ctx: Ctx, subject: string): string {
	try {
		return gitCommonDirOrThrow(hostRoot());
	} catch (e) {
		const err = caught(e);
		if (err.code !== undefined) ctx.broken(`git could not run: ${err.message}`);
		const stderr = err.stderr ?? "";
		if (/not a git repository/i.test(stderr))
			ctx.skip(`no git repository here, so there is no ${subject} to read.`);
		ctx.broken(`git rev-parse failed: ${stderr.trim()}`);
	}
}
