export const buildBasisLine = (basis: string): string =>
	`**Gate basis:** ${basis}`;

export const buildGateLines = ({
	condition,
	check,
	abandonIf,
	basis,
}: {
	condition: string;
	check: string;
	abandonIf: string;
	basis: string;
}): string[] => [
	`**Gated on:** ${condition} — check: \`${check}\` — abandon if: ${abandonIf}`,
	buildBasisLine(basis),
];
