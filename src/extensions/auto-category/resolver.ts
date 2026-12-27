import type { CategoryInput } from "../../core/extension.ts";
import { parseLines, pattern } from "../rules.ts";

export const DEFAULT_CATEGORY_SCRIPT = `# 默认自动分类脚本（自上而下命中首条即生效，# 为注释）
category = "3D Props"                => 3D Props
category = "3D Models (Other)"       => Other
category = ""                        => Other
category = "3D Environments / World" => Environments & World
*                                    => {category_no_3d}`;

type Condition = (input: CategoryInput) => boolean;
export interface CategoryRule {
  conditions: Condition[];
  target: string;
}

const fields = {
  category: (input: CategoryInput) => [input.booth_category.trim()],
  name: (input: CategoryInput) => [input.name],
  author: (input: CategoryInput) => [input.author],
  tag: (input: CategoryInput) => input.tags,
  url: (input: CategoryInput) => [input.url],
  adult: (input: CategoryInput) => [String(input.is_adult)],
};

// Consume a literal or a regex before looking for && or => inside the remaining line.
function condition(source: string): [Condition, string] {
  const key = /^(\w+)\s*/.exec(source);
  if (!key || !Object.hasOwn(fields, key[1])) throw Error("未知条件字段，请使用 category、name、author、tag、url 或 adult");
  const field = fields[key[1] as keyof typeof fields];
  let rest = source.slice(key[0].length);
  const op = rest[0];
  if (rest.startsWith("=>") || rest.startsWith("==")) throw Error("请检查条件运算符和值");
  if (op === "=" || op === "~") rest = rest.slice(1).trimStart();
  else if (op !== "/") throw Error("字段后需使用 =、~ 或 /正则/iu");
  if (rest.startsWith("/")) {
    const regex = /^\/((?:\\.|[^\\/])*)\/([a-z]*)/i.exec(rest);
    if (!regex) throw Error("正则未闭合，内部斜杠请用 \\/ 转义");
    const re = pattern(regex[1], regex[2]);
    return [input => field(input).some(value => re.test(value)), rest.slice(regex[0].length).trimStart()];
  }
  let value: string;
  if (/^["']/.test(rest)) {
    const quoted = /^(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')/.exec(rest);
    if (!quoted) throw Error("引号未闭合");
    value = (quoted[1] ?? quoted[2]).replace(/\\(["'\\])/g, "$1");
    rest = rest.slice(quoted[0].length).trimStart();
  } else {
    const end = rest.search(/&&|=>/);
    if (end < 0 || !rest.slice(0, end).trim()) throw Error('请填写条件值，空字符串请用 ""，并用 => 指定目标');
    value = rest.slice(0, end).trim();
    rest = rest.slice(end);
  }
  const expected = value.toLowerCase();
  if (key[1] === "adult" && !["true", "false"].includes(expected)) throw Error("adult 仅支持 true 或 false");
  return [input => field(input).some(actual => op === "="
    ? actual.toLowerCase() === expected : actual.toLowerCase().includes(expected)), rest];
}

const reserved = /^(?:aux|con|nul|prn|conin\$|conout\$|(?:com|lpt)[0-9¹²³])$/i;
const ignored = /^(\.git|thumbs\.db|desktop\.ini|\$recycle\.bin|system volume information|_meta\.toml)$/i;

function cleanPart(part: string): string | undefined {
  const name = part.replace(/[\p{Cc}<>:"/\\|?*]/gu, "_").trim().replace(/[. ]+$/, "");
  if (!name || name.length > 255 || ignored.test(name) || reserved.test(name.split(".")[0].trimEnd())) return;
  return name;
}

function targetPath(template: string, raw: string) {
  const parts: string[] = [];
  for (const segment of template.split("/")) {
    const expanded = segment.replace(/\{category(_no_3d)?\}/g, (_, strip) => {
      const value = strip ? raw.trim().replace(/^3D /, "") : raw.trim();
      return cleanPart(value.split("/").map(s => s.trim()).join(" & ")) ?? "Other";
    });
    const part = cleanPart(expanded);
    if (!part) return;
    parts.push(part);
  }
  return parts.join("/");
}

export function parseCategoryScript(text: string): CategoryRule[] {
  return parseLines(text, line => {
    const conditions: Condition[] = [];
    let rest = line;
    if (rest.startsWith("*")) rest = rest.slice(1).trimStart();
    else {
      while (true) {
        const [test, tail] = condition(rest);
        conditions.push(test);
        rest = tail;
        if (!rest.startsWith("&&")) break;
        rest = rest.slice(2).trimStart();
      }
    }
    if (!rest.startsWith("=>")) throw Error("请用 && 连接条件，用 => 指定目标分类");
    let target = rest.slice(2).trim();
    if (/^["']/.test(target)) {
      if (target.length < 2 || target.at(-1) !== target[0]) throw Error("目标分类引号未闭合");
      target = target.slice(1, -1);
    }
    if (/[{}]/.test(target.replace(/\{category(_no_3d)?\}/g, ""))) throw Error("不支持的分类占位符");
    if (/=>|^[a-z]:[\\/]|^\\/i.test(target) || !targetPath(target, "Example")) {
      throw Error("请使用有效的相对分类路径，不能包含空段、点目录或保留名称");
    }
    return { conditions, target };
  });
}

const defaults = parseCategoryScript(DEFAULT_CATEGORY_SCRIPT);

export function resolveCategory(input: CategoryInput, rules: CategoryRule[] = defaults): string | undefined {
  const rule = rules.find(rule => rule.conditions.every(test => test(input)));
  if (!rule) return;
  const path = targetPath(rule.target, input.booth_category);
  if (!path) return;
  const normalized = path.toLowerCase();
  return input.paths.find(existing => existing.toLowerCase() === normalized) ?? path;
}
