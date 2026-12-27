// Alternate spellings are candidate-only evidence, never an automatic match.
const sounds = new Map<string, string>();
for (const row of [
  "あいうえお a i u e o", "かきくけこ ka ki ku ke ko", "さしすせそ sa shi su se so",
  "たちつてと ta chi tsu te to", "なにぬねの na ni nu ne no", "はひふへほ ha hi fu he ho",
  "まみむめも ma mi mu me mo", "やゆよ ya yu yo", "らりるれろ ra ri ru re ro",
  "わをん wa wo n", "がぎぐげご ga gi gu ge go", "ざじずぜぞ za ji zu ze zo",
  "だぢづでど da ji zu de do", "ばびぶべぼ ba bi bu be bo", "ぱぴぷぺぽ pa pi pu pe po",
  "ぁぃぅぇぉゔ a i u e o vu",
]) {
  const [letters, ...values] = row.split(" ");
  [...letters].forEach((letter, i) => sounds.set(letter, values[i]));
}

const terms: Record<string, string> = {
  サンタ: "santa", ドレス: "dress", リボン: "ribbon", ジャケット: "jacket",
  スカート: "skirt", ピアス: "earring", イヤリング: "earring", ネックレス: "necklace",
  グラス: "glass", シェーダー: "shader", ハート: "heart", ヘア: "hair", ブーツ: "boots",
  ワンピース: "onepiece", カチューシャ: "headband", ソード: "sword", 帽子: "hat",
  眼鏡: "glasses", メガネ: "glasses", 羽根: "wing", 翼: "wing", 星: "star", 猫: "cat",
  雪: "snow", 髪: "hair", 耳: "ear", 靴: "shoes", 剣: "sword", 花: "flower",
};
const vocabulary = new RegExp(Object.keys(terms).join("|"), "gu");

function romanize(value: string) {
  const hira = value.replace(/[ァ-ヶ]/gu, c => String.fromCharCode(c.charCodeAt(0) - 96));
  let out = "", double = false;
  for (const c of hira) {
    if (c === "っ") { double = true; continue; }
    if (c === "ー") continue;
    if ("ゃゅょ".includes(c) && out.endsWith("i")) {
      out = out.slice(0, -1);
      out += (/(sh|ch|j)$/.test(out) ? "" : "y") + (c === "ゃ" ? "a" : c === "ゅ" ? "u" : "o");
      continue;
    }
    const sound = sounds.get(c) ?? c;
    out += (double ? sound[0] : "") + sound;
    double = false;
  }
  return out;
}

export function readings(key: string) {
  const plain = key.replace(/利用規約|修正版|の|(?:v?\d{2,})$/gu, "");
  const variants = new Set([plain]);
  if (/[ぁ-ヿ一-龯]/u.test(key)) {
    for (const value of [key, plain]) {
      variants.add(romanize(value));
      variants.add(romanize(value.replace(vocabulary, word => terms[word])));
    }
  }
  variants.delete(key);
  return [...variants];
}
