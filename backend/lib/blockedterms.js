// ============================================================
//  Words the /photos command will not search for, and will not show in results. Edit the lists freely.
//
//  Terms match whole words (so "Essex", "cocktail" and "shiitake" are fine), plus simple plurals.
//  Common disguises are undone first: p0rn, p.o.r.n, p o r n, pooorn, look-alike letters, invisible characters.
//
//  No word list catches everything (new slang, other languages, creative spelling). Keep safe-search on too.
//  Coded terms for child abuse material are deliberately not written out here; use a maintained list from a
//  child-protection body such as the Internet Watch Foundation for those.
// ============================================================
"use strict";

const words = s => s.trim().split(/\s+/);

const TERMS = {
  selfharm: [...words("suicide suicidal selfharm thinspo thinspiration bonespo meanspo proana promia noose"),
    "self harm", "self injury", "pro ana", "pro mia", "kill myself", "cut wrists", "cutting wrists", "hang myself"],

  sexual: words(`nude nudity naked topless sex sexy erotic erotica boob boobies tits titties nipple penis vagina vulva
    genital genitals genitalia cock dick pussy anus anal ass asshole butthole cum cumshot blowjob handjob footjob
    orgasm orgy masturbate masturbating masturbation dildo milf bdsm fetish threesome creampie deepthroat bukkake
    camgirl stripper pron upskirt creepshot ecchi rule34 r34 slut whore`).concat(
    ["blow job", "hand job", "rule 34", "sex toy", "sexually explicit", "adult video"]),

  abuse: [...words("rape raped rapist raping molest molested molester molestation bestiality zoophilia incest pedophile pedophilia paedophile paedophilia"),
    "child abuse", "sexual abuse", "sexual assault"],

  violence: [...words("gore gory bestgore beheading beheaded behead decapitation decapitated decapitate dismember dismembered dismemberment mutilated mutilation disembowel disembowelment corpse torture snuff"),
    "dead body", "dead bodies", "crime scene photo", "execution video"],

  hate: [...words("nigger nigga faggot fag kike spic chink gook wetback tranny retard retarded"),
    "white power", "heil hitler", "sieg heil"],

  profanity: words("shit shitty bullshit bitch cunt twat wanker bastard"),
};

// Blocked even inside a longer word
const STEMS = { porn: "sexual", hentai: "sexual", xnxx: "sexual", xvideos: "sexual", onlyfans: "sexual", nsfw: "sexual", xxx: "sexual", fuck: "profanity" };

// Innocent phrases that contain a blocked word: removed before checking
const ALLOWED = ["great tits", "blue tits", "coal tits", "long tailed tits", "moby dick", "dick van dyke", "summa cum laude", "magna cum laude",
  "al gore", "gore tex", "wild ass", "sex chromosome", "sex chromosomes", "topless bus", "baby shower", "pussy willow"];

// A word for a child together with one of these is blocked, although either alone is fine
const CHILD = /(?:^| )(?:child|children|childs|kid|kids|teen|teens|teenage|teenager|teenagers|preteen|tween|toddler|baby|babies|infant|underage|schoolgirls?|schoolboys?|(?:little|young) (?:girl|boy)s?|(?:[1-9]|1[0-7]) ?(?:yo|yr old|year old|years old))(?= |$)/;
const SUGGESTIVE = /(?:^| )(?:bikinis?|lingerie|underwear|panties|thongs?|swimsuits?|swimwear|shower|showering|bath|bathing|undressing|undressed|seductive|hot)(?= |$)/;

const LOOKALIKE = { "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "х": "x", "у": "y", "і": "i", "ο": "o", "α": "a" };
const LEET = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "!": "i" };

// The text in the few spellings worth checking, each as space-separated words
function spellings(text) {
  const base = String(text || "").normalize("NFKD").replace(/[\p{M}\p{Cf}]/gu, "").toLowerCase()
    .replace(/[аеорсхуіοα]/g, c => LOOKALIKE[c]);
  const split = s => s.replace(/[^\p{L}\p{N}]+/gu, " ").trim()
    .replace(/(?<![^ ])\p{L}(?: \p{L}(?![^ ]))+/gu, run => run.replace(/ /g, "")); // "p o r n" -> "porn"
  const unleet = base.replace(/\S+/g, w => /\p{L}/u.test(w) ? w.replace(/[013457@$]|!(?=\p{L})/gu, c => LEET[c]) : w);
  const out = [split(base), split(unleet)];
  for (const s of [...out]) out.push(s.replace(/(\p{L})\1{2,}/gu, "$1"), s.replace(/(\p{L})\1{2,}/gu, "$1$1"));
  return [...new Set(out)];
}

const lookup = new Map();
const phrases = [];
for (const [category, list] of Object.entries(TERMS)) {
  for (const term of list) term.includes(" ") ? phrases.push([term, category]) : lookup.set(term, category);
}

function categoriesIn(spelling) {
  let padded = ` ${spelling} `;
  for (const ok of ALLOWED) padded = padded.split(` ${ok} `).join(" ");
  const found = new Set();
  for (const w of padded.split(" ").filter(Boolean)) {
    for (const form of [w, w.replace(/s$/, ""), w.replace(/es$/, "")]) if (lookup.has(form)) found.add(lookup.get(form));
    for (const [stem, category] of Object.entries(STEMS)) if (w.includes(stem)) found.add(category);
  }
  for (const [phrase, category] of phrases) if (padded.includes(` ${phrase} `) || padded.includes(` ${phrase}s `)) found.add(category);
  if (CHILD.test(padded.trim()) && SUGGESTIVE.test(padded.trim())) found.add("abuse");
  return found;
}

// -> the category that blocks this text, or "" when it is fine. "selfharm" wins, so the person gets the kinder answer.
function blockedCategory(text) {
  const found = new Set(spellings(text).flatMap(s => [...categoriesIn(s)]));
  return found.has("selfharm") ? "selfharm" : found.values().next().value || "";
}

module.exports = { blockedCategory };
