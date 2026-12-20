import type { LaunchPorts } from "./chrome-launch-host.mts";

export function decide(command: string, ctx: LaunchPorts): null {
	const why = ctx.session
		? ctx.recordBefore({ root: ctx.root, sid: ctx.session, command })
		: null;
	if (why) ctx.log(noun, why);
	return null;
}

export const field = "command";
export const noun = "Chrome launch record";
