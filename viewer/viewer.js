// The renderer. Runs in the browser, over the JSON embedded in the page.
//
// Every function here is pure: messages in, HTML strings out. Nothing touches
// a file or a global beyond the element it is handed, so the whole thing can
// be tested under Node as well as run in a page.

var CH = (function () {
  "use strict";

  // ── text ──────────────────────────────────────────────────────────

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
  }

  function cap(s, n) {
    s = s == null ? "" : String(s);
    // Cut once already, as parse.js cuts a tool's output and thinking: the
    // count it gave is kept, and what is cut here is added to it. Taken for
    // text, the mark was cut off and the page said a few dozen characters
    // were left of tens of thousands.
    var more = 0, mark = /\n…\[truncated, (\d+) more characters\]$/.exec(s);
    if (mark) { more = Number(mark[1]); s = s.slice(0, mark.index); }
    // Count code points, not UTF-16 units: Python does, and slicing by units
    // can cut an emoji in half and leave a lone surrogate behind.
    var chars = Array.from(s);
    if (chars.length <= n) return more ? s + mark[0] : s;
    return chars.slice(0, n).join("") +
           "\n…[truncated, " + (chars.length - n + more) + " more characters]";
  }

  function when(ts) {
    if (!ts) return "";
    var d = new Date(ts);
    if (isNaN(d.getTime())) return "";
    return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
  }

  // Escape first, then put back the two inline marks worth having.
  function inline(text) {
    var t = esc(text);
    t = t.replace(/`([^`\n]+)`/g, '<code class="ic">$1</code>');
    t = t.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    return t;
  }

  // A Markdown pipe table: a header row, a row of dashes, then rows. The
  // dashes say how each column is aligned. A pipe written \| stays a pipe.
  var TROW = /^\s*\|.*\|\s*$/;
  var TSEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  function cells(line) {
    return line.trim().replace(/^\|/, "").replace(/\|$/, "").replace(/\\\|/g, "\u0001")
      .split("|").map(function (c) { return c.replace(/\u0001/g, "|").trim(); });
  }
  // A cell that is a figure: a count, an amount, a percentage, a size or a
  // time — "1,234", "$38.20", "-4.5 %", "12 k", "3.2 MB", "850 ms", "×2".
  // Bold or code marks around it are looked through; a dash is no value.
  var NUMBER = /^[+\-−±~≈<>≤≥]?\s*[$€£¥₣]?\s*\d[\d,'’.   ]*(\s*(%|‰|[kKMBGT]i?B?|bytes?|tokens?|ms|s|sec|min|h|d|x|×|[$€£¥]|USD|EUR|CHF|GBP))?$/;
  var BLANK = /^(|-|—|–|n\/a|\?)$/i;
  function bare(c) { return c.replace(/^\*\*(.*)\*\*$/, "$1").replace(/^`(.*)`$/, "$1").trim(); }
  function table(lines) {
    var body = lines.slice(2).map(cells), head = cells(lines[0]);
    var align = cells(lines[1]).map(function (c, i) {
      var l = c.charAt(0) === ":", r = c.charAt(c.length - 1) === ":";
      if (l && r) return ' class="ac"';
      if (r) return ' class="ar"';
      if (l) return "";
      // Not aligned by the writer: a column of figures alone is set to the
      // right, so its digits line up.
      var seen = 0;
      for (var k = 0; k < body.length; k++) {
        var v = bare(body[k][i] == null ? "" : body[k][i]);
        if (BLANK.test(v)) continue;
        if (!NUMBER.test(v)) return "";
        seen++;
      }
      return seen ? ' class="ar num"' : "";
    });
    function tr(row, tag) {
      return "<tr>" + row.map(function (c, i) {
        return "<" + tag + (align[i] || "") + ">" + inline(c) + "</" + tag + ">";
      }).join("") + "</tr>";
    }
    return '<div class="tbl"><table class="md"><thead>' + tr(head, "th") + "</thead><tbody>" +
      body.map(function (r) { return tr(r, "td"); }).join("") + "</tbody></table></div>";
  }
  function isTableAt(lines, i) {
    return TROW.test(lines[i]) && i + 1 < lines.length && TSEP.test(lines[i + 1]) &&
           cells(lines[i]).length === cells(lines[i + 1]).length;
  }

  // What someone typed, as they typed it, but for its pipe tables, which
  // are drawn as tables. A table inside a fenced block stays as it is
  // written. Without a table, the one box it always was.
  function typed(text) {
    text = String(text == null ? "" : text);
    if (text.indexOf("|") < 0) return '<div class="t">' + esc(text) + "</div>";
    var lines = text.split("\n"), out = [], buf = [], fence = false, found = false;
    function put() {
      while (buf.length && !buf[buf.length - 1].trim()) buf.pop();
      if (buf.length) out.push('<div class="t">' + esc(buf.join("\n")) + "</div>");
      buf = [];
    }
    for (var i = 0; i < lines.length; i++) {
      if (/^\s*```/.test(lines[i])) fence = !fence;
      if (!fence && isTableAt(lines, i)) {
        found = true;
        put();
        var rows = [lines[i], lines[++i]];
        while (i + 1 < lines.length && TROW.test(lines[i + 1])) rows.push(lines[++i]);
        out.push(table(rows));
        while (i + 1 < lines.length && !lines[i + 1].trim()) i++;
        continue;
      }
      if (!buf.length && found && !lines[i].trim()) continue;
      buf.push(lines[i]);
    }
    if (!found) return '<div class="t">' + esc(text) + "</div>";
    put();
    return out.join("");
  }

  // Headings, bullet lists, pipe tables, and paragraphs that keep their line
  // breaks. Deliberately not a Markdown engine: the terminal does not render
  // one either, and a half-working one would misrepresent what was said.
  function prose(text) {
    var out = [], para = [], items = [];

    function flushPara() {
      if (para.length) {
        out.push('<div class="t">' + inline(para.join("\n")) + "</div>");
        para = [];
      }
    }
    function flush() {
      if (items.length) {
        out.push("<ul>" + items.map(function (i) {
          return "<li>" + inline(i) + "</li>";
        }).join("") + "</ul>");
        items = [];
      }
      flushPara();
    }

    var lines = String(text == null ? "" : text).split("\n");
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var h = /^(#{1,6})\s+(.*)$/.exec(line);
      var b = /^\s*[-*]\s+(.+)$/.exec(line);
      if (isTableAt(lines, i)) {
        // The blank lines around a table are its margins, not empty lines.
        while (para.length && !para[para.length - 1].trim()) para.pop();
        flush();
        var rows = [line, lines[++i]];
        while (i + 1 < lines.length && TROW.test(lines[i + 1])) rows.push(lines[++i]);
        out.push(table(rows));
        if (i + 1 < lines.length && !lines[i + 1].trim()) i++;
      } else if (h) {
        flush();
        out.push('<div class="h">' + inline(h[2]) + "</div>");
      } else if (b) {
        flushPara();
        items.push(b[1]);
      } else {
        if (items.length && line.trim()) flush();
        else if (items.length) continue;
        para.push(line);
      }
    }
    flush();
    return out.join("");
  }

  // Fenced code blocks become <pre>; everything else goes through prose().
  function markdownish(text) {
    text = String(text == null ? "" : text);
    var out = [], re = /```(\w*)\n([\s\S]*?)```/g, last = 0, m;
    while ((m = re.exec(text)) !== null) {
      var before = text.slice(last, m.index);
      if (before.trim()) out.push(prose(before.replace(/^\n+|\n+$/g, "")));
      out.push('<pre class="code">' + esc(m[2]) + "</pre>");
      last = m.index + m[0].length;
    }
    var tail = text.slice(last);
    if (tail.trim()) out.push(prose(tail.replace(/^\n+|\n+$/g, "")));
    return out.join("") || prose(text);
  }

  // ── a sub-agent's report ──────────────────────────────────────────
  // What Claude Code hands the session when an agent it started is done:
  // one <task-notification> block per agent, its tags each a field. The
  // result is the agent's own words, Markdown as Claude's are; the rest is
  // bookkeeping. A tag missing is a field left out, never an error.
  function tag(block, name, whole) {
    var open = "<" + name + ">", close = "</" + name + ">";
    var a = block.indexOf(open);
    if (a < 0) return null;
    var b = whole ? block.lastIndexOf(close) : block.indexOf(close, a);
    if (b < a) return null;
    return block.slice(a + open.length, b);
  }
  function reportsOf(text) {
    var out = [], re = /<task-notification>([\s\S]*?)<\/task-notification>/g, m;
    text = String(text == null ? "" : text);
    // The result is the agent's text and can hold anything, its own tags
    // too: each block runs to the last close before the next block.
    var starts = [];
    while ((m = re.exec(text)) !== null) starts.push(m.index);
    starts.forEach(function (s, k) {
      var end = k + 1 < starts.length ? starts[k + 1] : text.length;
      var chunk = text.slice(s, end), close = chunk.lastIndexOf("</task-notification>");
      var b = chunk.slice("<task-notification>".length, close < 0 ? chunk.length : close);
      var res = tag(b, "result", true);
      // The fields are read from what is outside the result.
      var rest = res === null ? b : b.replace("<result>" + res + "</result>", "");
      var usage = tag(rest, "usage") || "";
      out.push({
        status: (tag(rest, "status") || "").trim(), summary: (tag(rest, "summary") || "").trim(),
        note: (tag(rest, "note") || "").trim(), result: res === null ? "" : res.replace(/^\n+|\s+$/g, ""),
        task: (tag(rest, "task-id") || "").trim(), tool: (tag(rest, "tool-use-id") || "").trim(),
        file: (tag(rest, "output-file") || "").trim(), diag: (tag(rest, "diagnostics") || "").trim(),
        tokens: (tag(usage, "subagent_tokens") || tag(usage, "total_tokens") || "").trim(),
        uses: (tag(usage, "tool_uses") || "").trim(), ms: (tag(usage, "duration_ms") || "").trim(),
        usage: usage.indexOf("<") < 0 ? usage.trim() : ""
      });
    });
    return out;
  }
  function span(ms) {
    var s = Math.round(Number(ms) / 1000);
    if (!isFinite(s)) return "";
    if (s < 60) return s + " s";
    var m = Math.floor(s / 60);
    return m < 60 ? m + " min " + (s % 60) + " s" : Math.floor(m / 60) + " h " + (m % 60) + " min";
  }
  var STATUS_CLASS = { completed: "ok", failed: "bad", killed: "bad", stopped: "warn", cancelled: "warn" };
  function renderReport(text) {
    var list = reportsOf(text);
    // Not the shape it should be: shown as it is, folded.
    if (!list.length) return '<pre class="code out">' + esc(text) + "</pre>";
    return list.map(function (r) {
      var facts = [];
      if (r.tokens && /^\d+$/.test(r.tokens)) facts.push(fmtTokens(+r.tokens) + " tokens");
      if (r.uses && /^\d+$/.test(r.uses)) facts.push(plural(+r.uses, "tool use"));
      if (r.ms && /^\d+$/.test(r.ms)) facts.push(span(r.ms));
      if (r.usage) facts.push(r.usage);
      var meta = [];
      if (r.note) meta.push('<div class="rpn">' + esc(r.note) + "</div>");
      if (r.diag) meta.push('<div class="rpn">' + esc(r.diag) + "</div>");
      [["task", r.task], ["tool use", r.tool], ["output", r.file]].forEach(function (kv) {
        if (kv[1]) meta.push('<div class="rpk"><span>' + kv[0] + '</span><code class="ic">' + esc(kv[1]) + "</code></div>");
      });
      return '<div class="rp"><div class="rph">' +
        (r.status ? '<span class="rps ' + (STATUS_CLASS[r.status] || "") + '">' + esc(r.status) + "</span>" : "") +
        '<span class="rpt">' + inline(r.summary || "Agent report") + "</span>" +
        (facts.length ? '<span class="rpf">' + esc(facts.join(" · ")) + "</span>" : "") + "</div>" +
        (r.result ? '<div class="rpb">' + markdownish(r.result) + "</div>" : "") +
        (meta.length ? '<details class="rpm"><summary>details</summary>' + meta.join("") + "</details>" : "") +
        "</div>";
    }).join("");
  }

  // ── diff ──────────────────────────────────────────────────────────

  // Longest common subsequence over lines. The strings being diffed are the
  // arguments of one Edit — a median of 13 lines, 125 at the worst — so the
  // quadratic table is a few thousand cells and the simple algorithm is the
  // right one. Returns operations in order: the edit script.
  //
  // But one Edit can rewrite a whole file: thousands of lines on each side
  // made a table of tens of millions of cells, which froze the page for
  // seconds and took most of a gigabyte. So the lines the two share at the
  // start and the end are taken as they are, and the table is made only for
  // what is between, and only up to DIFF_CELLS cells; past that, what is
  // between is shown as taken out and put back whole, which is still a true
  // diff, only a less tidy one. ops.cells says how many were filled.
  var DIFF_CELLS = 2000000;
  function diffOps(a, b) {
    var n = a.length, m = b.length, i, j, ops = [];
    var head = 0, tail = 0;
    while (head < n && head < m && a[head] === b[head]) head++;
    while (tail < n - head && tail < m - head && a[n - 1 - tail] === b[m - 1 - tail]) tail++;
    for (i = 0; i < head; i++) ops.push({ op: " ", text: a[i] });
    var an = n - head - tail, bm = m - head - tail, cells = 0;
    if (an && bm && (an + 1) * (bm + 1) <= DIFF_CELLS) {
      // One flat table of whole numbers: a row is bm + 1 cells.
      var w = bm + 1, lcs = new Uint32Array((an + 1) * w);
      cells = lcs.length;
      for (i = an - 1; i >= 0; i--) {
        for (j = bm - 1; j >= 0; j--) {
          lcs[i * w + j] = a[head + i] === b[head + j] ? lcs[(i + 1) * w + j + 1] + 1
                                                       : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
        }
      }
      i = 0; j = 0;
      while (i < an && j < bm) {
        if (a[head + i] === b[head + j]) { ops.push({ op: " ", text: a[head + i] }); i++; j++; }
        else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) { ops.push({ op: "-", text: a[head + i] }); i++; }
        else { ops.push({ op: "+", text: b[head + j] }); j++; }
      }
      while (i < an) { ops.push({ op: "-", text: a[head + i] }); i++; }
      while (j < bm) { ops.push({ op: "+", text: b[head + j] }); j++; }
    } else {
      for (i = head; i < n - tail; i++) ops.push({ op: "-", text: a[i] });
      for (j = head; j < m - tail; j++) ops.push({ op: "+", text: b[j] });
    }
    for (i = n - tail; i < n; i++) ops.push({ op: " ", text: a[i] });
    ops.cells = cells;
    return ops;
  }

  // Applying the diff to the old text must reproduce the new text exactly.
  // That property, not agreement with any particular implementation, is what
  // makes a diff correct — two valid diffs can align differently.
  function applyOps(ops) {
    return ops.filter(function (o) { return o.op !== "-"; })
              .map(function (o) { return o.text; }).join("\n");
  }

  // Long runs of unchanged lines are elided, the way a unified diff does.
  function renderDiff(oldS, newS, path, context) {
    var ctx = context === undefined ? 2 : context;
    var ops = diffOps(String(oldS || "").split("\n"), String(newS || "").split("\n"));
    if (!ops.some(function (o) { return o.op !== " "; })) return "";

    var keep = new Array(ops.length).fill(false);
    ops.forEach(function (o, i) {
      if (o.op === " ") return;
      for (var k = Math.max(0, i - ctx); k <= Math.min(ops.length - 1, i + ctx); k++) keep[k] = true;
    });

    var rows = [], gap = false;
    for (var i = 0; i < ops.length; i++) {
      if (!keep[i]) { gap = true; continue; }
      if (gap) { rows.push('<div class="dl hunk">@@</div>'); gap = false; }
      var cls = ops[i].op === "+" ? "add" : ops[i].op === "-" ? "del" : "ctx";
      rows.push('<div class="dl ' + cls + '">' + esc(ops[i].op + ops[i].text) + "</div>");
    }
    return '<div class="diff"><div class="dp">' + esc(path) + "</div>" + rows.join("") + "</div>";
  }

  // One way of writing a token count, so the index, a session page and the
  // dashboard never disagree about what 1.7 M means.
  function fmtTokens(n) {
    n = Number(n) || 0;
    if (n >= 1e9) return (n / 1e9).toFixed(2) + " B";
    if (n >= 1e6) return (n / 1e6).toFixed(1) + " M";
    if (n >= 1e3) return (n / 1e3).toFixed(1) + " k";
    return String(Math.round(n));
  }

  // "1 prompt", "2 prompts": a count and its word, never "1 prompts".
  function plural(n, word) { return n + " " + word + (n === 1 ? "" : "s"); }

  // One way of writing a cost, for the same reason. It takes micro-dollars,
  // which is how the build keeps them, and says "—" for a cost that is not
  // known: a session Claude Code recorded nothing for did not cost $0.00.
  // Cents up to a thousand dollars, whole dollars past it; short drops the
  // cents from ten dollars up, for a narrow column.
  function fmtMoney(micro, short) {
    if (micro === null || micro === undefined || micro === "" || isNaN(Number(micro))) return "—";
    // Rounded from the whole micro-dollars, not from a float of dollars:
    // 9.995 as a float is 9.99499…, and would round the wrong way.
    micro = Number(micro);
    if (micro > 0 && micro < 5000) return "<$0.01";
    var cents = Math.round(micro / 1e4);
    if (cents < 100000 && !(short && cents >= 1000)) {
      return "$" + Math.floor(cents / 100) + "." + (cents % 100 < 10 ? "0" : "") + (cents % 100);
    }
    var s = String(Math.round(micro / 1e6)), out = "";
    while (s.length > 3) { out = "," + s.slice(-3) + out; s = s.slice(0, -3); }
    return "$" + s + out;
  }

  // ── the usage week ─────────────────────────────────────
  // Anthropic's weekly allowance resets on a day and hour fixed per account,
  // not on a calendar Monday, so the dashboard's weeks can be anchored to it:
  // "tue 09:00" means a week runs Tuesday 9am to Tuesday 9am, local time.
  var DOW = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

  // "tue 09:00" is local time; "tue 07:00 UTC" is a moment fixed in UTC,
  // which is how Anthropic resets a plan: in local time it moves by an hour
  // when the clocks change.
  function parseReset(spec) {
    var m = /^\s*(sun|mon|tue|wed|thu|fri|sat)[a-z]*[\s,]+(\d{1,2})(?::(\d{2}))?(?:\s*(utc|gmt|z))?\s*$/i
      .exec(String(spec || ""));
    // One that is not a moment (25:00) is not one either: calendar weeks.
    if (!m || +m[2] > 23 || +(m[3] || 0) > 59) return { dow: 1, hour: 0, minute: 0, utc: false, spec: "mon 00:00", ok: false };
    var r = { dow: DOW[m[1].toLowerCase()], hour: +m[2], minute: +(m[3] || 0), utc: !!m[4], ok: true };
    r.spec = m[1].toLowerCase() + " " + ("0" + r.hour).slice(-2) + ":" +
             ("0" + r.minute).slice(-2) + (r.utc ? " UTC" : "");
    return r;
  }

  // The start of the reset-week containing `date`. A local reset steps by
  // whole local days, so 9am stays 9am across a daylight-saving change; a
  // UTC reset steps in UTC, so it stays the same moment and its local hour
  // moves with the clocks.
  function weekStart(date, reset) {
    var s = new Date(date.getTime());
    if (reset.utc) {
      s.setUTCHours(reset.hour, reset.minute, 0, 0);
      s.setUTCDate(s.getUTCDate() - ((s.getUTCDay() - reset.dow + 7) % 7));
      if (s.getTime() > date.getTime()) s.setUTCDate(s.getUTCDate() - 7);
      return s;
    }
    s.setHours(reset.hour, reset.minute, 0, 0);
    s.setDate(s.getDate() - ((s.getDay() - reset.dow + 7) % 7));
    if (s.getTime() > date.getTime()) s.setDate(s.getDate() - 7);
    return s;
  }

  // ── the page defaults ─────────────────────────────────────────────
  // What a view starts as: what this browser remembered from a click, else
  // what the conf says (CLAUDE_HTML_VIEW_*, in defaults.js beside the index,
  // which each page's head loads), else the page's own. Each is the
  // conf's word for it and what the page keeps in localStorage.
  var PREFS = {
    theme: ["ch-theme", { auto: "auto", light: "light", dark: "dark" }],
    group: ["ch-group", { date: "0", project: "1" }],
    session: ["ch-mode", { conversation: "talk", everything: "all" }],
    period: ["ch-usage-period", { week: "week", month: "month", all: "all" }],
    breakdown: ["ch-usage-dim", { model: "model", project: "project" }],
    prices: ["ch-usage-prices", { time: "then", today: "now" }]
  };
  function stored(name) {
    var p = PREFS[name], v = null;
    try { v = localStorage.getItem(p[0]); } catch (e) {}
    for (var k in p[1]) if (p[1][k] === v) return v;
    return null;
  }
  function confDefault(name) {
    var d = typeof CH_DEFAULTS === "object" && CH_DEFAULTS ? CH_DEFAULTS[name] : null;
    return d && Object.prototype.hasOwnProperty.call(PREFS[name][1], d) ? PREFS[name][1][d] : null;
  }
  function pref(name, own) {
    var s = stored(name);
    if (s !== null) return s;
    var d = confDefault(name);
    return d !== null ? d : own;
  }
  // "Reset this browser": what it remembered, claude-html's keys only.
  function forgetPrefs() {
    var gone = 0;
    try {
      for (var i = localStorage.length - 1; i >= 0; i--) {
        var k = localStorage.key(i);
        if (k && k.indexOf("ch-") === 0) { localStorage.removeItem(k); gone++; }
      }
    } catch (e) {}
    return gone;
  }

  // ── theme ─────────────────────────────────────────────────────────
  // The pages follow the system appearance; this button lets you insist.
  // auto -> light -> dark -> auto, remembered per browser.
  function themeInit(btn) {
    var KEY = "ch-theme", ORDER = ["auto", "light", "dark"];
    var LABEL = { auto: "\u25d0", light: "\u2600", dark: "\u263e" };
    var cur = pref("theme", "auto");
    function apply() {
      if (cur === "auto") document.documentElement.removeAttribute("data-theme");
      else document.documentElement.setAttribute("data-theme", cur);
      if (btn) {
        btn.textContent = LABEL[cur];
        btn.title = "theme: " + cur + (cur === "auto" ? " (follows the system)" : "") +
                    " \u2014 click to change";
        // The glyph alone says nothing to a screen reader.
        btn.setAttribute("aria-label", btn.title);
      }
    }
    if (btn) btn.addEventListener("click", function () {
      cur = ORDER[(ORDER.indexOf(cur) + 1) % ORDER.length];
      try { localStorage.setItem(KEY, cur); } catch (e) {}
      apply();
    });
    apply();
  }

  // ── tools ─────────────────────────────────────────────────────────

  function toolLabel(name, inp) {
    inp = inp || {};
    switch (name) {
      case "Bash": return inp.description || inp.command || "";
      case "Read": case "Write": case "Edit": case "NotebookEdit":
        return inp.file_path || "";
      case "Grep": return String((inp.pattern || "") + "  " + (inp.path || inp.glob || "")).trim();
      case "Glob": return inp.pattern || "";
      case "WebFetch": case "WebSearch": return inp.url || inp.query || "";
      case "Task": case "Agent":
        return String((inp.description || "") + "  " + (inp.subagent_type || "")).trim();
      case "Skill": return inp.skill || "";
      case "TodoWrite":
        var todos = inp.todos || [];
        var done = todos.filter(function (t) { return t.status === "completed"; }).length;
        return done + "/" + todos.length + " done";
      default: return inp.description || inp.file_path || "";
    }
  }

  // The oldest archives kept a tool's name and nothing else. The arguments
  // cannot be recovered, but the output of the call can, so show that.
  function renderTool(t, result) {
    if (typeof t === "string") {
      if (result && result.trim()) {
        var flat = result.split(/\s+/).join(" ");
        if (flat.length <= 90) {
          return '<div class="tool oldfmt"><span class="tn">' + esc(t) +
                 '</span><span class="td">' + esc(flat) + "</span></div>";
        }
        // What the call returned, so folded like any other output.
        return '<details class="tool"><summary><span class="tn">' + esc(t) +
               '</span><span class="td">' + esc(flat.slice(0, 90)) +
               '…</span></summary><pre class="code out">' + esc(cap(result, 6000)) +
               "</pre></details>";
      }
      return '<div class="tool oldfmt"><span class="tn">' + esc(t) +
             '</span><span class="td">arguments and output not recorded</span></div>';
    }

    var name = t.name || "?", inp = t.input || {}, body = "";
    if (name === "Edit" && inp.old_string !== undefined) {
      body = renderDiff(inp.old_string, inp.new_string, inp.file_path);
    } else if (name === "Write") {
      body = '<div class="dp">' + esc(inp.file_path) + '</div><pre class="code">' +
             esc(cap(inp.content, 2000)) + "</pre>";
    } else if (name === "Bash") {
      body = '<pre class="code">' + esc(inp.command) + "</pre>";
    } else if (name === "TodoWrite") {
      body = "<ul>" + (inp.todos || []).map(function (td) {
        return "<li>" + (td.status === "completed" ? "✓" : "·") + " " + esc(td.content) + "</li>";
      }).join("") + "</ul>";
    } else if (Object.keys(inp).length) {
      body = '<pre class="code out">' + esc(JSON.stringify(inp, null, 2).slice(0, 1500)) + "</pre>";
    }
    return '<details class="tool" open' + (t.id ? ' data-tid="' + esc(t.id) + '"' : "") +
           '><summary><span class="tn">' + esc(name) +
           '</span><span class="td">' + esc(toolLabel(name, inp)) + "</span></summary>" +
           body + "</details>";
  }

  // An assistant turn is followed by one result per call, in order, so the run
  // of tool_result messages after it belongs to the calls that made them.
  function pairBareTools(msgs) {
    var paired = {}, consumed = {};
    for (var i = 0; i < msgs.length; i++) {
      var tools = msgs[i].tools || [];
      if (msgs[i].role !== "assistant") continue;
      if (!tools.some(function (t) { return typeof t === "string"; })) continue;
      var found = [], j = i + 1;
      while (j < msgs.length && found.length < tools.length) {
        if (msgs[j].role !== "tool_result") break;
        found.push(msgs[j].text || "");
        consumed[j] = true;
        j++;
      }
      paired[i] = found;
    }
    return { paired: paired, consumed: consumed };
  }

  // ── a session ─────────────────────────────────────────────────────

  function resumable(meta) {
    return meta.kind !== "web" && !!meta.cwd;
  }

  // What copy puts on the clipboard, to be pasted into a shell: the folder
  // in single quotes, as the launchers have it, so nothing in its name ever
  // runs; ~ for the home folder only where the path really is under it.
  function resumeCmd(meta, home) {
    var cwd = String(meta.cwd || ""), h = String(home || "").replace(/\/+$/, "");
    function q(s) { return "'" + s.replace(/'/g, "'\\''") + "'"; }
    var where = !cwd || (h && cwd === h) ? "~"
      : h && cwd.indexOf(h + "/") === 0 ? "~/" + q(cwd.slice(h.length + 1))
      : q(cwd);
    return "cd " + where + " && claude --resume " + meta.id;
  }

  // Which message each row shows and which prompt number it carries, worked
  // out once for the whole conversation and cheaply: no HTML is built here.
  // A row is then rendered only when the page needs it, so a long session
  // pays for the rows on screen and not for the fifteen thousand that are not.
  function planRows(msgs) {
    var pair = pairBareTools(msgs), msg = [], prompt = [], n = 0;
    for (var i = 0; i < msgs.length; i++) {
      if (pair.consumed[i]) continue;           // shown inside the call that made it
      var m = msgs[i];
      if (m.role === "user") {
        msg.push(i);
        prompt.push(m.side ? 0 : ++n);
      } else if (m.role === "assistant" || m.role === "system" || m.role === "report" ||
                 (m.text && m.text.trim())) {
        msg.push(i);
        prompt.push(0);
      }
    }
    return { msg: msg, prompt: prompt, pair: pair };
  }

  function renderRow(msgs, plan, r) {
    var i = plan.msg[r], m = msgs[i], ts = when(m.timestamp), at = ' id="m' + i + '"';
    var side = m.side ? " side" : "";

    if (m.role === "user") {
      if (m.side) {
        return "<div" + at + ' class="m user side"><div class="who">Sub-agent ' +
          '<span class="ts">' + ts + "</span></div>" + typed(m.text) + "</div>";
      }
      return "<div" + at + ' class="m user prompt" data-p="' + plan.prompt[r] +
        '"><div class="who" role="heading" aria-level="2"><span class="pn">#' + plan.prompt[r] + "</span>You " +
        '<span class="ts">' + ts + "</span></div>" + typed(m.text) + "</div>";
    }
    if (m.role === "report") {
      // Not a prompt: no number, no rule above it, and never counted.
      return "<div" + at + ' class="m report' + side + '"><div class="who">Agent report' +
        (m.side ? " (to a sub-agent)" : "") + ' <span class="ts">' + ts + "</span></div>" +
        renderReport(m.text) + "</div>";
    }
    if (m.role === "assistant") {
      var inner = "";
      if (m.thinking) {
        // Thinking is kept, folded: a click shows it.
        inner += '<details class="think"><summary>thinking</summary><div class="t out">' +
                 esc(cap(m.thinking, 6000)) + "</div></details>";
      }
      if (m.text) inner += markdownish(m.text);
      var got = plan.pair.paired[i] || [], tools = m.tools || [];
      for (var k = 0; k < tools.length; k++) {
        inner += renderTool(tools[k], k < got.length ? got[k] : null);
      }
      var who = m.side ? "Claude (sub-agent)" : "Claude";
      var empty = m.text ? "" : " notext";
      return "<div" + at + ' class="m asst' + side + empty + '"><div class="who">' + who +
        ' <span class="ts">' + ts + "</span></div>" + inner + "</div>";
    }
    if (m.role === "system") {
      return "<div" + at + ' class="m sys"><div class="who">System ' +
        '<span class="ts">' + ts + '</span></div><div class="t">' +
        esc(cap(m.text, 1200)) + "</div></div>";
    }
    // What a call returned stays folded; the call itself above it is open.
    return "<details" + at + ' class="m res' + side +
      '"><summary>output</summary><pre class="code out">' + esc(m.text) + "</pre></details>";
  }

  // Every row at once: what a short conversation, and the tests, want.
  function renderRows(msgs) {
    var plan = planRows(msgs), rows = [];
    for (var r = 0; r < plan.msg.length; r++) rows.push(renderRow(msgs, plan, r));
    return rows;
  }

  // ── a row that is not on the page yet ───────────────────────────
  // A row that has not been rendered still has to take up about the room it
  // will, or the scrollbar lies and everything shifts as the real rows land.
  // These are guesses from the text alone, in pixels, at the page's own type
  // sizes; cpl is how many characters of body text fit on one line. Each
  // guess is replaced by the measured height once the row has been on screen.
  // Two figures, because Conversation mode hides most of what is in a row.
  function linesIn(s, cpl) {
    s = s == null ? "" : String(s);
    if (!s) return 0;
    var n = 0, from = 0, nl;
    while ((nl = s.indexOf("\n", from)) > -1) {
      n += Math.max(1, Math.ceil((nl - from) / cpl));
      from = nl + 1;
    }
    return n + Math.max(1, Math.ceil((s.length - from) / cpl));
  }

  function estimateRow(msgs, plan, r, cpl) {
    var i = plan.msg[r], m = msgs[i], text = m.text || "";
    var cc = Math.round(cpl * 1.2);              // code is set smaller
    var WHO = 27, GAP = 20, LINE = 24, CODE = 18.75, BOX = 32;
    // Output and thinking start folded: a summary line each.
    var FOLDED = 31;
    if (m.role === "user") {
      if (m.side) return [GAP + WHO + 4 + LINE * linesIn(text, cpl), GAP + WHO + 4 + LINE * linesIn(text, cpl)];
      var p = GAP + 14 + 25 + WHO + 4 + 25.6 * linesIn(text, Math.round(cpl * 0.94) - 2);
      return [p, p - 8];
    }
    if (m.role === "report") {
      // The heading, the result as prose, the folded details.
      var body = reportsOf(text).map(function (x) { return x.result; }).join("\n");
      var rp = GAP + WHO + 38 * Math.max(1, (text.match(/<task-notification>/g) || []).length) +
               LINE * linesIn(body, cpl) + FOLDED;
      return [rp, rp];
    }
    if (m.role === "system") {
      var y = GAP + WHO + 21 * linesIn(cap(text, 1200), Math.round(cpl * 1.15));
      return [y, y];
    }
    if (m.role !== "assistant") return [GAP + FOLDED, 0];
    var talk = text ? GAP + WHO + LINE * linesIn(text, cpl) + 8 : 0, all = talk || GAP + WHO;
    if (m.thinking) all += FOLDED;
    var got = plan.pair.paired[i] || [], tools = m.tools || [];
    for (var k = 0; k < tools.length; k++) {
      var t = tools[k], h = 30;
      if (typeof t === "string") {
        // Long output is folded under the call's own line.
      } else {
        var inp = t.input || {};
        if (t.name === "Edit" && inp.old_string !== undefined) {
          h += 30 + 21 * Math.min(40, linesIn(inp.old_string, cc) + linesIn(inp.new_string, cc));
        } else if (t.name === "Write") {
          h += 30 + BOX + CODE * linesIn(cap(inp.content, 2000), cc);
        } else if (t.name === "Bash") {
          h += BOX + CODE * linesIn(inp.command, cc);
        } else if (t.name === "TodoWrite") {
          h += 22 * (inp.todos || []).length + 14;
        } else {
          var keys = 0;
          for (var key in inp) if (Object.prototype.hasOwnProperty.call(inp, key)) keys++;
          if (keys) h += BOX + CODE * Math.min(40, keys + 2);
        }
      }
      all += h;
    }
    return [all, talk];
  }

  // ── find, over rows that may not be on the page ────────────────
  // Find has to count and reach matches in rows the page has not built, so it
  // searches the row's HTML string instead of the DOM. To agree exactly with
  // what the DOM will hold, the text is cut where the DOM would cut it into
  // text nodes — at every tag, joined by a character no search can contain —
  // and read the way the HTML parser reads it. Text inside what Conversation
  // mode hides is kept apart, so each mode counts only what it shows.
  var HIDDEN_CLASS = /(^|\s)(tool|res|think|notext)(\s|$)/;
  var ENTITY = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#x27;": "'" };

  function rowText(html) {
    var all = [], talk = [], stack = [], hidden = false, afterPre = false;
    var re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g, last = 0, m;
    function text(s) {
      if (!s) return;
      // The parser drops one newline straight after <pre>, folds CR LF and
      // a lone CR to LF, and turns NUL into U+FFFD.
      if (afterPre && s.charAt(0) === "\n") s = s.slice(1);
      s = s.replace(/&(amp|lt|gt|quot|#x27);/g, function (e) { return ENTITY[e]; })
           .replace(/\r\n?/g, "\n").replace(/\u0000/g, "\ufffd");
      if (!s) return;
      all.push(s);
      if (!hidden) talk.push(s);
    }
    while ((m = re.exec(html)) !== null) {
      text(html.slice(last, m.index));
      last = re.lastIndex;
      if (m[1]) {
        hidden = stack.length ? stack.pop() : false;
        afterPre = false;
      } else {
        stack.push(hidden);
        var cls = /\bclass="([^"]*)"/.exec(m[3]);
        if (cls && HIDDEN_CLASS.test(cls[1])) hidden = true;
        afterPre = m[2].toLowerCase() === "pre";
      }
    }
    text(html.slice(last));
    return { all: all.join("\u0000"), talk: talk.join("\u0000") };
  }

  // Which prompt you are under: the last whose top has reached the line y.
  // Prompts are never hidden and their tops only grow down the page, so it is
  // found by halving. At the very end of the page the last prompts cannot
  // scroll up to that line, and halving would name one above them, so » would
  // read "1 / 2"; there, given view as the [top, bottom] that can be seen, it
  // is a prompt in view — the current one if it is showing, else the last.
  function promptUnder(count, topOf, y, current, view) {
    var lo = 0, hi = count - 1, n = 0;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (topOf(mid) <= y) { n = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    if (!view || !count) return n;
    var seen = function (k) { var t = topOf(k); return t >= view[0] && t < view[1]; };
    if (current >= 0 && current < count && seen(current)) return current;
    for (var k = count - 1; k > n; k--) if (seen(k)) return k;
    return n;
  }

  // Non-overlapping, left to right: the order find steps through them.
  function countIn(hay, needle, limit) {
    if (!needle) return 0;
    var n = 0, at = hay.indexOf(needle);
    while (at > -1 && n < limit) { n++; at = hay.indexOf(needle, at + needle.length); }
    return n;
  }

  // Whether a keypress is the browser's find shortcut that a windowed page
  // should take for its own find: ⌘F on a mac, Ctrl+F elsewhere, nothing
  // added. A short page has every row in the DOM, so the browser's own find
  // sees it all and is left alone. Pressed again while the page's field has
  // focus, it goes to the browser, so its own find is one more press away.
  function ownsFindKey(e, mac, windowed, inField) {
    if (!windowed || inField || e.altKey || e.shiftKey) return false;
    if (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return false;
    return e.key === "f" || e.key === "F";
  }

  function renderMessages(msgs) { return renderRows(msgs).join(""); }

  function countPrompts(msgs) {
    return msgs.filter(function (m) { return m.role === "user" && !m.side; }).length;
  }
  function countReports(msgs) {
    return msgs.filter(function (m) { return m.role === "report"; }).length;
  }

  return {
    esc: esc, cap: cap, prose: prose, typed: typed, table: table,
    reportsOf: reportsOf, renderReport: renderReport,
    markdownish: markdownish, diffOps: diffOps, applyOps: applyOps,
    renderDiff: renderDiff, renderTool: renderTool,
    pairBareTools: pairBareTools, renderMessages: renderMessages,
    renderRows: renderRows, planRows: planRows, renderRow: renderRow,
    estimateRow: estimateRow, linesIn: linesIn, rowText: rowText, countIn: countIn,
    promptUnder: promptUnder, ownsFindKey: ownsFindKey,
    countPrompts: countPrompts, countReports: countReports, resumable: resumable, resumeCmd: resumeCmd,
    themeInit: themeInit, parseReset: parseReset, weekStart: weekStart,
    pref: pref, stored: stored, PREFS: PREFS, forgetPrefs: forgetPrefs,
    fmtTokens: fmtTokens, fmtMoney: fmtMoney, plural: plural
  };
})();

if (typeof module !== "undefined" && module.exports) module.exports = CH;
