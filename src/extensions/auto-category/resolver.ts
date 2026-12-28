import type { CategoryInput } from "../../core/extension.ts";
import { parseLines, pattern } from "../rules.ts";

export const DEFAULT_CATEGORY_SCRIPT = `# 默认自动分类脚本（自上而下命中首条即生效，# 为注释）
category = "3D Props"                => 3D Props
category = "3D Models (Other)"       => Other
category = ""                        => Other
category = "3D Environments / World" => Environments & World
*                                    => {category_no_3d}`;

export const VRCHAT_DETAILED_CATEGORY_SCRIPT = `# VRChat 细分分类脚本（自上而下命中首条即生效，未命中回退默认分类）
text has [nade, nadenade, headpat, head pat, petting, patting, stroking, なで, ナデ, 撫で, 撫でられ, 頭撫で, よしよし, 摸头, 抚摸] => Function/Nade
category != "3D Clothing" && adult = true => Function/JUST
category ~ "Texture" && text has [makeup, make up, eyeshadow, eyeliner, lipstick, lip gloss, blush, cheek, cosmetic*, face paint, mascara, メイク, 化粧, アイシャドウ, アイライン, アイライナー, リップ, チーク, フェイスペイント, 妆容, 化妆, 眼妆, 腮红, 口红] => Texture/Makeup
category ~ "Texture" && text has [skin, body texture, face texture, skin texture, complexion, freckles, tanline, tan line, sunburn, skintone, skin tone, 肌, スキン, 日焼け, ボディテクスチャ, 顔テクスチャ, そばかす, 皮肤, 肤色, 晒痕] => Texture/Skin
category ~ "Motion" && text has [face tracking, facial tracking, eye tracking, vrcft, arkit, sranipal, ft, フェイストラッキング, フェイシャル, 顔トラ, アイトラ, 表情トラッキング, 面捕, 面部追踪, 眼追] => Motion & Animation/FaceTracking
category = "3D Clothing" && text has [evilfall, evil fall, エビルフォール, イビルフォール] => Clothing/EvilFall
category = "3D Clothing" && adult = true => Clothing/Echi
category = "3D Clothing" && text has [qipao, cheongsam, china*, chinese, hanfu, kungfu, kung fu, jiangshi, チャイナ, 中華, 漢服, 旗袍, キョンシー, カンフー, 中式, 国风] => Clothing/China
category = "3D Clothing" && text has [cyber*, techwear, tech wear, sci-fi, scifi, futuristic, mecha*, android, cyborg, サイバー, テックウェア, テック系, 近未来, メカ, アンドロイド, サイボーグ, 電脳, 赛博, 机能风, 未来风, 科幻] => Clothing/Cyber
category = "3D Clothing" && text has [swimsuit*, swimwear, swim wear, bikini*, microbikini, monokini, tankini, sukumizu, rashguard, rash guard, beachwear, beach wear, slingshot, 水着, ビキニ, 競泳, スク水, 旧スク, 新スク, ラッシュガード, スイムウェア, スイムスーツ, モノキニ, パレオ, 泳装, 泳衣, 比基尼, 死库水] => Clothing/Swimsuit
category = "3D Clothing" && text has [kimono*, yukata, hakama, furisode, haori, jinbei, miko, shrine maiden, wafuku, oiran, 着物, 和服, 和装, 和風, 浴衣, 袴, 振袖, 羽織, 甚平, 巫女, 花魁, 晴れ着, 法被, 作務衣, 大正ロマン, 大正浪漫, 打掛, 羽织, 巫女服, 和风] => Clothing/Kimono

# 回退默认分类
${DEFAULT_CATEGORY_SCRIPT.slice(DEFAULT_CATEGORY_SCRIPT.indexOf("\n") + 1)}`;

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
  text: (input: CategoryInput) => [input.name, ...input.tags],
  all: (input: CategoryInput) => [input.name, ...input.tags, input.author],
  url: (input: CategoryInput) => [input.url],
  adult: (input: CategoryInput) => [String(input.is_adult)],
};

// Keep the information emoji intact while normalizing width, kana and styled letters.
export function normalizeCategoryText(value: string) {
  return value.split("ℹ️").map(part => part.normalize("NFKC")).join("ℹ️").replace(/\s+/gu, " ").trim();
}

function readQuoted(source: string): [string, string] {
  const quoted = /^(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')/.exec(source);
  if (!quoted) throw Error("引号未闭合");
  return [(quoted[1] ?? quoted[2]).replace(/\\(["'\\])/g, "$1"), source.slice(quoted[0].length).trimStart()];
}

type Match = (value: string) => boolean;
function keyword(raw: string): Match {
  const word = normalizeCategoryText(raw).toLowerCase();
  if (!word || word === "*") throw Error("关键词不能为空");
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(word)) {
    return value => value.includes(word);
  }
  const prefix = word.endsWith("*");
  const parts = (prefix ? word.slice(0, -1).trimEnd() : word).split(" ");
  const body = parts.map(part => part.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&")).join("[\\s_-]*");
  const re = new RegExp("(?<![a-z])" + body + (prefix ? "" : "(?![a-z])"));
  return value => re.test(value);
}

function keywordList(source: string): [Match, string] {
  if (!source.startsWith("[")) throw Error("has 后请使用 [关键词, 关键词]");
  const tests: Match[] = [];
  let rest = source.slice(1).trimStart();
  while (true) {
    let word: string;
    if (/^["']/.test(rest)) [word, rest] = readQuoted(rest);
    else {
      const end = rest.search(/[,\]]/);
      if (end < 0) throw Error("关键词列表缺少 ]");
      word = rest.slice(0, end);
      rest = rest.slice(end);
    }
    tests.push(keyword(word));
    if (rest.startsWith("]")) break;
    if (!rest.startsWith(",")) throw Error("关键词之间请用逗号分隔，列表以 ] 结束");
    rest = rest.slice(1).trimStart();
  }
  return [actual => {
    const lower = actual.toLowerCase();
    return tests.some(test => test(lower));
  }, rest.slice(1).trimStart()];
}

// Consume quoted values, lists and regexes before looking for && or =>.
function condition(source: string): [Condition, string] {
  const key = /^(\w+)\s*/.exec(source)?.[1];
  if (!key || !Object.hasOwn(fields, key)) throw Error("未知条件字段，请使用 category、name、author、tag、text、all、url 或 adult");
  const field = fields[key as keyof typeof fields];
  let rest = source.slice(key.length).trimStart();
  const negative = rest.startsWith("!");
  if (negative) rest = rest.slice(1);
  const result = (test: Match, tail: string): [Condition, string] =>
    [input => field(input).some(test) !== negative, tail];
  if (rest.startsWith("has")) {
    const [test, tail] = keywordList(rest.slice(3).trimStart());
    return result(test, tail);
  }
  const op = rest[0];
  if (rest.startsWith("=>") || rest.startsWith("==")) throw Error("请检查条件运算符和值");
  if (op === "/") {
    const regex = /^\/((?:\\.|[^\\/])*)\/([a-z]*)/i.exec(rest);
    if (!regex) throw Error("正则未闭合，内部斜杠请用 \\/ 转义");
    const re = pattern(regex[1], regex[2]);
    return result(value => re.test(value), rest.slice(regex[0].length).trimStart());
  }
  if (op !== "=" && op !== "~") throw Error("字段后需使用 =、~、/正则/iu、has [...] 或对应的否定形式");
  rest = rest.slice(1).trimStart();
  let value: string;
  if (/^["']/.test(rest)) [value, rest] = readQuoted(rest);
  else {
    const end = rest.search(/&&|=>/);
    if (end < 0 || !rest.slice(0, end).trim()) throw Error('请填写条件值，空字符串请用 ""，并用 => 指定目标');
    value = rest.slice(0, end).trim();
    rest = rest.slice(end);
  }
  const expected = (["category", "url", "adult"].includes(key) ? value : normalizeCategoryText(value)).toLowerCase();
  if (key === "adult" && !["true", "false"].includes(expected)) throw Error("adult 仅支持 true 或 false");
  return result(actual => op === "="
    ? actual.toLowerCase() === expected : actual.toLowerCase().includes(expected), rest);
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
  const normalizedInput = {
    ...input, name: normalizeCategoryText(input.name), author: normalizeCategoryText(input.author),
    tags: input.tags.map(normalizeCategoryText),
  };
  const rule = rules.find(rule => rule.conditions.every(test => test(normalizedInput)));
  if (!rule) return;
  const path = targetPath(rule.target, input.booth_category);
  if (!path) return;
  const normalized = path.toLowerCase();
  return input.paths.find(existing => existing.toLowerCase() === normalized) ?? path;
}
