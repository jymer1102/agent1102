// ============================================================
//  Floating labels for the text boxes on the sign-in screen and in the windows (Settings, Admin ...).
//
//  A box that has a hint in it ("First name", "Email") keeps showing that hint as a small label ABOVE what you type,
//  once you click into the box or there is something in it. With the box empty and not clicked, the hint sits inside
//  it like normal. The work is done by the style sheet (.float-field in style.css); this file only builds the pieces:
//  each box is wrapped in a <span class="float-field"> and given a <span class="float-label"> that repeats its placeholder.
//
//  - Boxes whose hint is a long example (the big "About you" text areas) and the chat box are left alone.
//  - The label follows the box: when the page changes a box's placeholder, or hides it (display: none), the label does too.
//  - Boxes that appear later (the Admin window draws its boxes when it opens) are picked up as they are added.
//  - Put data-no-float on a box to keep it as it is.
// ============================================================
(function () {
  "use strict";

  const KINDS = new Set(["text", "email", "tel", "password", "search", "url"]);

  function wrap(input) {
    if (input.dataset.floated) return;
    const kind = (input.getAttribute("type") || "text").toLowerCase();
    if (!KINDS.has(kind) || input.hasAttribute("data-no-float")) return;
    if (!input.placeholder.trim() || !input.closest(".auth-box, .modal-box")) return;
    input.dataset.floated = "1";

    const box = document.createElement("span");
    box.className = "float-field";
    const label = document.createElement("span");
    label.className = "float-label";
    label.setAttribute("aria-hidden", "true"); // the box itself already has its placeholder / aria-label
    input.parentNode.insertBefore(box, input);
    box.append(input, label);

    const sync = () => {
      label.textContent = input.placeholder;
      box.hidden = input.hidden || input.style.display === "none"; // the page hides some boxes by their own style (phone number, preferred name)
    };
    sync();
    new MutationObserver(sync).observe(input, { attributes: true, attributeFilter: ["placeholder", "style", "hidden"] });
  }

  function scan(root) {
    if (root.matches && root.matches("input")) wrap(root);
    if (root.querySelectorAll) root.querySelectorAll("input[placeholder]").forEach(wrap);
  }

  function start() {
    scan(document);
    new MutationObserver(changes => {
      for (const c of changes) for (const n of c.addedNodes) if (n.nodeType === 1) scan(n);
    }).observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
