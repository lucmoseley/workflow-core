/* #5805 */
import { writeFakeBin } from "./fake-bin.ts";
import { shellQuote } from "./sh-quote.mts";

const GUID = "C88DB430-8AC3-0EFB-3914-4EB14B6C6330";
const IDENTITY = `1: kd> !lmi nt
@@lmi
             CODEVIEW    25, 4ff7c,   4f77c RSDS - GUID: {${GUID}}
               Age: 1, Pdb: ntkrnlmp.pdb
@@end
`;
export const PDB = "ntkrnlmp.pdb";
export const UNOPENED = "The system cannot find the file specified.";
export const PDB_KEY = `${GUID.replace(/-/g, "")}1`;

// #7599
const LAYOUT_TYPES = `@@size
unsigned int64 0x30
@@top
   +0x000 u1               : _MIPFNFLINK
   +0x008 PteAddress       : Ptr64 _MMPTE
   +0x010 OriginalPte      : _MMPTE
   +0x018 u2               : _MIPFNBLINK
   +0x020 u3               : <unnamed-tag>
   +0x024 u5               : _MI_PFN_FLAGS5
   +0x028 u4               : _MI_PFN_FLAGS4
@@u1
   +0x000 u1  :
      +0x000 Flink : Pos 0, 36 Bits
      +0x000 NodeFlinkLow : Pos 36, 28 Bits
@@u2
   +0x018 u2  :
      +0x000 Blink : Pos 0, 36 Bits
      +0x000 ShareCount : Pos 0, 62 Bits
@@e1
   +0x020 u3     :
      +0x002 e1     :
         +0x000 PageLocation : Pos 0, 3 Bits
         +0x000 WriteInProgress : Pos 3, 1 Bit
         +0x000 Modified : Pos 4, 1 Bit
         +0x000 ReadInProgress : Pos 5, 1 Bit
@@u4
   +0x028 u4  :
      +0x000 PteFrame : Pos 0, 36 Bits
      +0x000 ResidentPage : Pos 36, 1 Bit
      +0x000 ResidentPageContainsBadPages : Pos 37, 1 Bit
      +0x000 Unused1 : Pos 38, 1 Bit
      +0x000 Partition : Pos 39, 10 Bits
      +0x000 FileOnly : Pos 49, 1 Bit
      +0x000 PfnExists : Pos 50, 1 Bit
      +0x000 PageIdentity : Pos 51, 3 Bits
      +0x000 PrototypePte : Pos 54, 1 Bit
      +0x000 EntireField : Uint8B
@@pte
   +0x000 Valid           : Pos 0, 1 Bit
   +0x000 NotLargePage    : Pos 1, 1 Bit
   +0x000 PageFrameNumber : Pos 12, 36 Bits
@@ptebase
Evaluate expression: -1649267441664 = fffffe80\`00000000
`;

const word = (n: number) => {
	const s = n.toString(16).padStart(16, "0");
	return `${s.slice(0, 8)}\`${s.slice(8)}`;
};

export const layoutOutput = (runs: [number, number][]) => `@@db
Evaluate expression: -24739011624960 = ffffe980\`00000000
${LAYOUT_TYPES}@@nruns
ffffc883\`1dab4600  ${runs.length.toString(16).padStart(8, "0")}
@@runs
${runs.map(([base, count], i) => `ffffc883\`1dab${(0x46_10 + i * 16).toString(16)}  ${word(base)} ${word(count)}`).join("\n")}
@@end
`;

const LAYOUT = layoutOutput([[0x1_00, 0x10]]);

const READ = `head -c $((16#\${len#L?0x})) /dev/zero >"$file"`;
const UNREAD = `: >"$file"`;

export function writeCdb(
	dir: string,
	{ exit = 0, reads = true }: { exit?: number; reads?: boolean },
): string {
	return writeFakeBin(
		dir,
		"cdb",
		`cf="" z=""
while [ $# -gt 0 ]; do case "$1" in -cf) cf="$2";; -z) z="$2";; esac; shift; done
[ ${exit} = 0 ] || { printf 'Could not open dump file [%s], Win32 error 0n2\\n%s\\n' "$z" ${shellQuote(UNOPENED)}; exit ${exit}; }
if grep -q '!lmi' "$cf"; then printf '%s' ${shellQuote(IDENTITY)}
elif grep -q '@@db' "$cf"; then printf '%s' ${shellQuote(LAYOUT)}
else
  while read -r cmd file _ len; do
    if [ "$cmd" = .writemem ]; then ${reads ? READ : UNREAD}; fi
  done < <(tr -d '\\r' <"$cf")
fi`,
	);
}
