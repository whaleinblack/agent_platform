// Which model family and size an agent's declared model belongs to, how its name is shown, and which character stands
// for it. Families are tried in order; tiers are tried in order inside a family, smallest first. "small" tiers use the
// chibi picture in the "scale" avatar style. Pictures are public/avatars/*.jpg (credits: avatars/NOTICE.md). The desktop
// client reads the same table through desktop/tools/export-assets.mjs, so patterns stay within plain regular expressions.
window.AgentModels = {
  styles: ["logo", "chibi", "portrait", "scale"],
  // One frame colour per user and computer, once a project has agents from more than one. styles.css has the same list.
  frames: ["#ff9345", "#4d9dff", "#2fbf8a", "#c07cf7", "#f2607a", "#e0b92e", "#25bfd3", "#ef7fc0"],
  families: [
    {id: "claude", match: "claude|\\b(haiku|sonnet|opus|fable|mythos)\\b", chibi: "claude-chibi", portrait: "claude-original", tiers: [
      {match: "haiku", portrait: "claude-haiku", small: true}, {match: "sonnet", portrait: "claude-sonnet"}, {match: "opus", portrait: "claude-opus"}, {match: "fable", portrait: "claude-fable"}, {match: "mythos", portrait: "claude-mythos"}]},
    {id: "gpt", match: "\\bgpt|chatgpt|openai|\\bo[1-9]\\b", chibi: "gpt-chibi", portrait: "gpt-original", tiers: [
      {match: "luna|nano|mini|lite|flare", portrait: "gpt-luna", small: true}, {match: "terra", portrait: "gpt-terra"}, {match: "sol\\b", portrait: "gpt-sol"}, {match: "astra|\\bpro\\b", portrait: "gpt-astra"}, {match: "codex", portrait: "codex-portrait", chibi: "codex-chibi"}]},
    {id: "codex", match: "codex", chibi: "codex-chibi", portrait: "codex-portrait", tiers: []},
    {id: "gemma", match: "gemma", chibi: "gemma-chibi", portrait: "gemma-portrait", tiers: []},
    {id: "gemini", match: "gemini|\\b(gluon|helix|hydrogen|neon|argon|carbon|krypton|xenon)\\b", chibi: "gemini-chibi", portrait: "gemini-original", tiers: [
      {match: "gluon", portrait: "gemini-gluon", small: true}, {match: "helix|lite|nano", portrait: "gemini-helix", small: true}, {match: "neon", portrait: "gemini-neon"}, {match: "hydrogen|flash", portrait: "gemini-hydrogen", small: true},
      {match: "argon", portrait: "gemini-argon"}, {match: "krypton", portrait: "gemini-krypton"}, {match: "xenon|ultra", portrait: "gemini-xenon"}, {match: "carbon|\\bpro\\b", portrait: "gemini-carbon"}]},
    {id: "deepseek", match: "deepseek", chibi: "deepseek-chibi", portrait: "deepseek-original", tiers: [{match: "flash|lite", portrait: "deepseek-flash", small: true}]},
    {id: "qwen", match: "qwen|qwq|tongyi", chibi: "qwen-chibi", portrait: "qwen-original", tiers: [
      {match: "\\b\\d{1,2}b\\b", portrait: "qwen-27b", small: true}, {match: "flash|turbo|lite", portrait: "qwen-flash", small: true}, {match: "plus", portrait: "qwen-plus"}, {match: "max", portrait: "qwen-max"}]},
    {id: "glm", match: "\\bglm|chatglm|zhipu", chibi: "glm-chibi", portrait: "glm-base", tiers: [{match: "flash|air|lite", portrait: "glm-flash", small: true}, {match: "5[.-]4", portrait: "glm-54"}, {match: "5[.-]5", portrait: "glm-55"}]},
    {id: "kimi", match: "kimi|moonshot", chibi: "kimi-chibi", portrait: "kimi-original", tiers: [{match: "\\bpro\\b|thinking", portrait: "kimi-pro"}]},
    {id: "doubao", match: "doubao|\\bseed\\b", chibi: "doubao-lite", portrait: "doubao-pro", tiers: [{match: "lite|mini|flash", portrait: "doubao-lite", small: true}, {match: "turbo", portrait: "doubao-turbo"}, {match: "evolving|max", portrait: "doubao-evolving"}]},
    {id: "grok", match: "grok", chibi: "grok-chibi", portrait: "grok-original", tiers: [{match: "mini|fast", portrait: "grok-original", small: true}]},
    {id: "mistral", match: "mistral|codestral|devstral|magistral", chibi: "mistral-original", portrait: "mistral-original", tiers: []},
    {id: "llama", match: "llama", chibi: "llama-original", portrait: "llama-original", tiers: []},
    {id: "muse", match: "\\bmuse\\b", chibi: "muse-chibi", portrait: "muse-portrait", tiers: [{match: "glimmer|ember", portrait: "muse-portrait", small: true}]},
    {id: "minimax", match: "minimax|hailuo", chibi: "minimax-chibi", portrait: "minimax-portrait", tiers: [{match: "mini\\b|lite", portrait: "minimax-portrait", small: true}]},
    {id: "hunyuan", match: "hunyuan", chibi: "hunyuan-chibi", portrait: "hunyuan-portrait", tiers: [{match: "lite|\\b\\d{1,2}b\\b", portrait: "hunyuan-portrait", small: true}]},
    {id: "mimo", match: "\\bmimo", chibi: "mimo-chibi", portrait: "mimo-portrait", tiers: [{match: "flash|lite", portrait: "mimo-portrait", small: true}]},
    {id: "nemotron", match: "nemotron", chibi: "nemotron-chibi", portrait: "nemotron-portrait", tiers: [{match: "nano", portrait: "nemotron-portrait", small: true}]},
    {id: "hermes", match: "\\bhermes", chibi: "hermes-chibi", portrait: "hermes-portrait", tiers: []},
    {id: "longcat", match: "longcat", chibi: "longcat-chibi", portrait: "longcat-portrait", tiers: [{match: "flash|lite", portrait: "longcat-portrait", small: true}]},
    {id: "ling", match: "\\bling\\b|bailing", chibi: "ling-chibi", portrait: "ling-portrait", tiers: [{match: "mini|lite|flash", portrait: "ling-portrait", small: true}]},
    {id: "moss", match: "\\bmoss\\b", chibi: "moss-chibi", portrait: "moss-portrait", tiers: []},
    {id: "mai", match: "\\bmai\\b|microsoft", chibi: "mai-chibi", portrait: "mai-portrait", tiers: []}
  ],
  // The client's usual family, for agents that have not declared a model. Codex runs GPT models; its own character is
  // only for models that are called Codex.
  clients: {claude: "claude", codex: "gpt", antigravity: "gemini", gemini: "gemini", deepseek: "deepseek", qwen: "qwen"},
  // The client whose mark stands for a family in the "logo" style when the client itself is unknown.
  marks: {claude: "claude", gpt: "codex", codex: "codex", gemini: "gemini", deepseek: "deepseek", qwen: "qwen"},
  words: {gpt: "GPT", chatgpt: "ChatGPT", glm: "GLM", deepseek: "DeepSeek", qwen: "Qwen", qwq: "QwQ", kimi: "Kimi", minimax: "MiniMax", mimo: "MiMo", mai: "MAI", moss: "MOSS", longcat: "LongCat", openai: "OpenAI"}
};
