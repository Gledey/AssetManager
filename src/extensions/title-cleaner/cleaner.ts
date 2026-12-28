import { parseLines, pattern } from "../rules.ts";

export type TitleToken =
  | { kind: "word"; text: string }
  | { kind: "bracket"; open: string; close: string; tokens: TitleToken[] };

const pairs = new Map(Array.from("「『【（([〔《〈〖｛{", (open, i) => [open, "」』】）)]〕》〉〗｝}"[i]]));
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ーｰ々〆゙゚]/u;
const letterOrNumber = /[\p{L}\p{N}]/u;
const latin = /\p{Script=Latin}/u;
const latinWord = /\p{Script=Latin}{2,}/u;
const styledAlphanumeric = /[\u{1D400}-\u{1D7FF}\u2100-\u214F\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A]/u;

export function tokenizeTitle(raw: string): TitleToken[] {
  const rawChars = Array.from(raw);
  // Fold only single ASCII letters and digits. Keep punctuation and emoji intact.
  const chars = rawChars.map((char, i) => {
    if (!styledAlphanumeric.test(char) || (char === "\u2139" && rawChars[i + 1] === "\uFE0F")) return char;
    const normalized = char.normalize("NFKC");
    return /^[A-Za-z0-9]$/.test(normalized) ? normalized : char;
  });
  const root: TitleToken[] = [];
  const stack: { open: string; parent: TitleToken[] }[] = [];
  let tokens = root;
  let word = "";
  let isCjk = false;
  function flush() {
    if (word) tokens.push({ kind: "word", text: word });
    word = "";
  }
  for (const [i, char] of chars.entries()) {
    const nextCjk = cjk.test(char);
    if (nextCjk || letterOrNumber.test(char)) {
      if (word && isCjk !== nextCjk) flush();
      word += char;
      isCjk = nextCjk;
      continue;
    }
    if (word && /\p{Mn}/u.test(char) && !/[\uFE0E\uFE0F]/.test(char)) {
      word += char;
      continue;
    }
    // Never join two language runs through a hyphen or a promotion marker.
    if (/[-'’.&+＋%％]/.test(char)) {
      const left = chars[i - 1] ?? "", right = chars[i + 1] ?? "";
      const before = letterOrNumber.test(left) && !cjk.test(left);
      const after = letterOrNumber.test(right) && !cjk.test(right);
      if (/[%％]/.test(char) ? before || after : before && after) {
        if (word && isCjk) flush();
        word += char === "＋" ? "+" : char;
        isCjk = false;
        continue;
      }
    }
    flush();
    if (pairs.has(char)) {
      stack.push({ open: char, parent: tokens });
      tokens = [];
    } else if (stack.length && pairs.get(stack.at(-1)!.open) === char) {
      const { open, parent } = stack.pop()!;
      parent.push({ kind: "bracket", open, close: char, tokens });
      tokens = parent;
    }
  }
  flush();
  // Any still-open frames are plain separators. Keep their contents in order.
  if (!stack.length) return tokens;
  return stack.flatMap(frame => frame.parent).concat(tokens);
}

export const DEFAULT_TITLE_SCRIPT = `# 默认标题净化脚本（# 为注释）
drop non-latin
drop contains:%off
drop contains:％off
drop exact:sale
drop exact:off
drop bracket:exact:new
drop bracket:exact:free`;

export interface TitleRule {
  bracket: boolean;
  drop: (text: string) => boolean;
}

export function parseTitleScript(text: string): TitleRule[] {
  return parseLines(text, line => {
    const match = /^drop\s+(bracket:)?(.+)$/.exec(line);
    if (!match) throw Error("请使用 drop 加匹配规则");
    const bracket = !!match[1], spec = match[2].trim();
    if (!bracket && spec === "non-latin") return { bracket, drop: word => !latin.test(word) };
    const literal = /^(exact|contains):(.+)$/.exec(spec);
    if (literal) {
      const value = literal[2].trim().toLowerCase();
      return { bracket, drop: word => literal[1] === "exact"
        ? word.toLowerCase() === value : word.toLowerCase().includes(value) };
    }
    const regex = /^\/(.+)\/([^/]*)$/.exec(spec);
    if (!regex) throw Error("请使用 non-latin、exact:文本、contains:文本 或 /正则/iu");
    const re = pattern(regex[1], regex[2]);
    return { bracket, drop: word => re.test(word) };
  });
}

const defaults = parseTitleScript(DEFAULT_TITLE_SCRIPT);

// Evaluate nested groups from the inside out, retaining the body for the fallback.
function render(tokens: TitleToken[], rules: TitleRule[]) {
  const parts: string[] = [];
  let hasBody = false;
  for (const token of tokens) {
    if (token.kind === "word") {
      if (rules.some(rule => !rule.bracket && rule.drop(token.text))) continue;
      parts.push(token.text);
      hasBody = true;
    } else {
      const inner = render(token.tokens, rules).text;
      if (inner && !rules.some(rule => rule.bracket && rule.drop(inner))) parts.push(token.open + inner + token.close);
    }
  }
  return { text: parts.join(" "), hasBody };
}

export function applyTitleRules(tokens: TitleToken[], rules: TitleRule[] = defaults): string {
  return render(tokens, rules).text;
}

export function cleanCardTitle(raw: string, rules: TitleRule[] = defaults): string {
  const { text, hasBody } = render(tokenizeTitle(raw), rules);
  return !latinWord.test(text) || (!hasBody && cjk.test(raw)) ? raw.trim() : text;
}
