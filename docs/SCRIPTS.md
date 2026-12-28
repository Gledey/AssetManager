# 规则脚本编写指南

AssetManager 的 **卡片标题净化（`title-cleaner`）** 与 **自动分类识别（`auto-category`）** 均由纯文本规则脚本驱动（**不执行任意代码**），可在 **设置 → 标题净化 / 自动分类** 中直接选择、编辑、试运行并保存多份个人脚本。

---

## 一、脚本编辑器通用操作

两处脚本编辑器采用完全一致的操作方式：

- **选择脚本**：输入框上方下拉框列出内置预设与所有自定义脚本，切换后立即生效。
- **命名并保存**：编辑区校验通过后，点击「命名并保存」输入名称（1–40 个字符）即可保存为自定义脚本；输入已有的自定义脚本名将覆盖更新该脚本（不可与内置预设重名）。
- **删除脚本**：选中自定义脚本时，下拉框右侧会出现 `×` 删除按钮，点击弹出二次确认；删除当前脚本后自动回退到「默认脚本」。**内置预设不显示删除按钮，不可删除。**
- **拖放文本文件自动粘贴**：直接从资源管理器拖入 **1 个 UTF-8 编码的普通文本文件（最大 256 KB，如 `.txt`）** 到脚本输入框，松手自动替换草稿内容并实时校验预览；若拖入多个文件、文件夹、二进制文件、超大文件或非 UTF-8 文件，将弹出轻提示，不会破坏原草稿。
- **实时试运行与安全保护**：试运行区仅基于当前草稿和示例输入即时演算，**不发网络请求、不创建文件夹**；语法错误会精确标出行号并阻止保存，原有生效规则不受影响。
- **应用与恢复默认**：编辑完草稿后点击「应用」使其生效（在自定义脚本上应用会原地更新该脚本；在内置预设上修改后点「应用」会保存为未命名生效覆盖，不破坏原内置预设）。「恢复默认」会先将默认脚本载入草稿，确认后再点「应用」。

### 通用语法约定
- **按行解析**：每行 1 条规则，空行与以 `#` 开头的整行注释会被忽略。
- **正则表达式**：书写格式为 `/表达式/标志`，为安全起见标志**仅支持 `i`（忽略大小写）与 `u`（Unicode）**；表达式内如需字面斜杠请写作 `\/`。

---

## 二、卡片标题净化脚本（`title-cleaner`）

开启「卡片标题净化」后，仅优化卡片视图中显示的资源标题；**备注名（若开启优先显示备注）、详情页与磁盘文件夹名称均不受影响**。

### 1. 分词与预处理机制（脚本运行前自动执行）
1. **花体与全角英数规范化**：自动将 Unicode 数学花体/装饰字母与数字（如 `𝓑𝓘𝓣𝓔 𝓜𝓔`、`𝐁𝐨𝐥𝐝`、`ℬℐℳℛ`）以及全角英数（如 `ＶＲＣｈａｔ`、`５０`）转为标准 ASCII，不破坏全角括号 `（）`/`【】`、罗马数字 `Ⅰ` 与信息符号 `ℹ️`。
2. **成对括号递归分组**：支持 12 种成对括号 `「」 『』 【】 （） () [] 〔〕 《》 〈〉 〖〗 ｛｝ {}` 递归嵌套分词；未闭合的孤立括号仅作分隔符，不会吞掉后续正文。
3. **自动分词与受保护词内连接符**：
   - 空白、Emoji、普通符号，以及中日韩文字与拉丁字母/数字交界处自动分词（如 `メイド服MaidDress` → `メイド服` + `MaidDress`）。
   - 词内两侧紧邻非中日韩字母/数字时，保留 `-`、`'`、`’`、`.`、`&`、`+`（全角 `＋` 自动转为 `+`），例如 `Sci-Fi`、`Witch's`、`v1.2`、`R&B`、`Face+Body+Eye`、`𝓕𝓪𝓬𝓮+𝓑𝓸𝓭𝔂` 均作为完整词保留；`%`/`％` 只要任一侧紧邻非中日韩字母/数字即保留（如 `50%OFF`、`%OFF`）。
   - 位于词首/词尾或紧邻中日韩文字的孤立连接符会自动剥离（如 `日+Luna+韓` → `Luna`，`【18+】Luna` → `Luna`）。

### 2. 规则格式

每条规则均以 `drop` 开头，按词或按整组括号内容过滤，**命中任意一条规则即删除该项**：

| 语法 | 含义 | 示例 |
| :--- | :--- | :--- |
| `drop non-latin` | 删除不含任何拉丁字母的词（如纯中日韩词、纯数字） | `drop non-latin` |
| `drop exact:<文本>` | 删除与 `<文本>` 完全一致的词（忽略大小写） | `drop exact:sale` |
| `drop contains:<文本>` | 删除包含 `<文本>` 片段的词（忽略大小写） | `drop contains:%off` |
| `drop /<正则>/<标志>` | 删除命中正则表达式的词（标志仅限 `i`、`u`） | `drop /^(beta\|test)$/iu` |
| `drop bracket:exact:<文本>` | 清洗括号内部后，若整组括号内容与 `<文本>` 完全一致则连括号一起删除 | `drop bracket:exact:new` |
| `drop bracket:contains:<文本>` | 清洗括号内部后，若整组括号内容包含 `<文本>` 则连括号一起删除 | `drop bracket:contains:free` |
| `drop bracket:/<正则>/<标志>` | 清洗括号内部后，若整组括号内容命中正则则连括号一起删除 | `drop bracket:/^vrchat$/i` |

> **原名回退保护**：若全部规则执行后结果中**不包含至少 2 个连续拉丁字母**，或**原文含中日韩文字但清洗后只剩下括号内容**，将自动回退显示原始标题，避免出现空白或无意义碎片。

### 3. 内置「默认脚本」

```text
# 默认标题净化脚本（# 为注释）
drop non-latin
drop contains:%off
drop contains:％off
drop exact:sale
drop exact:off
drop bracket:exact:new
drop bracket:exact:free
```

### 4. 自定义示例

```text
# 保留默认过滤，并额外过滤常见活动词、版本号与指定括号标记
drop non-latin
drop contains:%off
drop contains:％off
drop exact:sale
drop exact:off
drop exact:promo
drop contains:discount
drop /^v?\d+(\.\d+)+$/i
drop bracket:exact:new
drop bracket:exact:free
drop bracket:/^(limited|bonus|vrchat)$/i
```

---

## 三、自动分类识别脚本（`auto-category`）

导入或批量纳管 BOOTH 商品时，自动分类引擎会**自上而下依次匹配脚本中的规则，命中第一条即采用该目标分类**。若没有任何规则命中则沿用当前分类；用户手动选择的分类始终优先。

### 1. 基本格式

```text
条件1 && 条件2 => 目标分类路径
* => 兜底目标分类路径
```

- 同一行可用 `&&` 连接多个条件（需全部满足）；
- `*` 表示无条件命中，通常写在脚本末尾作为默认兜底；
- 含空格、引号、`&&`、`=>` 的条件值或含首尾空格的目标路径可用单引号 `'...'` 或双引号 `"..."` 包裹，引号内支持 `\"`、`\'`、`\\` 转义；空字符串写作 `""`。

### 2. 可用字段

匹配前，引擎会自动对 `name`、`tag`、`author` 执行**文本归一化**（保留 `ℹ️` 的 `NFKC` + 花体英数折叠 + 多余空白压缩），使全角英文（`Ｃｙｂｅｒ`）、花体英文（`𝑬𝒗𝒊𝒍𝑭𝒂𝒍𝒍`）、半角片假名（`ﾒｲｸ`）自动等价于标准文本。

| 字段 | 匹配内容 | 说明 |
| :--- | :--- | :--- |
| `category` | BOOTH 原始分类名（如 `3D Clothing`、`3D Textures`、`3D Motion & Animation`） | 保留原串，不归一化 |
| `name` | 商品标题 | 归一化后匹配 |
| `tag` | 商品标签列表中的**任一标签** | 归一化后匹配 |
| `author` | 作者 / 店铺名 | 归一化后匹配 |
| `text` | **商品标题或任一标签**（等价于同时查 `name` 与 `tag`） | 推荐用于关键词分类 |
| `all` | **商品标题、任一标签或作者名** | 适合按品牌/店铺联合归类 |
| `url` | 商品链接 | 保留原串 |
| `adult` | 是否 R-18 成人向（仅支持 `true` 或 `false`） | 布尔标记 |

### 3. 可用运算符

| 正向运算符 | 否定运算符 | 含义 | 示例 |
| :--- | :--- | :--- | :--- |
| `=` | `!=` | 精确匹配（忽略大小写） | `category = "3D Clothing"` / `category != "3D Clothing"` |
| `~` | `!~` | 子串包含（忽略大小写） | `category ~ "Texture"` / `name !~ "demo"` |
| `/正则/iu` | `!/正则/iu` | 正则表达式匹配（标志仅限 `i`、`u`） | `name /^luna/i` / `tag !/test/i` |
| `has [...]` | `!has [...]` | **中/日/英智能关键词列表匹配**（见下节） | `text has [face tracking, cyber*, 水着]` |

> 对于多值字段（`tag`、`text`、`all`），正向运算表示「**至少一项命中**」，否定运算（`!=`、`!~`、`!/.../`、`!has`）表示「**全部项均未命中**」。

### 4. `has [...]` 中 / 日 / 英关键词列表规则

方括号内用英文逗号 `,` 分隔多个关键词（关键词本身若含逗号或引号，可用 `"..."` 包裹）：

- **纯英文 / 拉丁关键词**：
  - 自动施加**非拉丁字母边界**（`(?<![a-z])` 与 `(?![a-z])`），避免短词误伤：例如 `nade` 不会误中 `grenade`/`serenade`，`skin` 不会误中 `skinny`，`ft` 不会误中 `left`/`soft`。
  - 词间空格自动宽松匹配空格、连字符、下划线或紧连：例如写 `face tracking` 会同时命中 `Face Tracking`、`FaceTracking`、`Face-Tracking`、`Face_Tracking`。
  - **前缀通配 `*`**：在词尾加 `*` 可放开右侧边界（仍保留左侧边界），例如 `china*` 可命中 `China`、`ChinaDress` 但绝不误中 `Machina`；`cyber*` 可命中 `Cyber`、`Cyberpunk`。
- **含中 / 日 / 韩字符的关键词**：
  - 自动按**子串包含**匹配（适配中日文无空格特性），例如 `水着` 可命中 `競泳水着`、`スクール水着`。

### 5. 目标分类路径与占位符

- 使用 `/` 分隔多级目录（如 `Clothing/Cyber`、`Motion & Animation/FaceTracking`）。
- 仅在真正导入提交时才按需创建不存在的目录；若库中已存在大小写不同但路径相同的目录（如库内已有 `clothing/cyber`），优先复用库内原有拼写。
- 可用占位符：
  - `{category}`：保留 BOOTH 原始分类名（分类名内部的 `/` 自动转为 ` & `）；
  - `{category_no_3d}`：先去掉开头的 `3D ` 前缀再转换（如 `3D Clothing` → `Clothing`）。
- 自动清洗 Windows 非法字符，拒绝空段、`..`、盘符及 Windows 保留设备名（如 `CON`、`NUL`）。

### 6. 内置预设脚本

`auto-category` 默认内置 2 份不可删除预设，用户可直接选用，也可在其基础上修改并点击「命名并保存」生成个人脚本：

#### ① 默认脚本（`默认脚本`）

```text
# 默认自动分类脚本（自上而下命中首条即生效，# 为注释）
category = "3D Props"                => 3D Props
category = "3D Models (Other)"       => Other
category = ""                        => Other
category = "3D Environments / World" => Environments & World
*                                    => {category_no_3d}
```

#### ② VRChat 细分分类（`VRChat 细分分类`）

按优先级依次细分功能道具、成人向、贴图、面捕与服装主题（`Clothing/EvilFall` 排在 `Clothing/Echi` 之前优先于 R-18），未命中时回退末尾默认分类：

```text
# VRChat 细分分类脚本（自上而下命中首条即生效，未命中回退默认分类）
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
category = "3D Props"                => 3D Props
category = "3D Models (Other)"       => Other
category = ""                        => Other
category = "3D Environments / World" => Environments & World
*                                    => {category_no_3d}
```

### 7. 自行定制技巧
- **调整优先级**：只需上下移动规则行即可改变优先级——越靠上的规则越先命中。
- **保留兜底**：自定义规则建议始终写在默认 5 行兜底规则之上，确保未命中任何主题的商品依然能按 BOOTH 分类合理落位。
- **按店铺归类**：使用 `author` 或 `all`，例如 `author ~ "MyFavoriteShop" => Favorites/{category_no_3d}`。
- **分享与备份**：可将写好的脚本保存为 `.txt` 文件备份或分享给他人，对方只需拖入脚本编辑框即可一键载入。
