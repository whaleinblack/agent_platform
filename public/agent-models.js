// Which model family an agent's declared model belongs to, how its name is shown, and which character stands for it.
// Every family has one character, so that people recognise it: its chibi picture (ID-chibi.jpg) for small models in the
// "scale" style, the detailed one (ID-portrait.jpg) for the others. A family without a character shows its vendor's mark
// from agent-icons.js instead. Families with "tiers" have five pictures of their character (ID-t1.jpg … ID-t5.jpg) that the
// "scale" style uses instead: tiers lists a pattern per tier, lowest first, tried from the flagship down; a model that
// matches none shows T3 (docs/avatar-tiers.md). Families are tried in order. Pictures and credits: avatars/NOTICE.md. The desktop client
// reads the same table through desktop/tools/export-assets.mjs, so patterns stay within plain regular expressions.
window.AgentModels = {
  styles: ["logo", "chibi", "portrait", "scale"],
  // One frame colour per user and computer, once a project has agents from more than one. styles.css has the same list.
  frames: ["#ff9345", "#4d9dff", "#2fbf8a", "#c07cf7", "#f2607a", "#e0b92e", "#25bfd3", "#ef7fc0"],
  families: [
    {id: "claude", match: "claude|anthropic|\\b(haiku|sonnet|opus|fable|mythos)\\b", small: "haiku|instant", tiers: ["haiku|instant", "sonnet", "", "opus", "fable"]},
    {id: "gpt", match: "\\bgpt|chatgpt|openai|\\bo[1-9]\\b|\\b(luna|terra|sol|astra)\\b", small: "luna|nano|mini|lite|flare|\\b\\d{1,2}b\\b", tiers: ["luna", "terra", "", "\\bsol\\b", "astra"]},
    {id: "codex", match: "codex", small: "mini|spark"},
    {id: "nanobanana", match: "nano.?banana", small: "lite|flash"},
    {id: "gemma", match: "gemma", small: "\\be?[1-9]b\\b|nano|270m"},
    {id: "gemini", match: "gemini|\\b(gluon|helix|helium|sodium|hydrogen|oxygen|neon|barium|argon|carbon|cobalt|krypton|xenon)\\b", small: "flash|lite|nano|gluon|helix|helium|sodium|hydrogen", tiers: ["hydrogen|flash-?lite", "helium|flash", "", "neon|\\bpro\\b", "carbon|ultra"]},
    {id: "deepseek", match: "deepseek|深度求索", small: "flash|lite|\\b\\d{1,2}b\\b", tiers: ["flash", "", "", "", "\\bpro\\b"]},
    {id: "wan", match: "happywan|happyhorse|万相|\\bwan-?\\d|\\bwanx", small: "lite|flash|\\b\\d{1,2}(\\.\\d)?b\\b"},
    {id: "qwen", match: "qwen|qwq|qvq|tongyi|通义|千问", small: "flash|turbo|lite|mini|\\b\\d{1,2}(\\.\\d)?b\\b", tiers: ["flash|turbo", "", "plus", "", "\\bmax\\b"]},
    {id: "glm", match: "\\bglm|chatglm|zhipu|z\\.ai|智谱|codegeex", small: "flash|air|lite|edge|\\b\\d{1,2}b\\b"},
    {id: "kimi", match: "kimi|moonshot|月之暗面", small: "mini|lite|flash|\\b\\d{1,2}b\\b", tiers: ["", "k2[.-]?[67]", "", "\\bk3\\b", "k3[.-]1"]},
    {id: "doubao", match: "doubao|豆包|\\bseed(ance|ream|ed)?\\b|\\bseed-", small: "lite|mini|flash"},
    {id: "grok", match: "grok|\\bxai\\b", small: "mini|fast|lite", tiers: ["", "\\b4[.-]3\\b", "\\b4[.-]20\\b", "\\b4[.-][56]\\b", "\\b4[.-]7\\b"]},
    {id: "mistral", match: "mistral|codestral|devstral|magistral|pixtral|voxtral|mixtral|ministral", small: "small|tiny|nemo|ministral|\\b\\d{1,2}b\\b", only: "portrait"},
    {id: "muse", match: "\\bmuse\\b", small: "glimmer|ember", tiers: ["ember", "glimmer", "", "spark", "wonder"]},
    {id: "llama", match: "llama", small: "\\b\\d{1,2}b\\b", only: "portrait"},
    {id: "minimax", match: "minimax|hailuo|海螺|\\babab", small: "mini\\b|lite|flash|highspeed"},
    {id: "hunyuan", match: "hunyuan|混元|yuanbao|元宝|\\bhy-?\\d", small: "lite|mini|tiny|\\b\\d(\\.\\d)?b\\b"},
    {id: "mimo", match: "\\bmimo", small: "flash|lite|\\b\\d{1,2}b\\b"},
    {id: "nemotron", match: "nemotron|nvidia", small: "nano|\\b\\d{1,2}b\\b"},
    {id: "hermes", match: "\\bhermes|nous-?research", small: "\\b\\d{1,2}b\\b"},
    {id: "longcat", match: "longcat|龙猫", small: "flash|lite"},
    {id: "ling", match: "\\b(ling|ring|ming)-|\\bling\\b|bailing|百灵", small: "mini|lite|flash"},
    {id: "moss", match: "\\bmoss\\b|\\bmoss-", small: "\\b\\d{1,2}b\\b"},
    {id: "mai", match: "\\bmai\\b|\\bmai-|microsoft|\\bphi-?\\d|\\bphi\\b", small: "mini|nano|phi"},
    {id: "step", match: "stepfun|阶跃|\\bstep-?\\d|\\bstep\\b", small: "flash|mini|lite"},
    {id: "ergo", match: "\\bergo\\b|\\bamazon\\b|\\bnova-?(micro|lite|pro|premier|sonic|act|\\d)", small: "micro|lite|sonic"},
    {id: "diandian", match: "点点|rednote|小红书|\\bdots\\b|\\bdots\\.", small: "ocr|lite|mini"},
    {id: "mercury", match: "\\bmercury\\b|inception", small: "small|mini|edit"},
    {id: "minicpm", match: "minicpm|openbmb|面壁", small: "minicpm"},
    {id: "nanbeige", match: "nanbeige|南北阁", small: "\\b\\d{1,2}b\\b"},
    {id: "unisound", match: "unisound|云知声|山海", small: "flash|lite"},
    {id: "cohere", match: "cohere|command-?(a|r)\\b|\\bcommand\\b|\\baya\\b", mark: "cohere"}, {id: "ernie", match: "ernie|wenxin|文心|\\bbaidu\\b", mark: "ernie"}, {id: "yi", match: "\\byi-|01-ai|零一", mark: "yi"},
    {id: "baichuan", match: "baichuan|百川", mark: "baichuan"}, {id: "internlm", match: "internlm|intern-?s\\d|internvl|书生", mark: "internlm"}, {id: "perplexity", match: "perplexity|\\bsonar\\b", mark: "perplexity"}, {id: "jamba", match: "jamba|\\bai21", mark: "jamba"},
    {id: "reka", match: "\\breka\\b", mark: "reka"}, {id: "granite", match: "granite|\\bibm\\b", mark: "granite"}, {id: "falcon", match: "\\bfalcon|\\btii\\b", mark: "falcon"}, {id: "solar", match: "\\bsolar\\b|upstage", mark: "solar"},
    {id: "exaone", match: "exaone", mark: "exaone"}, {id: "skywork", match: "skywork|天工|昆仑", mark: "skywork"}, {id: "sensenova", match: "sensenova|日日新|商汤", mark: "sensenova"}, {id: "spark", match: "讯飞|星火|iflytek", mark: "spark"},
    {id: "pangu", match: "pangu|盘古|huawei", mark: "pangu"}, {id: "swe", match: "\\bswe-\\d|windsurf", mark: "windsurf"}, {id: "composer", match: "\\bcomposer\\b|\\bcursor\\b", mark: "cursor"}, {id: "kwai", match: "\\bkat-|kwai", mark: "kwai"},
    {id: "rwkv", match: "rwkv", mark: "rwkv"}, {id: "olmo", match: "\\bolmo|\\btulu|\\bmolmo", mark: "olmo"}, {id: "dbrx", match: "dbrx", mark: "dbrx"}, {id: "liquid", match: "\\blfm|liquid", mark: "liquid"}, {id: "sakana", match: "sakana|\\bfugu", mark: "sakana"},
    {id: "poolside", match: "poolside|\\blaguna\\b", mark: "poolside"}, {id: "arcee", match: "arcee|\\btrinity\\b|\\bafm-", mark: "arcee"}, {id: "inflection", match: "inflection", mark: "inflection"}, {id: "stability", match: "stablelm|stable-?code|stability", mark: "stability"},
    {id: "reflection", match: "\\breflection\\b", mark: "reflection"}, {id: "vercel", match: "\\bv0\\b", mark: "vercel"}, {id: "morph", match: "\\bmorph\\b", mark: "morph"}, {id: "smollm", match: "smollm|hugging-?face", mark: "huggingface"},
    {id: "yandex", match: "yandex", mark: "yandex"}, {id: "apple", match: "\\bapple\\b", mark: "apple"}, {id: "mellum", match: "mellum|jetbrains|junie", mark: "jetbrains"}
  ],
  // The client's usual family, for agents that have not declared a model. Codex runs GPT models; its own character is
  // only for models that are called Codex.
  clients: {claude: "claude", codex: "gpt", antigravity: "gemini", gemini: "gemini", deepseek: "deepseek", qwen: "qwen"},
  // The client whose mark stands for a family in the "logo" style when the client itself is unknown.
  marks: {claude: "claude", gpt: "codex", codex: "codex", gemini: "gemini", deepseek: "deepseek", qwen: "qwen"},
  words: {gpt: "GPT", chatgpt: "ChatGPT", glm: "GLM", deepseek: "DeepSeek", qwen: "Qwen", qwq: "QwQ", kimi: "Kimi", minimax: "MiniMax", mimo: "MiMo", mai: "MAI", moss: "MOSS", longcat: "LongCat", openai: "OpenAI", minicpm: "MiniCPM", ernie: "ERNIE", internlm: "InternLM", exaone: "EXAONE", rwkv: "RWKV", olmo: "OLMo", dbrx: "DBRX", lfm: "LFM", swe: "SWE", kat: "KAT", smollm: "SmolLM", sensenova: "SenseNova", xai: "xAI", ibm: "IBM", stepfun: "StepFun"}
};
