import path from "node:path";
import { powershellBin, toWin } from "./windows-host.js";

const RELAY = path.join(import.meta.dirname, "desktop-session.ps1");
// guess: the interactive task's measured 5.3 s start on a paging machine, near threefold, workflow-core#8302
const RELAY_MS = 15_000; // ruling:R8347-1

export function inDesktopSession(
	windowsArgv: string[],
	{ relayMs = RELAY_MS }: { relayMs?: number } = {},
): { bin: string; args: string[] } {
	return {
		bin: powershellBin(),
		args: [
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
			"-File",
			toWin(RELAY),
			"-RelayMs",
			String(relayMs),
			"-Argv",
			Buffer.from(JSON.stringify(windowsArgv), "utf8").toString("base64"),
		],
	};
}
