export function trimEndRun(s: string, chars: string): string {
	let end = s.length;
	while (end > 0 && chars.includes(s.charAt(end - 1))) end--;
	return s.slice(0, end);
}

export function trimStartRun(s: string, chars: string): string {
	let start = 0;
	while (start < s.length && chars.includes(s.charAt(start))) start++;
	return s.slice(start);
}

export const trimRun = (s: string, chars: string): string =>
	trimStartRun(trimEndRun(s, chars), chars);

export const endRun = (s: string, chars: string): string =>
	s.slice(trimEndRun(s, chars).length);
