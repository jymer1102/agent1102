// ============================================================
//  Slash commands: the list, the parser, the "/" popup menu and /help
//  Add a command here and it shows up in the popup and in /help automatically.
// ============================================================
(function () {
  "use strict";

  const COMMANDS = [
    { name: "help",       args: "",                     desc: "Show all commands",                          icon: "fa-circle-question",  group: "General" },
    { name: "learn",      args: "<topic>",              desc: "Learn a topic (or your notes / a photo of them) step by step", icon: "fa-graduation-cap", group: "Study", aliases: ["teach"] },
    { name: "quiz",       args: "[number] <topic>",     desc: "Quiz yourself on a topic, your notes, a photo of homework, or a link", icon: "fa-clipboard-question", group: "Study", aliases: ["test"] },
    { name: "flashcards", args: "[number] <topic>",     desc: "Flashcards from a topic, your notes, a photo, or a file",         icon: "fa-clone",            group: "Study", aliases: ["flashcard", "cards"] },
    { name: "graph",      args: "<function, shape or number line>", desc: "Draw a math graph, number line, geometry diagram or fractions", icon: "fa-chart-line", group: "Create", aliases: ["plot", "numberline"] },
    { name: "image",      args: "<description>",        desc: "Generate an image",                          icon: "fa-image",            group: "Create", aliases: ["imagine", "img", "draw"] },
    { name: "edit",       args: "<change>",             desc: "Edit an attached image, or the last one I made", icon: "fa-wand-magic-sparkles", group: "Create" },
    { name: "search",     args: "<question>",          desc: "Search the web and answer with sources (I only go online for /search and /photos)", icon: "fa-magnifying-glass", group: "Search" },
    { name: "photos",     args: "<what to find>",      desc: "Find pictures on the web (use /image to create a new one)", icon: "fa-images", group: "Search", aliases: ["photo", "pics", "pictures", "webimages"] },
  ];

  const namesOf = c => [c.name, ...(c.aliases || [])];
  function findCommand(word) {
    const w = String(word || "").toLowerCase();
    return COMMANDS.find(c => namesOf(c).includes(w)) || null;
  }

  // "/quiz 10 photosynthesis" -> { cmd, rest: "10 photosynthesis" }
  function parseCommand(text) {
    const m = String(text || "").trim().match(/^\/([a-z]+)\b\s*([\s\S]*)$/i);
    if (!m) return null;
    const cmd = findCommand(m[1]);
    return cmd ? { cmd, rest: m[2].trim() } : null;
  }

  function isHelp(text) {
    const p = parseCommand(text);
    return !!p && p.cmd.name === "help";
  }

  // "/photos golden gate bridge" -> { query: "golden gate bridge" }; a bare "/photos" -> { query: "" }
  function parseWebImages(text) {
    const p = parseCommand(text);
    if (!p || p.cmd.name !== "photos") return null;
    return { query: p.rest.replace(/^(?:of|for|about)\s+/i, "").trim() };
  }

  // "/graph y = x^2" -> { request: "y = x^2" }; "/numberline -2 < x" -> { request: "number line: -2 < x" }
  function parseGraph(text) {
    const m = String(text || "").trim().match(/^\/([a-z]+)\b\s*([\s\S]*)$/i);
    const cmd = m && findCommand(m[1]);
    if (!cmd || cmd.name !== "graph") return null;
    let request = m[2].trim();
    if (m[1].toLowerCase() === "numberline" && request) request = "number line: " + request;
    return { request };
  }

  // "ten" -> 10 (the small numbers people actually write out)
  const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50 };
  const numberOf = w => { const t = String(w).toLowerCase(); return /^\d+$/.test(t) ? parseInt(t, 10) : WORDS[t] || null; };
  const NUM = "(\\d{1,3}|" + Object.keys(WORDS).join("|") + ")";

  // -> { mode: "learn"|"quiz"|"flashcards", topic, count } or null. The size can be said up front ("/quiz 25 the French Revolution") or
  // inside the sentence ("/quiz the French Revolution, 25 questions"). count is null when none was given (a quiz then asks how many).
  function parseStudy(text) {
    const p = parseCommand(text);
    if (!p || !["learn", "quiz", "flashcards"].includes(p.cmd.name)) return null;
    let topic = p.rest, count = null;
    if (p.cmd.name !== "learn") {
      const lead = topic.match(new RegExp("^" + NUM + "\\b(?:[\\s-]+(?:questions?|cards?|flashcards?))?(?:\\s+(?:on|about|for)\\b)?\\s*([\\s\\S]*)$", "i"));
      // (a leading number only counts when it is a real count: "/quiz 1984" or "/quiz 20th century" are topics)
      if (lead && (/^\d/.test(topic) ? /^\d{1,3}\b/.test(topic) : /^\w+\s+(?:questions?|cards?|flashcards?)\b/i.test(topic))) { count = numberOf(lead[1]); topic = lead[2].trim(); }
      else {
        const inline = topic.match(new RegExp("[\\s,(-]*\\b(?:make\\s+(?:it\\s+)?|with\\s+|of\\s+|using\\s+)?" + NUM + "[\\s-]*(?:questions?|qs|cards?|flashcards?)\\b\\)?[\\s,.]*", "i"));
        if (inline) { count = numberOf(inline[1]); topic = (topic.slice(0, inline.index) + " " + topic.slice(inline.index + inline[0].length)).replace(/\s+/g, " ").replace(/^[\s,.-]+|[\s,-]+$/g, "").trim(); }
      }
      if (count != null && count < 1) count = null;
    }
    topic = topic.replace(/^(?:on|about|for)\s+/i, "").trim();
    return { mode: p.cmd.name, topic, count };
  }

  // The answer to "How many questions?": "10", "10 questions", "ten" -> 10, anything else -> null
  function parseCountReply(text) {
    const m = String(text || "").trim().match(new RegExp("^(?:make it |do |let's do |lets do |i want |i'd like |give me |about )?" + NUM + "(?:\\s*(?:questions?|qs?))?\\s*[.!]?$", "i"));
    const n = m ? numberOf(m[1]) : null;
    return n && n > 0 ? n : null;
  }

  function helpMarkdown() {
    const rows = COMMANDS.map(c => {
      const usage = "`/" + c.name + (c.args ? " " + c.args : "") + "`";
      const alias = c.aliases && c.aliases.length ? " (also " + c.aliases.map(a => "`/" + a + "`").join(", ") + ")" : "";
      return `| ${usage} | ${c.desc}${alias} |`;
    });
    return [
      "Here are all the commands you can use:",
      "",
      "| Command | What it does |",
      "| --- | --- |",
      ...rows,
      "",
      "**Tips**",
      "- Type `/` to see this list above the message box, then pick one.",
      "- **Study from your own material:** attach photos of homework or notes, a PDF, a Word, PowerPoint or Excel file, or a text file (up to 6 photos work with these commands), then send `/quiz`, `/flashcards` or `/learn` with no topic. You can also paste your notes right after the command, or give it a link.",
      "- **Photos of paper:** send a picture of a worksheet or notes with no command and I'll read the words and problems and help with them.",
      "- You can paste or drag files and screenshots straight into the chat.",
      "- **Web search:** I only search the internet when you start a message with `/search`, like `/search latest Node.js version`. I'll answer with sources.",
      "- **Pictures from the web:** `/photos golden gate bridge` finds existing pictures and shows them as a gallery. Each one links to its own page, so check the credit and licence before you reuse it. (`/image` is different: it creates a brand-new picture.)",
      "- **Memory and style:** open **Settings** (your profile at the bottom of the sidebar), then **AI**. There you can tell me how to talk to you and what to know about you, see or delete what I've remembered, and add your own API key for your own usage limits.",
      "- **Tables:** any table I give you has Copy CSV and Download CSV buttons. Send a photo of a table and ask me to extract it.",
      "- Use `/quiz` or `/flashcards` on their own to study what we've just been talking about.",
      "- Add a number to choose the size, like `/quiz 5 the French Revolution` or `/quiz the French Revolution, 25 questions`. For a quiz, if you don't say how many, I'll ask.",
      "- **Math visuals:** `/graph y = x^2 - 4`, `/graph number line -2 < x <= 3`, or `/graph right triangle with sides 3, 4, 5`. You can also just ask in normal chat, and `/learn` and `/quiz` use pictures for math topics.",
    ].join("\n");
  }

  /* ------------------------- the "/" popup ------------------------- */
  document.addEventListener("DOMContentLoaded", () => {
    const input = document.getElementById("input");
    const sendBtn = document.getElementById("send");
    const area = document.getElementById("input-area");
    if (!input || !area) return;

    const menu = document.createElement("div");
    menu.id = "cmd-menu";
    menu.setAttribute("role", "listbox");
    menu.style.display = "none";
    area.appendChild(menu);

    let items = [];
    let active = 0;
    let kind = null; // "typed" while the "/" popup is open from typing "/"

    function hide() { menu.style.display = "none"; kind = null; items = []; }

    function render() {
      menu.replaceChildren();
      items.forEach((c, i) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "cmd-item" + (i === active ? " active" : "");
        b.setAttribute("role", "option");
        const ic = document.createElement("i"); ic.className = "fa-solid " + c.icon + " cmd-icon";
        const txt = document.createElement("span"); txt.className = "cmd-text";
        const top = document.createElement("span"); top.className = "cmd-top";
        const nm = document.createElement("span"); nm.className = "cmd-name"; nm.textContent = "/" + c.name;
        top.appendChild(nm);
        if (c.args) { const ar = document.createElement("span"); ar.className = "cmd-args"; ar.textContent = c.args; top.appendChild(ar); }
        const ds = document.createElement("span"); ds.className = "cmd-desc"; ds.textContent = c.desc;
        txt.append(top, ds);
        b.append(ic, txt);
        // mousedown (not click) so the textarea never loses focus first
        b.addEventListener("mousedown", e => { e.preventDefault(); choose(c); });
        b.addEventListener("mouseenter", () => { active = i; [...menu.children].forEach((n, k) => n.classList.toggle("active", k === i)); });
        menu.appendChild(b);
      });
      menu.style.display = "flex";
    }

    function choose(c) {
      hide();
      if (!c.args) {                       // no argument needed: run it right away
        input.value = "/" + c.name;
        input.focus();
        if (sendBtn) sendBtn.click();
      } else {                             // needs a topic/description: fill it in and wait
        input.value = "/" + c.name + " ";
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }

    function refresh() {
      const m = /^\/([a-z]*)$/i.exec(input.value);
      if (!m) { hide(); return; }
      const q = m[1].toLowerCase();
      items = COMMANDS.filter(c => namesOf(c).some(n => n.startsWith(q)));
      if (!items.length) { hide(); return; }
      kind = "typed";
      if (active >= items.length) active = 0;
      render();
    }

    input.addEventListener("input", () => { active = 0; refresh(); });
    input.addEventListener("focus", refresh);
    input.addEventListener("blur", () => { if (kind === "typed") setTimeout(hide, 120); });

    // Capture phase so this runs before chat.js's Enter-to-send handler
    input.addEventListener("keydown", e => {
      if (kind !== "typed") return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        active = (active + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
        render();
      } else if (e.key === "Escape") {
        hide();
      } else if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        const typed = input.value.trim().toLowerCase();
        const exact = COMMANDS.some(c => namesOf(c).some(n => typed === "/" + n));
        if (e.key === "Enter" && exact) { hide(); return; } // "/help" or "/quiz" typed in full: just send it
        e.preventDefault();
        e.stopImmediatePropagation();
        choose(items[active]);
      }
    }, true);

    // The message box is cleared by chat.js after sending, which doesn't fire "input"
    if (sendBtn) sendBtn.addEventListener("click", () => setTimeout(refresh, 0));
    input.addEventListener("keydown", e => { if (e.key === "Enter") setTimeout(refresh, 0); });
  });

  window.agent1102Commands = { COMMANDS, parseCommand, parseStudy, parseCountReply, parseGraph, parseWebImages, isHelp, helpMarkdown };
})();
