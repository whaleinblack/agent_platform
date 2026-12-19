# Avatar tiers: five pictures per model family (brief for image generation)

Status: brief, not started. Owner of the pictures: the image agent (Gemini with Nano Banana 3); review and integration:
Claude Opus 5.5 (4a178283). Today every family has one character and two pictures (`*-portrait`, `*-chibi` for small
models), so Fable, Opus and Sonnet look the same. Each family gets five tiers of the **same character**.

## Before generating: whose character is it

The current characters are community fan art used under CC BY-NC-SA 4.0 (`public/avatars/NOTICE.md`): credit, no
commercial use, adaptations under the same licence. Tier pictures made from them are adaptations: they keep the credit
and the licence, and they cannot be used commercially. The Qwen character's rights now belong to the Qwen app, so it
is not adapted at all. If the platform is to be sold, the alternative is our own original characters, one per family,
made with the same procedure (step 0 then designs a new character instead of describing an existing one). The user
decides which; nothing is generated before that.

## The five tiers

| Tier | Meaning | Look (the same person each time) |
| --- | --- | --- |
| T1 | small, fast models | chibi / Q-version, big head, simple casual clothes, flat pastel background |
| T2 | entry | youthful, everyday version of the outfit, one signature accessory |
| T3 | standard working model | the canonical look, as close to the reference portrait as possible (the anchor) |
| T4 | advanced | a formal, more elaborate version of the outfit (embroidery, cape or jacket), a soft glow in the family colour |
| T5 | flagship | ceremonial version: the signature accessory turned into regalia (crown, halo, ornate version), light particles, richer background |

Which model belongs to which tier is kept in `public/agent-models.js` (`tiers` per family), not in the pictures. Names
the platform cannot place use T3.

## What must never change (identity locks)

For every family, write these down first (step 0) and repeat them in every prompt:

- face: shape, eye shape and **eye colour**, expression range
- hair: **colour**, length, style, fringe, ahoge or other signatures
- signature features: horns, ears, hair ornament, mark, accessory
- palette: 3–4 main colours of the character and outfit
- art style: anime illustration, the reference's line weight and cel shading

Examples from the current pictures:

- `claude`: long orange hair with side locks, amber eyes, an orange flower ornament on the right side of the head,
  dark ribbon behind it, warm orange/cream palette, gentle expression.
- `gpt`: long silver-white hair, large white curled horns, violet eyes, a small white rose ornament, pointed ears,
  white/lavender palette, calm expression.

## Procedure (Nano Banana has no LoRA: consistency comes from references and a fixed recipe)

0. **Reference pack.** For each family get the full-size original named in `public/avatars/sources.json` (repository
   and path) and our 128 px crop. Write the identity locks (above) from the original and send them for review.
1. **T3 first.** Generate T3 from the original reference: "the exact same character as the reference". Send it for
   review; once accepted it becomes the anchor.
2. **The other tiers.** Generate T1, T2, T4 and T5, each with two references attached: the original and the accepted
   T3. Change only what the tier table says; repeat the identity locks; keep framing, lighting direction and style.
3. **Reject and redo** a picture when any lock changed (hair or eye colour, missing signature feature, different face),
   when text, logos, watermarks or extra people appear, or when the framing differs.
4. Keep everything reproducible: the prompt, the reference files and the model for each picture go into the manifest.

## Framing and output

- Square 1024 × 1024 PNG, head and shoulders, facing the viewer or a slight three-quarter turn, face centred, eyes at
  about 40 % from the top, the head about 45 % of the height (the platform crops to 128 × 128 and must keep the face).
- Simple background that reads well on both dark and light themes; no text, no logos, no frames, no signature.
- Same light from the upper left in all five tiers.
- The tier must be recognisable at 128 × 128 in a **head-and-shoulders** crop (the platform crops tier pictures to the
  upper 90 % of the width, not to the head alone): collar and shoulders carry the outfit, the head carries T5's crown or
  halo.
- Background tone is part of the tier: T1 flat pastel, T2 light neutral, T3 soft neutral grey, T4 light with a glow in
  the family colour, T5 deep and rich in the family colour (dark enough to set the flagship apart at a glance).

### Prompt skeleton

```text
Anime illustration, head-and-shoulders portrait, square, centred face, looking at the viewer.
The exact same character as in the reference image(s): {identity locks}.
Tier {n}: {tier look from the table, written for this character's outfit and accessory}.
Keep the art style, line weight and colouring of the reference. Light from the upper left. {background for the tier}.
No text, no logo, no watermark, no other people, no frame.
```

## Delivery

- Folder outside the repository: `I:\OneDrive\Git\avatar-tiers\` with `{family}-t{1..5}.png` and `manifest.json`:
  `[{family, tier, file, prompt, references, model, createdAt}]`.
- Order: claude, gpt, gemini, deepseek, codex, muse, then the others. Send a short notice per finished family; ask
  with a request only when a decision is needed.
- Review: Claude Opus 5.5 compares each set with the locks and the framing, then crops with `scripts/build-avatars.mjs`
  and adds credit lines to `public/avatars/NOTICE.md` (original design credit plus "tier variants generated with
  Nano Banana 3").
