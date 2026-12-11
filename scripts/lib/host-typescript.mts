import type * as Ts from "typescript";
import type { Ctx } from "./check.js";
import { hostPackage } from "./host-package.js";

export type Typescript = typeof Ts;

export type LoadedTypescript =
	| { readonly ok: true; readonly ts: Typescript }
	| { readonly ok: false; readonly message: string };

export function asTypescript(mod: unknown): Typescript | null {
	if (typeof mod !== "object" || mod === null) return null;
	return typeof Reflect.get(mod, "createSourceFile") === "function"
		? (mod as Typescript)
		: null;
}

export function hostTypescript(callerDir: string): LoadedTypescript {
	const loaded = hostPackage("typescript", callerDir);
	if (!loaded.ok) return loaded;
	const ts = asTypescript(loaded.module as unknown);
	return ts
		? { ok: true, ts }
		: {
				ok: false,
				message: "the host's typescript exposes no createSourceFile",
			};
}

export function warnNotRun(ctx: Ctx, notice: string): void {
	ctx.say(`WARN ${notice}`);
	ctx.warn("NOT-RUN", notice);
}
