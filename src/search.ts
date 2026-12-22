// Matching what was typed against messages, and marking where it matched.

/** Lower case, without accents or curly quotes, so that typing needn't be exact. */
export const fold = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .toLowerCase()
    .replace(/ς/g, "σ");

/** Where the words are in the text, as [start, end] pairs, in order and not overlapping. */
function ranges(text: string, words: string[]): [number, number][] {
  // Folding can change lengths, so remember which character of the text each folded one came from.
  let folded = "";
  const from: number[] = [];
  let i = 0;
  for (const char of text) {
    const small = fold(char);
    for (let k = 0; k < small.length; k++) from.push(i);
    folded += small;
    i += char.length;
  }

  const found: [number, number][] = [];
  for (const word of words.map(fold).filter(Boolean)) {
    for (let at = folded.indexOf(word); at >= 0; at = folded.indexOf(word, at + word.length)) {
      const last = from[at + word.length - 1];
      let end = last + String.fromCodePoint(text.codePointAt(last)!).length;
      // An accent written as a character of its own belongs to the letter before it.
      while (end < text.length && !fold(text[end])) end++;
      found.push([from[at], end]);
    }
  }
  found.sort((a, b) => a[0] - b[0]);
  return found.reduce<[number, number][]>((all, [start, end]) => {
    const prev = all.at(-1);
    if (prev && start <= prev[1]) prev[1] = Math.max(prev[1], end);
    else all.push([start, end]);
    return all;
  }, []);
}

/** The part of a message around its first matching word, cut into pieces so the matches can be marked. */
export function excerpt(text: string, words: string[]): { text: string; hit: boolean }[] {
  const flat = text.replace(/\s+/g, " ").trim();
  const marks = ranges(flat, words);
  const first = marks[0]?.[0] ?? 0;
  const start = first > 60 ? first - 40 : 0;
  const end = Math.min(start + 160, flat.length);

  const parts: { text: string; hit: boolean }[] = [];
  let at = start;
  for (const [from, to] of marks) {
    if (to <= at || from >= end) continue;
    parts.push({ text: flat.slice(at, Math.max(from, at)), hit: false });
    parts.push({ text: flat.slice(Math.max(from, at), Math.min(to, end)), hit: true });
    at = Math.min(to, end);
  }
  parts.push({ text: flat.slice(at, end), hit: false });
  if (start) parts.unshift({ text: "…", hit: false });
  if (end < flat.length) parts.push({ text: "…", hit: false });
  // Neighbouring plain pieces read as one.
  return parts
    .filter((part) => part.text)
    .reduce<typeof parts>((all, part) => {
      const prev = all.at(-1);
      if (prev && !prev.hit && !part.hit) prev.text += part.text;
      else all.push(part);
      return all;
    }, []);
}
