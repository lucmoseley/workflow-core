import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll } from "vitest";
import { buildServerClient } from "./stub-server.js";

export interface StubServer {
	port: number;
	script: string;
	close: () => Promise<void>;
}

export async function serveStub(
	handler: string,
	{ label }: { label: string },
): Promise<StubServer> {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stub-server-"));
	const file = path.join(dir, "handler.js");
	fs.writeFileSync(file, handler);
	const child = spawn(
		process.execPath,
		[path.join(__dirname, "stub-server.js"), file, label],
		{ stdio: ["pipe", "pipe", "inherit"] },
	);
	const exited = new Promise<void>((resolve) =>
		child.once("close", () => resolve()),
	);
	const close = async () => {
		child.stdin.end();
		child.kill();
		await exited;
		fs.rmSync(dir, { recursive: true, force: true });
	};
	const port = await new Promise<number>((resolve, reject) => {
		child.once("error", reject);
		child.once("exit", (code) =>
			reject(new Error(`${label}: server exited ${code} before listening`)),
		);
		child.stdout.once("data", (b: Buffer) => {
			const n = Number(String(b));
			if (Number.isInteger(n) && n > 0) resolve(n);
			else reject(new Error(`${label}: server printed no port: ${String(b)}`));
		});
	}).catch(async (e) => {
		await close();
		throw e;
	});
	return { port, script: buildServerClient(port, { label }), close };
}

export function installStubServer(
	handler: string,
	opts: { label: string },
): () => StubServer {
	let server: StubServer | undefined;
	beforeAll(async () => {
		server = await serveStub(handler, opts);
	});
	afterAll(() => server?.close());
	return () => {
		if (!server)
			throw new Error(
				"installStubServer: the server is not up — call it at a test file's top level",
			);
		return server;
	};
}
