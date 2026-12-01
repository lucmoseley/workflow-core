import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { shellQuote } from "./sh-quote.mts";

export interface LoginctlAnswers {
	linger?: "yes" | "no";
	fails?: Record<string, { exit: number; says?: string }>;
}

function buildScript(
	log: string,
	{ linger = "yes", fails = {} }: LoginctlAnswers,
): string {
	const failing = Object.entries(fails)
		.map(
			([verb, { exit, says = "" }]) =>
				`  ${shellQuote(verb)}) ${says ? `echo ${shellQuote(says)} >&2; ` : ""}exit ${exit};;`,
		)
		.join("\n");
	return `#!/bin/sh
echo loginctl "$*" >> ${shellQuote(log)}
verb= who= props= next=
for a in "$@"; do
  if [ -n "$next" ]; then props="$props,$a"; next=; continue; fi
  case "$a" in
  -p|--property) next=1;;
  --property=*) props="$props,\${a#--property=}";;
  -*) ;;
  *) if [ -z "$verb" ]; then verb=$a; else who=$a; fi;;
  esac
done
case "$verb" in
${failing}
esac
case "$verb" in
show-user)
  if [ "$who" != ${shellQuote(os.userInfo().username)} ]; then
    echo "Failed to look up user $who: No such process" >&2; exit 1
  fi
  IFS=,
  for p in $props; do
    [ "$p" = Linger ] && echo ${shellQuote(`Linger=${linger}`)}
  done;;
esac
exit 0
`;
}

export function writeLoginctl(
	dir: string,
	answers: LoginctlAnswers = {},
): string {
	fs.mkdirSync(dir, { recursive: true });
	const bin = path.join(dir, "loginctl");
	fs.writeFileSync(bin, buildScript(path.join(dir, "calls"), answers), {
		mode: 0o755,
	});
	return bin;
}
