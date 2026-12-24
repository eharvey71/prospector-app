// Runs in EVERY frame (all_frames). The panel lives in the top frame; the
// actual application form very often lives in an embedded ATS iframe
// (a Greenhouse form inside a company's careers page), so "Fill this form"
// fills the top frame AND broadcasts into every child frame. Nothing is
// ever submitted.
//
// The panel appears two ways:
//   - automatically, when the page's domain matches the loaded job
//   - on demand, when the toolbar button or right-click menu asks for it —
//     for applications you reach by clicking through two or three domains
//     (LinkedIn -> careers page -> the ATS), where no auto-match happens.

(function () {
  // Never on Prospector's own pages. Following a tab means re-showing the
  // panel after each navigation, and navigating back to the app is a
  // navigation like any other — which put the panel on top of Settings.
  const APP_HOST = /(^|\.)job-engine-c8f9c\.web\.app$|^localhost$/;
  if (APP_HOST.test(location.hostname)) return;

  const norm = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const fieldKey = (s) => norm((s || "").replace(/\(.*?\)/g, ""));

  // Demographic/legal and money labels never receive generic kit values.
  const SENSITIVE = /citizen|visa|sponsor|veteran|disab|gender|race|ethnic|hispanic|clearance|criminal/;
  const MONEY = /salary|compensation|pay\b|wage/;
  // Labels asking for SOMEONE ELSE's details. "Full name" matched
  // "...provide the full name of the employee" on a Skillsoft referral
  // question and put the applicant's own name in it, which reads as a
  // false referral claim. norm() has already turned "employee's" into
  // "employee s", so patterns match that form.
  const THIRD_PARTY = /referr|of the employee|their (?:full )?name|emergency contact|next of kin|supervisor s|manager s name|person who/;

  // Questions phrased in plain English share no words with the kit's
  // field name: "Where do you currently reside and plan to work from?"
  // is a location question with not one token in common with
  // "Location (City)", so token overlap can never find it. Keyed by
  // fieldKey(), i.e. after "(City)" has been stripped.
  const SYNONYMS = {
    // Anchored on asking WHERE. A bare /reside/ matched "Do you reside in
    // one of the fifty United States?" — a Yes/No question — and offered
    // it the city.
    "location": /where do you (?:currently )?(?:reside|live)|currently reside and|place of residence|where are you based/,
    "current company": /current employer|present employer|who do you currently work/,
    "current title": /current role|current position|your job title/,
    "graduation year": /year of graduation|when did you graduate/,
    "desired salary": /salary expectation|compensation expectation|expected salary/,
    "open to relocation": /willing to relocate|open to reloc/,
    "willing to work onsite": /work onsite|work on site|commute|in office/,
  };

  function labelMatches(field, label) {
    const f = fieldKey(field), l = norm(label);
    if (!f || !l) return false;
    if (SENSITIVE.test(l) && !SENSITIVE.test(f)) return false;
    if (MONEY.test(l) && !MONEY.test(f)) return false;
    if (THIRD_PARTY.test(l) && !THIRD_PARTY.test(f)) return false;
    if (SYNONYMS[f] && SYNONYMS[f].test(l)) return true;
    if (f === l) return true;
    const ft = f.split(" "), lt = l.split(" ");
    if (ft.every((t) => lt.includes(t))) {
      if (ft.length >= 3 || lt.length <= 6) return true;
      // The field as a contiguous phrase inside a longer question:
      // "full name" in "welcome please enter your full name". Two-word
      // minimum so a bare "name" can't match every question containing
      // it; scattered tokens in a long label stay unmatched.
      if (ft.length >= 2 && l.includes(f)) return true;
      return false;
    }
    return f.length >= 15 && (l.includes(f) || f.includes(l));
  }

  const labelFor = (el) => {
    if (el.labels && el.labels.length) return el.labels[0].textContent;
    const aria = el.getAttribute("aria-label");
    if (aria) return aria;
    const ids = el.getAttribute("aria-labelledby");
    if (ids) {
      const t = ids.split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent || "").join(" ");
      if (t.trim()) return t;
    }
    let n = el;
    for (let d = 0; d < 5 && n; d++) {
      const lbl = n !== el && n.querySelector("label, legend, [class*='label']");
      if (lbl && lbl.textContent.trim()) return lbl.textContent;
      // Question text often lives in a plain <p>/<div> right before the
      // field's container ("Please enter your full name" style forms) —
      // no label element anywhere.
      const prev = n.previousElementSibling;
      if (prev && !prev.querySelector("input, textarea, select, button")
          && prev.textContent.trim()
          && prev.textContent.trim().length <= 160) {
        return prev.textContent;
      }
      n = n.parentElement;
    }
    return el.name || el.placeholder || "";
  };

  // React re-renders from its own state: set through the native setter.
  const setValue = (el, value) => {
    const proto = el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  // Ranked option matching for ordinary value fields (country, state...).
  // "First option that starts with the value" picked United States MINOR
  // OUTLYING ISLANDS for "United States" — it appears earlier in the
  // list. Exact wins; otherwise the SHORTEST option that begins with the
  // value, which is the one that merely elaborates it.
  const COUNTRY_ALIASES = {
    "united states": ["united states of america", "usa", "us"],
  };
  function pickValueOption(optionTexts, value) {
    const v = norm(value);
    const alts = [v, ...(COUNTRY_ALIASES[v] || [])];
    let best = -1, bestRank = 99, bestLen = Infinity;
    optionTexts.forEach((raw, i) => {
      const t = norm(raw);
      if (!t) return;
      let rank = 99;
      if (alts.includes(t)) rank = 0;
      else if (alts.some((a) => t.startsWith(a + " "))) rank = 1;
      else if (alts.some((a) => a.length >= 4 && t.startsWith(a))) rank = 2;
      if (rank < bestRank || (rank === bestRank && t.length < bestLen)) {
        best = i; bestRank = rank; bestLen = t.length;
      }
    });
    return bestRank < 99 ? best : -1;
  }

  // A combobox is usually an <input role="combobox">, so it lands in this
  // list and setValue() types straight into it — which is how "Richmond,
  // VA 23221" ended up displayed in a Yes/No dropdown. Comboboxes belong
  // to driveCombo(), which opens them and picks a real option; typing
  // into one sets text the widget never accepted as a selection.
  const fillables = () => [...document.querySelectorAll("input, textarea")]
    .filter((el) => el.offsetParent !== null
      && !["hidden", "submit", "button", "file", "radio", "checkbox"].includes(el.type)
      && el.getAttribute("role") !== "combobox"
      && el.getAttribute("aria-haspopup") !== "listbox"
      // react-select puts a hidden <input required aria-hidden="true">
      // beside every required dropdown, for the browser's own form
      // validation. It is a plain text input with the dropdown's label,
      // so it passed for the field itself: an answer typed into it
      // counted as filled while the visible dropdown stayed on
      // "Select...". Nothing a person can't see or tab to is a field.
      && el.getAttribute("aria-hidden") !== "true"
      && el.tabIndex !== -1
      && !el.closest(".iti")
      && !el.value);

  // ------------------------------------------------------------------
  // EEO / self-identification: these questions get a dedicated matcher.
  // Labels are classified into a category, and the option is chosen by
  // category-specific rules with yes/no polarity safety — never by fuzzy
  // text similarity. No confident match -> the question stays blank.
  // ------------------------------------------------------------------
  // norm() turns "don't" into "don t" — patterns match that form.
  const DECLINE_RX = /decline|don t wish|dont wish|do not wish|prefer not|do not want|rather not/;
  const EEO_LABELS = {
    authorized: /legally authorized|authorized to work|eligible to work|work authorization/,
    sponsorship: /sponsor|require.*visa|visa.*status/,
    veteran: /veteran/,
    disability: /disab/,
    hispanic: /hispanic|latino|latinx/,
    race: /\brace\b|ethnicit/,
    gender: /\bgender\b/,
  };
  const EEO_ORDER = ["authorized", "sponsorship", "veteran", "disability",
                     "hispanic", "race", "gender"];

  // opts are normalized option texts; returns an index or -1 (leave blank).
  function pickEEOOption(cat, value, opts, eeoAll) {
    const v = norm(value);
    const find = (rx) => opts.findIndex((o) => rx.test(o));
    if (DECLINE_RX.test(v)) return find(DECLINE_RX);
    if (cat === "veteran") {
      // Boards word this field a dozen ways: the full VEVRAA sentences,
      // terse "Not a protected veteran", or a plain Yes/No. Try the
      // specific phrasings first, then fall back to yes/no polarity, and
      // leave the field blank when nothing matches confidently.
      if (/\bnot\b/.test(v)) {
        const i = find(/\bam not\b|\bnot a protected\b|\bnot a veteran\b/);
        if (i >= 0) return i;
        return opts.findIndex((o) => /^no\b/.test(o) && !DECLINE_RX.test(o));
      }
      const i = opts.findIndex((o) => /protected veteran|\bveteran\b/.test(o)
        && !/\bnot\b/.test(o) && !DECLINE_RX.test(o));
      if (i >= 0) return i;
      return opts.findIndex((o) => /^yes\b/.test(o) && !DECLINE_RX.test(o));
    }
    if (cat === "authorized" || cat === "sponsorship"
        || cat === "hispanic" || cat === "disability") {
      // ^no\b will not match "none of the above"; "No, I do not have a
      // disability" norms to "no i do not have..." and matches.
      if (/^yes\b/.test(v)) return find(/^yes\b/);
      if (/^no\b/.test(v)) return find(/^no\b/);
      return -1;
    }
    if (cat === "gender") {
      const exact = opts.findIndex((o) => o === v);
      return exact >= 0 ? exact : opts.findIndex((o) => o.startsWith(v + " "));
    }
    if (cat === "race") {
      // Combined Race/Ethnicity dropdowns list "Hispanic or Latino" as an
      // option; when the user identified as Hispanic, that wins.
      const hisp = (eeoAll || []).find((e) => e.cat === "hispanic");
      if (hisp && /^yes\b/.test(norm(hisp.value))) {
        const i = find(/hispanic|latino/);
        if (i >= 0) return i;
      }
      const groups = [
        [/american indian|alaska/, /american indian|alaska/],
        [/\basian\b/, /\basian\b/],          // \b keeps "caucasian" out
        [/black|african american/, /black|african american/],
        [/hawaiian|pacific island/, /hawaiian|pacific island/],
        [/two or more|multiracial/, /two or more|multiracial/],
        [/\bwhite\b/, /\bwhite\b|caucasian/],
      ];
      for (const [vrx, orx] of groups) if (vrx.test(v)) return find(orx);
      return -1;
    }
    return -1;
  }

  function eeoControls() {
    const out = [];
    for (const sel of document.querySelectorAll("select")) {
      if (sel.offsetParent === null || sel.selectedIndex > 0) continue;
      out.push({ kind: "select", el: sel, label: norm(labelFor(sel)),
                 opts: [...sel.options].map((o) => norm(o.textContent)) });
    }
    const groups = new Map();
    for (const r of document.querySelectorAll("input[type='radio']")) {
      if (r.offsetParent === null) continue;
      const key = r.name || "anon";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    for (const radios of groups.values()) {
      if (radios.some((r) => r.checked)) continue;
      const fs = radios[0].closest("fieldset, [role='radiogroup'], ul, div");
      let glabel = fs?.querySelector("legend")?.textContent || "";
      if (!glabel) {
        const lbl = fs?.parentElement?.querySelector("label, legend, [class*='label']");
        if (lbl && !lbl.querySelector("input")) glabel = lbl.textContent;
      }
      out.push({
        kind: "radio", radios,
        label: norm(glabel || radios[0].name),
        opts: radios.map((r) =>
          norm(r.closest("label")?.textContent || labelFor(r) || r.value)),
      });
    }
    return out;
  }

  function fillEEO(eeo, done = new Set()) {
    const res = { count: 0, cats: new Set() };
    if (!eeo || !eeo.length) return res;
    for (const ctl of eeoControls()) {
      const cat = EEO_ORDER.find((c) => EEO_LABELS[c].test(ctl.label));
      if (!cat || done.has(cat)) continue;
      const entry = eeo.find((e) => e.cat === cat);
      if (!entry) continue;
      const i = pickEEOOption(cat, entry.value, ctl.opts, eeo);
      if (i < 0) continue;
      if (ctl.kind === "select") {
        ctl.el.value = ctl.el.options[i].value;
        ctl.el.dispatchEvent(new Event("change", { bubbles: true }));
      } else {
        ctl.radios[i].click();
      }
      res.count++;
      res.cats.add(cat);
    }
    return res;
  }

  // Custom dropdowns (react-select and kin — modern Greenhouse boards
  // render EEO questions this way): open the listbox with real mouse
  // events, pick the option, then VERIFY by reading the displayed value
  // back ([class*=single-value]; the inner input never mirrors it).
  // Unverified selections are not counted.
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const mouse = (el, type) => el.dispatchEvent(
    new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));

  // react-select — which Greenhouse uses — commits a choice on POINTER
  // events, not mouse ones. Sending only mousedown/mouseup/click opened
  // its dropdowns and then silently failed to select anything from them.
  // Verified on a live Greenhouse form: mouse events did nothing, the
  // same sequence as PointerEvent set the value first try.
  const pointer = (el, type) => el.dispatchEvent(new PointerEvent(type, {
    bubbles: true, cancelable: true, view: window,
    pointerId: 1, isPrimary: true, pointerType: "mouse",
  }));

  // These two sequences are NOT the same, and merging them broke both.
  // Verified against a live Greenhouse form, one sequence at a time.
  //
  // Opening takes no pointerup: react-select toggles on it, so a full
  // press opens the menu and immediately closes it again, after which
  // there are no options to find.
  const openControl = (el) => {
    el.focus?.();
    pointer(el, "pointerdown");
    mouse(el, "mousedown");
    mouse(el, "mouseup");
    if (typeof el.click === "function") el.click();
  };

  // Choosing takes pointer events and the click, and no mouse events.
  const chooseOption = (el) => {
    pointer(el, "pointerdown");
    pointer(el, "pointerup");
    if (typeof el.click === "function") el.click();
  };

  const visibleCombos = () => [...document.querySelectorAll(
    "[role='combobox'], button[aria-haspopup='listbox']")]
    .filter((el) => el.offsetParent !== null && !el.closest(".iti"));

  const comboDisplay = (el) => {
    // Walk UP from the element, never from the element itself. Greenhouse
    // runs react-select with classNamePrefix="select", so the input's own
    // class is "select__input" — and el.closest("[class*='select']")
    // therefore returned the input, inside which there is nothing to
    // find. The committed value lives in a sibling, ".select__single-value",
    // a couple of levels up. This never matched on any Greenhouse form.
    const VALUE_SEL = "[class*='single-value'],[class*='singleValue'],"
      + "[class*='selected-value']";
    // Walk up, but STOP as soon as the ancestor holds another control.
    // querySelector searches a whole subtree, so two levels up it starts
    // finding the neighbours' values: this read the phone widget's "+1"
    // as the Country selection, and read one dropdown's "Yes" as
    // another's — which then verified, and reported an empty field as
    // filled. A value only counts if it belongs to THIS control.
    for (let n = el.parentElement, d = 0; n && d < 5; n = n.parentElement, d++) {
      if (n.querySelectorAll("[role='combobox'],select,input[type='tel']").length > 1) break;
      const shown = n.querySelector(VALUE_SEL);
      if (shown?.textContent.trim()) return shown.textContent.trim();
    }
    const active = el.getAttribute("aria-activedescendant");
    const node = active && document.getElementById(active);
    if (node?.textContent.trim()) return node.textContent.trim();
    // NOT el.value for a combobox: that is the draft search text, so the
    // keyboard path would read back what it had just typed and verify
    // itself.
    if (el.getAttribute("role") === "combobox") return "";
    return (el.value || (el.tagName === "BUTTON" ? el.textContent : "") || "").trim();
  };

  /** Open a custom dropdown, let `choose(optionTexts)` pick an index, click
   *  it, and return the displayed value (or "" if nothing was chosen).
   *  Shared by the EEO pass and ordinary value fields — Workday-style
   *  forms render country/state/phone-type this way too. */
  async function driveCombo(el, choose) {
    if (el.disabled || el.getAttribute("aria-disabled") === "true") return "";
    const pre = comboDisplay(el);
    if (pre) return "";                     // already answered — never overwrite
    openControl(el);
    await sleep(400);   // listbox options can render lazily
    // Options from THIS dropdown's listbox only. A global query for
    // [role=option] returns every listbox on the page — that page keeps
    // hundreds of option nodes alive at once — so a Yes/No dropdown
    // asked for "Yes" was finding another dropdown's "Yes" and clicking
    // that instead, leaving its own field empty. Country never hit this
    // because "United States +1" happens to be unique on the page.
    //
    // aria-controls/aria-owns names the listbox; fall back to the
    // control's own container, and only then to the whole document.
    const ownedId = el.getAttribute("aria-controls")
      || el.getAttribute("aria-owns");
    let scope = ownedId && document.getElementById(ownedId);
    if (!scope) {
      for (let n = el.parentElement, d = 0; n && d < 5; n = n.parentElement, d++) {
        if (n.querySelectorAll("[role='combobox'],select").length > 1) break;
        if (n.querySelector("[role='option']")) { scope = n; break; }
      }
    }
    // Greenhouse pages carry ~230 hidden intl-tel-input options; visible
    // + non-.iti filtering is load-bearing here.
    const opts = [...(scope || document).querySelectorAll("[role='option']")]
      .filter((o) => o.offsetParent !== null && !o.closest(".iti"));
    const i = opts.length ? choose(opts.map((o) => norm(o.textContent))) : -1;
    console.log(`[prospector] driveCombo "${(labelFor(el) || "").trim().slice(0, 40)}"`,
      { preDisplay: pre, scope: scope ? (scope.id || scope.className || "found") : "document",
        options: opts.map((o) => o.textContent.trim()).slice(0, 6),
        chosen: i, expanded: el.getAttribute("aria-expanded") });
    if (i < 0) {   // nothing safe to pick — close and move on
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      mouse(document.body, "mousedown");
      return "";
    }
    const wanted = opts[i].textContent.trim();
    chooseOption(opts[i]);
    await sleep(250);
    let display = comboDisplay(el);
    console.log(`[prospector]   chose ${JSON.stringify(wanted)} -> `
      + `shows ${JSON.stringify(display)}`);
    // A control may show only part of what was chosen: the phone-country
    // widget shows "+1" for "United States +1". That is a committed
    // selection, and callers verifying the display against the VALUE
    // ("United States") were reporting it as a failure on a field that
    // had filled correctly. When the display agrees with the option just
    // chosen, report the option.
    if (display) {
      const d = norm(display), w = norm(wanted);
      return (d && (w.includes(d) || d.includes(w))) ? wanted : display;
    }

    // Clicking the option does nothing on some widgets — Greenhouse's
    // current form among them, where even a real trusted click leaves it
    // empty. Those listen to the keyboard instead: type to filter, then
    // commit the highlighted option. React only sees a typed value set
    // through the native setter, hence setValue.
    if (el.tagName === "INPUT" && !el.readOnly) {
      setValue(el, wanted);
      await sleep(450);
      for (const key of ["ArrowDown", "Enter"]) {
        for (const type of ["keydown", "keyup"]) {
          el.dispatchEvent(new KeyboardEvent(type, {
            key, code: key, bubbles: true, cancelable: true,
          }));
        }
        await sleep(150);
      }
      await sleep(250);
      display = comboDisplay(el);
      // Typing left text in the box and nothing committed it: clear it,
      // or the field looks answered while holding a value the widget
      // never accepted. That is how a city ended up displayed in a
      // Yes/No dropdown once already.
      if (!display && el.value) setValue(el, "");
    }
    return display;
  }

  async function fillEEOCombos(eeo, doneCats) {
    const res = { count: 0, cats: new Set() };
    if (!eeo || !eeo.length) return res;
    for (const el of visibleCombos()) {
      const cat = EEO_ORDER.find((c) => EEO_LABELS[c].test(norm(labelFor(el))));
      if (!cat || doneCats.has(cat) || res.cats.has(cat)) continue;
      const entry = eeo.find((e) => e.cat === cat);
      if (!entry) continue;
      const display = await driveCombo(
        el, (texts) => pickEEOOption(cat, entry.value, texts, eeo));
      // Verify: would our own picker have chosen what's now displayed?
      if (norm(display)
          && pickEEOOption(cat, entry.value, [norm(display)], eeo) === 0) {
        res.count++;
        res.cats.add(cat);
      }
    }
    return res;
  }

  /** Ordinary value fields rendered as custom dropdowns (Country, State,
   *  and friends on Workday-style forms), which the native <select> pass
   *  can't see at all. */
  // One line per dropdown, every run. A dropdown that fails silently is
  // indistinguishable from one nothing tried to fill — the box just
  // looks untouched either way — and guessing between those two from a
  // screenshot wasted a long time on a Greenhouse Country field.
  function reportCombos(values, filledKeys) {
    const rows = [...document.querySelectorAll(
      "[role='combobox'], button[aria-haspopup='listbox'], select")]
      .map((el) => {
        const label = (labelFor(el) || "").trim().replace(/\s+/g, " ");
        const hidden = el.offsetParent === null;
        const iti = !!el.closest(".iti");
        const match = values.find(({ field, value }) =>
          value && !filledKeys.has(fieldKey(field)) && labelMatches(field, label));
        // "(no kit field)" conflates three different failures. Split them:
        // byLabel ignores value and filledKeys, so a field that appears
        // here but not in `matched` was rejected for one of those two.
        const byLabel = values.filter((v) => labelMatches(v.field, label));
        const why = match ? "" : byLabel.map((v) => !v.value
          ? `${v.field}: empty value`
          : filledKeys.has(fieldKey(v.field))
            ? `${v.field}: already filled earlier`
            : `${v.field}: ???`).join("; ") || "no field matches this label";
        return {
          label: label.slice(0, 50) || "(no label)",
          tag: el.tagName.toLowerCase(),
          skipped: hidden ? "hidden" : iti ? "inside .iti" : "",
          matched: match ? match.field : "(no kit field)",
          why,
          shows: comboDisplay(el) || "",
        };
      });
    if (rows.length) console.table(rows);
    // The kit itself. "(no kit field)" above means no entry HERE matched
    // the label, and the only way to tell a matching bug from a missing
    // value is to see what the kit actually carries.
    console.log("[prospector] kit fields:",
                values.map((v) => v.field).join(" | ") || "(empty)");
  }

  async function fillValueCombos(values, filledKeys) {
    let count = 0;
    reportCombos(values, filledKeys);
    for (const el of visibleCombos()) {
      const label = labelFor(el);
      if (!norm(label)) continue;
      const match = values.find(({ field, value }) =>
        value && !filledKeys.has(fieldKey(field))
        && !/entered \(full text/.test(value)
        && labelMatches(field, label));
      if (!match) continue;
      const display = await driveCombo(
        el, (texts) => pickValueOption(texts, match.value));
      // Verify the same way: the shown value must be one our own picker
      // would have chosen for this value.
      if (norm(display) && pickValueOption([display], match.value) === 0) {
        count++;
        filledKeys.add(fieldKey(match.field));
      } else {
        // A dropdown that matched a field and still came out empty is
        // the one failure here with no visible trace — the box simply
        // looks untouched. Say which, and what it ended up showing.
        console.warn(`[prospector] dropdown "${label.trim().slice(0, 60)}" `
          + `matched "${match.field}" but did not take it `
          + `(showing ${JSON.stringify(display)})`);
      }
    }
    return count;
  }

  async function fillAll(pending) {
    let count = 0;
    const filledKeys = new Set();
    const values = [...(pending.values || [])];
    if (pending.letter) values.push({ field: "cover letter", value: pending.letter });
    for (const e of pending.needs || []) {
      if (e.suggestion) values.push({ field: e.field, value: e.suggestion });
    }

    const direct = {
      "first name": "#first_name", "last name": "#last_name",
      "email": "#email, input[name='email'], input[type='email']",
      "phone": "#phone, input[name='phone'], input[type='tel']",
      "full name": "input[name='name'], input[autocomplete='name']",
      "linkedin": "input[name*='linkedin' i], input[id*='linkedin' i], "
        + "input[placeholder*='linkedin' i], input[aria-label*='linkedin' i]",
      "website": "input[name*='website' i], input[name*='portfolio' i]",
      "location": "input[name='location']",
      "cover letter": "textarea[name*='cover'], #cover_letter_text, textarea[name='comments']",
    };
    // First VISIBLE, EMPTY match — plain querySelector was grabbing hidden
    // inputs (ATSes keep e.g. a hidden urls[LinkedIn] field alongside the
    // styled visible one) and "filling" them invisibly.
    const firstVisible = (sel) => [...document.querySelectorAll(sel)]
      .find((e) => e.offsetParent !== null && !e.value) || null;
    // Dropdowns go FIRST. A labelled dropdown is a more specific target
    // than any text box that happens to match the same words, and the
    // old order let one claim Country, mark the field used, and leave
    // the Country dropdown the form actually requires empty. Going first
    // also degrades the right way: a dropdown that fails adds nothing to
    // filledKeys, so the text pass below still gets its turn.
    count += await fillValueCombos(values, filledKeys);

    for (const { field, value } of values) {
      if (!value || /entered \(full text/.test(value) || field === "Resume") continue;
      const f = fieldKey(field);
      let el = null;
      for (const [key, sel] of Object.entries(direct)) {
        if (f.includes(key)) { el = firstVisible(sel); break; }
      }
      if (!el || el.value) {
        el = fillables().find((cand) => labelMatches(field, labelFor(cand))) || null;
      }
      if (el && !el.value) {
        setValue(el, value); count++; filledKeys.add(f); continue;
      }
      for (const sel of document.querySelectorAll("select")) {
        if (sel.offsetParent === null) continue;
        if (!labelMatches(field, labelFor(sel))) continue;
        const i = pickValueOption([...sel.options].map((o) => o.textContent), value);
        if (i >= 0) {
          sel.value = sel.options[i].value;
          sel.dispatchEvent(new Event("change", { bubbles: true }));
          count++; filledKeys.add(f);
        }
        break;
      }
    }
    // EEO questions reveal conditionally (answering Hispanic/Latino "No"
    // makes the race question appear, sometimes after a delay) — so fill
    // in ROUNDS: re-scan, fill what's new, wait for reveals to render.
    // Stop only after two consecutive rounds gain nothing, so a slow
    // reveal gets a second chance instead of ending the loop.
    const eeoDone = new Set();
    let emptyRounds = 0;
    for (let round = 0; round < 5 && emptyRounds < 2; round++) {
      const native = fillEEO(pending.eeo, eeoDone);
      for (const c of native.cats) eeoDone.add(c);
      const combo = await fillEEOCombos(pending.eeo, eeoDone);
      for (const c of combo.cats) eeoDone.add(c);
      const gained = native.count + combo.count;
      count += gained;
      emptyRounds = gained ? 0 : emptyRounds + 1;
      await sleep(500);
    }
    for (const c of eeoDone) filledKeys.add("eeo " + c);

    // Sensitive questions asked as FREE TEXT. The EEO passes above only
    // drive selects, radios and comboboxes, and labelMatches refuses to
    // put a generic kit value into a label mentioning visas or veterans —
    // correct, since those answers are not interchangeable. The result
    // was that a plain text box reading "Will you now or in the future
    // require an employer sponsored work visa?" could never be answered
    // at all, though the profile says exactly that.
    //
    // Only the EEO kit feeds these, matched by the same category rules
    // the dropdowns use, so the answer is the one the user actually gave.
    for (const el of fillables()) {
      if (el.value) continue;
      const label = norm(labelFor(el));
      const cat = EEO_ORDER.find((c) => EEO_LABELS[c].test(label));
      if (!cat) continue;
      const entry = (pending.eeo || []).find((e) => e.cat === cat);
      if (!entry || !entry.value) continue;
      setValue(el, entry.value);
      count++;
      filledKeys.add("eeo text " + cat);
    }

    count += await askEngine(pending);
    return { count, filledKeys };
  }

  // ------------------------------------------------------------------
  // Last resort: ask the engine about the questions no rule could match.
  //
  // Every pass above is deterministic — a field is filled because a rule
  // says which profile value belongs in it. That covers the fields forms
  // have in common and nothing else, so a form asking "Relevant
  // certifications" or "Why do you want to work here?" came back blank
  // however much the profile knew.
  //
  // The engine answers from stated facts only and omits whatever they do
  // not cover, so an unanswerable question stays blank rather than being
  // guessed at. Demographic, legal and consent questions are dropped
  // server-side before the model sees them: those already have a
  // verified path from the profile, and a model must never be the thing
  // that invents one.
  // ------------------------------------------------------------------
  const ENGINE_MAX = 25;

  // The engine answers a question, not a control: asked "Do you reside in
  // one of the fifty United States?" it replies "Yes, I reside in one of
  // the fifty United States." — which matches no option in a Yes/No
  // dropdown, so the field stayed blank while the log said it had been
  // answered. Country ("United States") and work authorization ("Yes")
  // came back as bare values and always worked, which is why this looked
  // like one broken widget rather than a shape mismatch.
  function pickAnswerOption(optionTexts, value) {
    const lead = /^\s*(yes|no)\b/i.exec(value);
    for (const candidate of lead ? [value, lead[1]] : [value]) {
      const i = pickValueOption(optionTexts, candidate);
      if (i >= 0) return i;
    }
    return -1;
  }

  async function askEngine(pending) {
    if (!pending.idToken || !pending.appId || !pending.project) return 0;
    // Text boxes, dropdowns and native selects alike. Restricting this
    // to text boxes left questions like "Do you reside in one of the
    // fifty United States?" permanently blank: no kit field names them,
    // so no rule reaches them, and as a combobox the model never saw
    // them either. An answer is applied the way that control accepts
    // one — typed, or chosen from its options.
    // Dropdowns first, for the same reason the kit pass runs them first:
    // labels are deduplicated below and the first claim wins, so a stray
    // text input sharing a dropdown's label must not get there before
    // the dropdown does.
    const open = [];
    for (const el of visibleCombos()) {
      if (!comboDisplay(el)) open.push({ el, kind: "combo" });
    }
    for (const el of document.querySelectorAll("select")) {
      if (el.offsetParent !== null && el.selectedIndex <= 0) {
        open.push({ el, kind: "select" });
      }
    }
    for (const el of fillables()) {
      if (!el.value) open.push({ el, kind: "text" });
    }
    if (!open.length) return 0;
    // Longer labels first: a long question is the kind a rule cannot
    // match and the model can, and the cap is small.
    const byLabel = new Map();
    for (const item of open) {
      const label = labelFor(item.el).trim().replace(/\s+/g, " ");
      if (!norm(label) || label.length > 300 || byLabel.has(label)) continue;
      byLabel.set(label, item);
    }
    const labels = [...byLabel.keys()]
      .sort((a, b) => b.length - a.length).slice(0, ENGINE_MAX);
    if (!labels.length) return 0;

    // The fetch runs in the service worker, not here. A content script's
    // fetch is bound by the HOST PAGE's CORS policy, so calling the
    // function from this context is refused by the job site; the worker
    // has host_permissions and is not.
    let answers;
    try {
      const reply = await chrome.runtime.sendMessage({
        kind: "answer_fields", project: pending.project,
        idToken: pending.idToken, appId: pending.appId, fields: labels,
      });
      if (!reply || reply.error) {
        console.warn("[prospector] engine answers unavailable:",
                     reply?.error || "no reply");
        return 0;
      }
      answers = reply.answers || {};
    } catch (e) {
      // Offline, token expired, worker asleep. Everything filled above
      // stands; this pass never blocks the form.
      console.warn("[prospector] engine answers unavailable:", e.message);
      return 0;
    }

    // Three numbers that separate the three ways this comes out empty:
    // nothing was asked, the engine declined to answer, or an answer
    // came back and the control refused it.
    // The engine is asked to copy each label verbatim as its key, and
    // mostly does — but a trailing "*", a stray space or a smart
    // apostrophe is enough to miss an exact lookup, and the answer was
    // then dropped without a word. That is how a correctly answered
    // question came back as an empty field with nothing in the log.
    const byNorm = new Map();
    for (const [label, item] of byLabel) byNorm.set(norm(label), item);

    const applied = [];
    let n = 0;
    for (const [label, value] of Object.entries(answers)) {
      const item = byLabel.get(label) || byNorm.get(norm(label));
      if (!value) continue;
      if (!item) {
        console.warn(`[prospector] engine answered "${label.slice(0, 60)}" `
          + `but no field on the page has that label`);
        continue;
      }
      const { el, kind } = item;
      if (kind === "text") {
        if (el.value) continue;
        setValue(el, value);
        n++;
      } else if (kind === "select") {
        // Only ever an option the control actually offers. A model's
        // "Yes" has to BE one of the choices, not become one.
        const i = pickAnswerOption([...el.options].map((o) => o.textContent), value);
        if (i < 0) continue;
        el.value = el.options[i].value;
        el.dispatchEvent(new Event("change", { bubbles: true }));
        n++;
      } else {
        const display = await driveCombo(
          el, (texts) => pickAnswerOption(texts, value));
        // Same verification the kit-driven combos get: what is shown has
        // to be what our own picker would have chosen.
        if (norm(display) && pickAnswerOption([display], value) === 0) {
          n++;
        } else {
          console.warn(`[prospector] engine answered "${label.slice(0, 50)}" `
            + `with ${JSON.stringify(value)} but the dropdown did not take it `
            + `(showing ${JSON.stringify(display)})`);
          continue;
        }
      }
      applied.push(label.slice(0, 40));
    }
    // Plain text, not an object: the console collapses an object and the
    // unanswered list is the whole point of this line.
    const unanswered = labels.filter((l) => !(l in answers));
    console.log(`[prospector] engine: asked ${labels.length}, `
      + `answered ${Object.keys(answers).length}, filled ${n}`
      + (unanswered.length
          ? `\n  unanswered: ${unanswered.map((l) => l.slice(0, 60)).join(" // ")}`
          : ""));
    return n;
  }

  // ------------------------------------------------------------------
  // Child frames: no UI. Fill on request from the top-frame panel.
  // ------------------------------------------------------------------
  if (window !== window.top) {
    window.addEventListener("message", async (ev) => {
      if (ev.data?.type !== "JOB_ENGINE_FILL") return;
      try {
        const { pending } = await chrome.storage.local.get("pending");
        if (!pending) return;
        const { count } = await fillAll(pending);
        window.top.postMessage({ type: "JOB_ENGINE_FILL_RESULT", count }, "*");
      } catch { /* extension context gone — nothing to do */ }
    });
    return;
  }

  // ------------------------------------------------------------------
  // Top frame: the panel.
  // ------------------------------------------------------------------
  const P = { bg: "#1d2026", alt: "#23262d", border: "#2f343c", text: "#e2e4e9",
              muted: "#9aa1ad", accent: "#6f9ff3", warn: "#e0b34c" };
  let panel = null;
  let host = null;   // shadow host in the page; the panel lives inside it
  let keepAlive = null;
  let resetForNewPage = () => {};   // rebound by showPanel

  function dismiss({ stopFollowing = false } = {}) {
    clearInterval(keepAlive);
    keepAlive = null;
    host?.remove();
    host = null;
    panel = null;
    // Closing the panel is a decision, not a blink: without this the next
    // navigation in a followed tab summons it straight back.
    if (stopFollowing) {
      try { chrome.runtime.sendMessage({ kind: "unfollow" }); } catch { /* gone */ }
    }
  }

  // Drag by the header: the panel is pinned top-right, which is exactly
  // where some application forms put their own content.
  function makeDraggable(handle) {
    handle.addEventListener("mousedown", (e) => {
      if (e.target.tagName === "BUTTON") return;
      const rect = panel.getBoundingClientRect();
      const dx = e.clientX - rect.left, dy = e.clientY - rect.top;
      const move = (ev) => {
        panel.style.left = `${Math.max(0, ev.clientX - dx)}px`;
        panel.style.top = `${Math.max(0, ev.clientY - dy)}px`;
        panel.style.right = "auto";
      };
      const up = () => {
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup", up);
      };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
      e.preventDefault();
    });
  }

  function showPanel(pending, kitOnly = false) {
    dismiss();   // a fresh summon always rebuilds

    // The panel lives in a shadow root. A page's CSS cannot select into
    // one, and `all: initial` on the host stops inherited properties
    // (font, line-height, color) crossing the boundary — the panel used
    // to pick up whatever a site did to bare <div>s, and one site that
    // zeroes line-height collapsed every label on top of its value.
    host = document.createElement("div");
    host.style.cssText = "all: initial";
    const shadow = host.attachShadow({ mode: "open" });
    const isolate = document.createElement("style");
    isolate.textContent = ":host{all:initial}*{box-sizing:border-box;"
      + "margin:0;padding:0;font:inherit;color:inherit;line-height:inherit}";
    shadow.append(isolate);

    panel = document.createElement("div");
    shadow.append(panel);
    panel.style.cssText = `position:fixed;top:16px;right:16px;width:320px;max-height:80vh;
      overflow-y:auto;z-index:2147483647;background:${P.bg};color:${P.text};
      border:1px solid ${P.border};border-radius:10px;padding:14px;
      font:13px/1.45 system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.5)`;

    // SPA pages re-render aggressively and can sweep the panel out. They
    // also change PAGE without reloading (Workday-style wizards: each
    // step is a route change), which used to leave the panel showing the
    // previous step's checkmarks and "Filled 7 fields" — stale advice
    // about a form that is no longer on screen.
    let lastUrl = location.href;
    keepAlive = setInterval(() => {
      if (host && !document.documentElement.contains(host)) {
        (document.body || document.documentElement).append(host);
      }
      if (panel && location.href !== lastUrl) {
        lastUrl = location.href;
        resetForNewPage();
      }
    }, 800);

    const rowRegistry = [];
    const row = (label, value, key) => {
      const div = document.createElement("div");
      div.style.cssText = `margin:6px 0;padding:6px 8px;background:${P.alt};border-radius:6px`;
      const name = document.createElement("div");
      name.textContent = label;
      name.style.cssText = `color:${P.muted};font-size:11px`;
      rowRegistry.push({ key: key || fieldKey(label), div, name });
      const val = document.createElement("div");
      val.textContent = value.length > 90 ? value.slice(0, 90) + "…" : value;
      const copy = document.createElement("button");
      copy.textContent = "copy";
      copy.style.cssText = `float:right;background:none;border:1px solid ${P.border};
        color:${P.accent};border-radius:4px;cursor:pointer;font-size:11px;padding:1px 8px`;
      copy.onclick = () => {
        navigator.clipboard.writeText(value);
        copy.textContent = "copied ✓";
        setTimeout(() => { copy.textContent = "copy"; }, 1500);
      };
      div.append(copy, name, val);
      return div;
    };

    const close = document.createElement("button");
    close.textContent = "✕";
    close.style.cssText = `float:right;background:none;border:none;color:${P.muted};cursor:pointer;font-size:14px`;
    close.onclick = () => dismiss({ stopFollowing: true });
    const h = document.createElement("div");
    h.innerHTML = `<strong>Prospector autofill</strong>`
      + ` <span style="color:${P.muted};font-size:11px">v`
      + `${chrome.runtime.getManifest().version}</span>`
      + ` <span style="color:${P.muted};font-size:11px">· drag to move</span>`;
    h.style.cursor = "move";
    makeDraggable(h);
    const sub = document.createElement("div");
    sub.textContent = kitOnly
      ? "Your standard details (this isn't the loaded job)"
      : `${pending.title || ""} @ ${pending.company || ""}`;
    sub.style.cssText = `color:${P.muted};margin:2px 0 10px`;
    panel.append(close, h, sub);

    // Whose answers are these? Two different situations, and conflating
    // them is how a cover letter for one job lands in another's form.
    if (kitOnly) {
      const note = document.createElement("div");
      note.textContent = "This page isn't the job loaded in Prospector, so "
        + "only your personal details and self-identification are offered — "
        + "no cover letter, no job-specific answers.";
      note.style.cssText = `color:${P.warn};font-size:11.5px;margin:-6px 0 10px;`
        + `border-left:3px solid ${P.warn};padding-left:8px`;
      panel.append(note);
    } else {
      try {
        const tail = (u) => new URL(u).hostname.split(".").slice(-2).join(".");
        if (tail(pending.url) !== tail(location.href)) {
          const note = document.createElement("div");
          note.textContent = `Answers loaded from ${tail(pending.url)} — check they suit this form.`;
          note.style.cssText = `color:${P.warn};font-size:11.5px;margin:-6px 0 10px`;
          panel.append(note);
        }
      } catch { /* unparseable URL — skip the note */ }
    }

    const fillBtn = document.createElement("button");
    fillBtn.textContent = "Fill this form";
    fillBtn.style.cssText = `width:100%;padding:9px;background:${P.accent};color:#10131a;
      border:none;border-radius:6px;font-weight:600;cursor:pointer;margin-bottom:6px`;
    const status = document.createElement("div");
    status.style.cssText = `color:${P.muted};margin-bottom:8px`;

    // Called when the page changes under the panel (SPA route change, or
    // a step in a multi-page application): drop the previous page's
    // checkmarks so every row is offered again for THIS form.
    resetForNewPage = () => {
      status.textContent = "New page — click Fill this form to fill this step.";
      status.style.color = P.accent;
      for (const r of rowRegistry) {
        r.name.textContent = r.name.textContent.replace(/^✓ /, "");
        r.div.style.opacity = "1";
      }
    };

    fillBtn.onclick = async () => {
      status.style.color = P.muted;
      status.textContent = "Filling…";
      const { count, filledKeys } = await fillAll(pending);
      let frameCount = 0;
      const render = () => {
        const total = count + frameCount;
        status.textContent = `Filled ${total} field${total === 1 ? "" : "s"}`
          + (frameCount ? ` (${frameCount} in the embedded form)` : "")
          + ` — review everything, attach your resume by hand, then click the`
          + ` page's own Submit.`;
      };
      const collect = (ev) => {
        if (ev.data?.type !== "JOB_ENGINE_FILL_RESULT") return;
        frameCount += ev.data.count || 0;
        render();
      };
      window.addEventListener("message", collect);
      for (const f of document.querySelectorAll("iframe")) {
        try { f.contentWindow.postMessage({ type: "JOB_ENGINE_FILL" }, "*"); }
        catch { /* cross-origin contentWindow access — ignore */ }
      }
      // Combobox driving is slow by design (open, settle, pick, verify) —
      // give embedded frames time to finish reporting.
      setTimeout(() => window.removeEventListener("message", collect), 10000);
      render();
      for (const r of rowRegistry) {
        if (filledKeys.has(r.key) && !r.name.textContent.startsWith("✓")) {
          r.name.textContent = "✓ " + r.name.textContent;
          r.div.style.opacity = "0.55";
        }
      }
    };

    panel.append(fillBtn, status);

    if (pending.resumeUrl) {
      const rl = document.createElement("a");
      rl.href = pending.resumeUrl;
      rl.target = "_blank";
      rl.rel = "noreferrer";
      rl.textContent = "Download the tailored resume ↗ — then attach it to the form";
      rl.style.cssText = `display:block;color:${P.accent};margin-bottom:8px;text-decoration:underline`;
      panel.append(rl);
    }

    const needs = pending.needs || [];
    const known = needs.filter((e) => e.suggestion);
    const yours = needs.filter((e) => !e.suggestion);
    if (known.length) {
      const t = document.createElement("div");
      t.textContent = `Known answers — Fill will try these (${known.length}):`;
      t.style.cssText = `color:${P.accent};font-weight:600;margin-top:8px`;
      panel.append(t);
      for (const e of known) {
        panel.append(row(e.field.replace(/\s*\(could not verify selection\)/, ""),
                         e.suggestion));
      }
    }
    if ((pending.eeo || []).length) {
      const t = document.createElement("div");
      t.textContent = "Self-identification — filled where the form allows:";
      t.style.cssText = `color:${P.accent};font-weight:600;margin-top:8px`;
      panel.append(t);
      for (const e of pending.eeo) panel.append(row(e.field, e.value, "eeo " + e.cat));
    }
    if (yours.length) {
      const t = document.createElement("div");
      t.textContent = `Only you can answer (${yours.length}):`;
      t.style.cssText = `color:${P.warn};font-weight:600;margin-top:8px`;
      panel.append(t);
      for (const e of yours) panel.append(row(e.field, "(your call)"));
    }
    const values = pending.values || [];
    if (values.length || pending.letter) {
      const t = document.createElement("div");
      t.textContent = "Prepared values:";
      t.style.cssText = `color:${P.muted};font-weight:600;margin-top:10px`;
      panel.append(t);
      if (pending.letter) panel.append(row("Cover letter", pending.letter));
      for (const e of values) {
        if (e.value && !/entered \(full text/.test(e.value)) panel.append(row(e.field, e.value));
      }
    }
    for (const e of pending.answers || []) panel.append(row(e.field, e.value));

    const clear = document.createElement("button");
    clear.textContent = "Done with this job (clear)";
    clear.style.cssText = `width:100%;margin-top:10px;padding:6px;background:none;
      border:1px solid ${P.border};color:${P.muted};border-radius:6px;cursor:pointer`;
    clear.onclick = () => chrome.runtime.sendMessage({ kind: "clear" }, dismiss);
    panel.append(clear);

    (document.body || document.documentElement).append(host);
    // Ask the background to keep showing the panel as this tab navigates:
    // "Apply now" usually leaves the job's own domain, and the automatic
    // appearance below can't match a domain it has never heard of.
    try { chrome.runtime.sendMessage({ kind: "follow_me" }); } catch { /* gone */ }
  }

  // Summoned explicitly (toolbar button / right-click): no domain check —
  // the click IS the intent, and the whole point is pages we couldn't have
  // matched automatically.
  chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
    if (msg?.kind !== "show_panel") return;
    chrome.storage.local.get(["pending", "kit"]).then(({ pending, kit }) => {
      // Does the loaded job belong on THIS page? Yes if the domain
      // matches, or if we followed this tab here from that job (the
      // apply-now hop). Otherwise the user found this job themselves, and
      // only the job-independent kit applies — offering another job's
      // cover letter here is how the wrong letter gets submitted.
      let sameJob = false;
      try {
        const tail = (u) => new URL(u).hostname.split(".").slice(-2).join(".");
        sameJob = !!pending?.url && tail(pending.url) === tail(location.href);
      } catch { /* unparseable — treat as different */ }
      if (pending?.url && (sameJob || msg.followed)) {
        showPanel(pending);
        respond({ shown: true });
      } else if (kit && ((kit.values || []).length || (kit.eeo || []).length)) {
        showPanel({ values: kit.values || [], eeo: kit.eeo || [],
                    needs: [], answers: [], letter: "", url: location.href },
                  true);
        respond({ shown: true });
      } else {
        respond({ shown: false });
      }
    });
    return true;   // async respond
  });

  // Automatic appearance on the job's own site.
  (async function () {
    const { pending } = await chrome.storage.local.get("pending");
    if (!pending || !pending.url) return;
    let targetHost;
    try { targetHost = new URL(pending.url).hostname; } catch { return; }
    const tail = (h) => h.split(".").slice(-2).join(".");
    if (tail(location.hostname) !== tail(targetHost)) {
      console.log(`[job-engine] autofill payload is for ${targetHost}; this is`
        + ` ${location.hostname} — click the toolbar button to show it here`);
      return;
    }
    showPanel(pending);
  })();
})();
