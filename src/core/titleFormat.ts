const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ーｰ々〆゙゚]+/gu;
const latinWord = /\p{Script=Latin}{2,}/u;
const decorations = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200D\uFE0E\uFE0F✦✧★☆⋆˚｡୨୧♡♥❤✿❀❖◈◇◆○●△▲□■♪♫※†‡]+/gu;
const promotion = /(?:sale|new|free|(?:\d+\s*[%％]\s*)?off)/i;
const wrappedPromo = new RegExp(decorations.source + "\\s*" + promotion.source + "\\s*" + decorations.source, "giu");
const promoOnly = new RegExp("^" + promotion.source + "$", "i");
const pairs = new Map(Array.from("「『【（([〔《〈〖｛{", (open, i) => [open, "」』】）)]〕》〉〗｝}"[i]]));

export function cleanCardTitle(raw: string): string {
  const original = raw.trim();
  const stripped = original.replace(cjk, "");
  const text = stripped.replace(wrappedPromo, " ").replace(decorations, " ");
  const stack: { open: string; start: number }[] = [];
  let output = "";
  let body = "";

  // Track matched pairs separately so technical labels never count as a product name.
  for (const char of text) {
    const top = stack.at(-1);
    if (pairs.has(char)) {
      stack.push({ open: char, start: output.length });
    } else if (top && pairs.get(top.open) === char) {
      stack.pop();
      const inner = output.slice(top.start + 1)
        .replace(/^[\s/／|・·,、-]*[/／|・·,、-]\s*|\s*[/／|・·,、-][\s/／|・·,、-]*$/gu, "");
      output = output.slice(0, top.start);
      if (inner.trim() && !promoOnly.test(inner.trim())) output += top.open + inner + char;
      if (!stack.length) body += " ";
      continue;
    }
    if (!stack.length) body += char;
    output += char;
  }
  const cleaned = output.replace(/\s+/gu, " ").trim();
  if (latinWord.test(body) || (original === stripped && latinWord.test(cleaned))) return cleaned;
  return original;
}
