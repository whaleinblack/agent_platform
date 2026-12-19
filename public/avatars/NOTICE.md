# Character avatars

The pictures in this folder are **not** covered by the repository's MIT licence. They are head crops of community fan art
that its authors share for non-commercial use with credit, and are distributed here under
[CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/): name the authors, no commercial use, share
adaptations under the same terms. They are not official characters of any company, and imply no endorsement; model and
company names belong to their owners.

| Pictures | Character design | Drawing | Source |
| --- | --- | --- | --- |
| `claude-*`, `gpt-*`, `gemini-*`, `qwen-*`, `glm-*`, `kimi-*`, `grok-*`, `mistral-*`, `llama-*` | [ZipZipPipe](https://www.pixiv.net/users/18604994) | ZipZipPipe ("free for everyone to take, credit required, no commercial use") | [AI娘化](https://www.pixiv.net/artworks/148186519), [大AI和小AI们](https://www.bilibili.com/video/BV1tE9XBbErS/), through [ai-girls](https://github.com/shuaizenge/ai-girls) |
| `deepseek-*` | [上善无形](https://space.bilibili.com/4456176), adapted by ZipZipPipe | ZipZipPipe, CC BY-NC-SA 4.0 | same |
| all others | [@甶丶](https://space.bilibili.com/4168597) | @甶丶 | [ai-chan-designs](https://github.com/fuzhu-ai-chan/ai-chan-designs), `角色/`; `doubao-*` from `衍生差分区/` |

Every family has one character in two pictures: `*-chibi` and `*-portrait`. The Qwen character (千问大小姐) has since been
adopted by the Qwen app, which reports having acquired the rights to the design; the pictures here are the author's earlier
free release.

## Tier pictures

`claude-t*`, `gpt-t*`, `gemini-t*`, `deepseek-t*`, `muse-t*`, `qwen-t*`, `kimi-t*` and `grok-t*` (T1 to T5) show the same
characters in five outfits, one per model tier. They are adaptations of the designs credited above, generated with
Nano Banana 3 from the original pictures, and are distributed under the same CC BY-NC-SA 4.0 licence with the same
credits. `tiers.json` lists, for each picture, the original pictures it was made from (repository, commit, path,
checksum); `docs/avatar-tiers.md` describes how they were made and `scripts/build-tier-avatars.ps1` crops them.

Changes made here: cropped to the head, scaled to 128×128, saved as JPEG. Each file's origin and checksum is in
`sources.json`; `scripts/build-avatars.mjs` makes the crops. Anyone with rights in a picture can ask for its removal in
an issue of this repository.
