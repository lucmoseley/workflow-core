import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SHELL_SIGNAL_BASE = 128;
const MEMORY_KILLER_SIGNALS = new Set(["SIGTERM", "SIGKILL"]);

export function biomeCommand(cwd: string): string {
	if (process.env.WFC_BIOME) return process.env.WFC_BIOME;
	const local = path.join(cwd, "node_modules", ".bin", "biome");
	return fs.existsSync(local) ? local : "biome";
}

export function buildNotStartedMessage(detail: string, again: string): string {
	return `biome would not start: ${detail}; put Biome on PATH or set WFC_BIOME to it (\`npm install\` restores node_modules/.bin/biome), then ${again}`;
}

export function deathSignal(r: {
	status: number | null;
	signal: NodeJS.Signals | null;
}): string | null {
	if (r.signal) return r.signal;
	if (r.status === null || r.status <= SHELL_SIGNAL_BASE) return null;
	const n = r.status - SHELL_SIGNAL_BASE;
	return (
		Object.entries(os.constants.signals).find(([, v]) => v === n)?.[0] ?? null
	);
}

export function buildSignalDeathMessage(signal: string, retry: string): string {
	const base = `biome was killed by ${signal} before giving a verdict`;
	return MEMORY_KILLER_SIGNALS.has(signal)
		? `${base}; the likely sender is the memory killer (earlyoom), so this is machine load, ${retry}`
		: base;
}
