import type { LaunchPorts } from "./chrome-launch-host.mts";

export function decide(command: string, ctx: LaunchPorts): null {
	if (ctx.session)
		ctx.recordBefore({ root: ctx.root, sid: ctx.session, command });
	return null;
}

export const field = "command";
export const noun = "Chrome launch record";
