#!/usr/bin/env node
/* =========================================================================
   Osprey: crawler-readable announcements
   -------------------------------------------------------------------------
   The Announcements section on /home/ is rendered in the browser by
   js/news.js, so crawlers that don't run JavaScript (most AI crawlers)
   never see it. This script gives them the same posts as plain HTML,
   without changing anything visitors see.

   node scripts/build-news.mjs update
     Fetches the Discord feed (Cloudflare Worker) and merges it into
     news-src/archive.json, which keeps every post even after it drops out
     of the Worker's latest-5 window. Slugs are assigned once and never
     change. Writes changed=true|false to $GITHUB_OUTPUT.

   node scripts/build-news.mjs render <site-dir>
     Writes into the assembled site (not the repo):
     - /news/ and /news/<slug>/  unlinked static pages with NewsArticle data
     - /news/feed.xml            Atom feed
     - /news/llms-full.txt       full announcement text for LLMs
     - /home/news-snapshot.json  fresh fallback for js/news.js
     - posts pre-rendered inside the /home/ list (hidden by CSS while the
       board is in its loading state, then replaced by js/news.js)
     - <url> entries in /sitemap.xml and a News section in /llms.txt
   ========================================================================= */
import fs from "node:fs";
import path from "node:path";

const ORIGIN = "https://osprey.build";
const FEED = "https://osprey-news.genocchi.workers.dev/api/news";
const ARCHIVE = path.resolve("news-src/archive.json");
const DISCORD = "https://discord.gg/4EnjKHUG4S";
const HOME_MARKER = "<!--news:prerender-->";
const HOME_LIMIT = 5;

/* ---------- helpers ---------- */
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const fmtDate = (iso) => new Date(iso).toLocaleDateString("en-IE", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const isoDay = (iso) => new Date(iso).toISOString().slice(0, 10);
const byNewest = (a, b) => new Date(b.date) - new Date(a.date);

function safeHttpUrl(raw) {
  try { const u = new URL(raw); return u.protocol === "https:" || u.protocol === "http:" ? u.href : null; } catch { return null; }
}
function isDiscordUrl(raw) {
  const href = safeHttpUrl(raw);
  if (!href) return null;
  const u = new URL(href);
  return u.protocol === "https:" && ["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com", "www.discord.com"].includes(u.hostname.toLowerCase()) ? href : null;
}

/* Same token clean-up as js/news.js (timestamps rendered in UTC here). */
function cleanDiscordTokens(s) {
  return s
    .replace(/<a?:([A-Za-z0-9_~]+):\d+>/g, ":$1:")
    .replace(/<@&\d+>/g, "@role")
    .replace(/<@!?\d+>/g, "@member")
    .replace(/<#\d+>/g, "#channel")
    .replace(/<t:(\d+)(?::([tTdDfFR]))?>/g, (_, t) => {
      const d = new Date(Number(t) * 1000);
      return isNaN(d) ? "" : d.toLocaleString("en-IE", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" }) + " UTC";
    })
    .replace(/<(https?:\/\/[^\s>]+)>/g, "$1");
}
function stripMd(s) {
  return s.replace(/^#{1,3}\s+/, "").replace(/^-#\s+/, "").replace(/^>\s?/, "")
    .replace(/\*\*(.+?)\*\*/g, "$1").replace(/__(.+?)__/g, "$1").replace(/\*(.+?)\*/g, "$1")
    .replace(/~~(.+?)~~/g, "$1").replace(/\|\|(.+?)\|\|/g, "$1").replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\(<?[^)]+>?\)/g, "$1").trim();
}

/* Split a post the same way js/news.js does: optional title + body. */
function parsePost(post) {
  let content = typeof post.content === "string" ? cleanDiscordTokens(post.content).replace(/\r\n?/g, "\n").trim() : "";
  content = content.replace(/^(?:\s*@(?:everyone|here)\s*\n)+/i, "").trim();
  if (!content) return null;
  const lines = content.split("\n");
  const first = stripMd(lines[0] || "");
  let title = null, body = content;
  if (lines.length > 1 && first.length > 0 && first.length <= 90) {
    title = first;
    body = lines.slice(1).join("\n").replace(/^\n+/, "");
  }
  const plain = body.split("\n").map(stripMd).filter(Boolean).join("\n");
  return { title, body, plain };
}
function headline(p, post) {
  if (p.title) return p.title;
  const t = p.plain.replace(/\s+/g, " ");
  return t.length > 70 ? t.slice(0, 67).replace(/\s+\S*$/, "") + "…" : t || "Osprey announcement " + fmtDate(post.date);
}
function summary(p, max = 220) {
  const t = p.plain.replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1).replace(/\s+\S*$/, "") + "…" : t;
}
function slugify(s) {
  return s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
}

/* ---------- Discord markdown → HTML (escaped; mirrors js/news.js) ---------- */
const INLINE = [
  { re: /`([^`\n]+)`/, html: (m) => `<code class="dispatch__code">${esc(m[1])}</code>` },
  { link: true, re: /\[([^\]\n]+)\]\(<?(https?:\/\/[^\s)>]+)>?\)/, html: (m) => { const h = safeHttpUrl(m[2]); return h ? link(m[1], h) : inline(m[1], true); } },
  { re: /\|\|([\s\S]+?)\|\|/, html: (m, l) => `<span class="dispatch__spoiler is-revealed">${inline(m[1], l)}</span>` },
  { re: /\*\*\*([\s\S]+?)\*\*\*/, html: (m, l) => `<strong><em>${inline(m[1], l)}</em></strong>` },
  { re: /\*\*([\s\S]+?)\*\*/, wrap: "strong" },
  { re: /__([\s\S]+?)__/, wrap: "u" },
  { re: /~~([\s\S]+?)~~/, wrap: "s" },
  { re: /\*(?!\s)([^*\n]+?)\*/, wrap: "em" },
  { re: /\b_([^_\n]+?)_\b/, wrap: "em" },
  { re: /https?:\/\/[^\s<>"'`]+/, url: true }
];
function link(text, href) {
  return `<a class="dispatch__link" href="${esc(href)}" rel="noopener noreferrer nofollow" target="_blank">${inline(text, true)}</a>`;
}
function inline(text, inLink) {
  let out = "";
  while (text) {
    let best = null, rule = null;
    for (const r of INLINE) {
      if (inLink && (r.url || r.link)) continue;
      const m = r.re.exec(text);
      if (m && (!best || m.index < best.index)) { best = m; rule = r; }
    }
    if (!best) return out + esc(text);
    out += esc(text.slice(0, best.index));
    let consumed = best[0].length;
    if (rule.url) {
      const raw = best[0].replace(/[).,!?:;]+$/, "");
      consumed = raw.length;
      const h = safeHttpUrl(raw);
      out += h ? link(raw, h) : esc(raw);
    } else if (rule.wrap) {
      out += `<${rule.wrap}>${inline(best[1], inLink)}</${rule.wrap}>`;
    } else {
      out += rule.html(best, inLink);
    }
    text = text.slice(best.index + consumed);
  }
  return out;
}
const lines2 = (ls) => ls.map((l) => inline(l)).join("<br>");

function blocks(text, hBase = 3) {
  const lines = text.split("\n");
  let i = 0, para = [], out = "";
  const flush = () => { if (para.length) { out += `<p class="dispatch__p">${lines2(para)}</p>`; para = []; } };
  while (i < lines.length) {
    const line = lines[i]; let m;
    if (!line.trim()) { flush(); i++; continue; }
    if (/^```/.test(line.trim())) {
      flush();
      const code = []; const rest = line.trim().replace(/^```\w*/, "");
      if (/```$/.test(rest)) { code.push(rest.replace(/```$/, "")); i++; }
      else {
        if (rest && !/^```\w*\s*$/.test(line.trim())) code.push(rest);
        i++;
        while (i < lines.length && !/^\s*```/.test(lines[i])) { code.push(lines[i]); i++; }
        i++;
      }
      out += `<pre class="dispatch__pre"><code>${esc(code.join("\n"))}</code></pre>`;
      continue;
    }
    if ((m = /^(#{1,3})\s+(.+)$/.exec(line))) {
      flush();
      const n = Math.min(6, m[1].length + hBase);
      out += `<h${n} class="dispatch__h dispatch__h--${m[1].length}">${inline(m[2])}</h${n}>`;
      i++; continue;
    }
    if ((m = /^-#\s+(.+)$/.exec(line))) { flush(); out += `<p class="dispatch__subtext">${inline(m[1])}</p>`; i++; continue; }
    if ((m = /^>>>\s?(.*)$/.exec(line))) {
      flush();
      out += `<blockquote class="dispatch__quote">${blocks([m[1]].concat(lines.slice(i + 1)).join("\n"), hBase)}</blockquote>`;
      return out;
    }
    if (/^>\s?(.*)$/.test(line)) {
      flush();
      const q = [];
      while (i < lines.length && (m = /^>\s?(.*)$/.exec(lines[i]))) { q.push(m[1]); i++; }
      out += `<blockquote class="dispatch__quote">${blocks(q.join("\n"), hBase)}</blockquote>`;
      continue;
    }
    if (/^(\s*)[-*]\s+(.+)$/.test(line) || /^(\s*)(\d{1,3})[.)]\s+(.+)$/.test(line)) {
      flush();
      const items = [];
      let ordered = null;
      while (i < lines.length) {
        const u = /^(\s*)[-*]\s+(.+)$/.exec(lines[i]), o = /^(\s*)(\d{1,3})[.)]\s+(.+)$/.exec(lines[i]);
        if (!u && !o) break;
        if (ordered === null) ordered = !!o;
        items.push(`<li>${inline(u ? u[2] : o[3])}</li>`);
        i++;
      }
      const tag = ordered ? "ol" : "ul";
      out += `<${tag} class="dispatch__list">${items.join("")}</${tag}>`;
      continue;
    }
    para.push(line); i++;
  }
  flush();
  return out;
}

/* ---------- update: merge the live feed into the archive ---------- */
async function update() {
  const archive = readJson(ARCHIVE, { posts: [] });
  const before = JSON.stringify(archive);
  let feed = null;
  try {
    if (process.env.NEWS_FEED_FILE) { feed = JSON.parse(fs.readFileSync(process.env.NEWS_FEED_FILE, "utf8")); }
    else {
    const res = await fetch(FEED, { headers: { Accept: "application/json", "User-Agent": "osprey-build-news" }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error("HTTP " + res.status);
    feed = await res.json();
    }
    if (!Array.isArray(feed.news)) throw new Error("Unexpected feed shape");
  } catch (e) {
    console.warn("[news] feed unavailable, keeping archive as is:", e.message);
  }

  if (feed) {
    const live = feed.news.filter((p) => p && typeof p === "object" && p.id && p.date);
    const ids = new Set(live.map((p) => String(p.id)));
    const oldestLive = live.length ? Math.min(...live.map((p) => new Date(p.date).getTime())) : Infinity;
    /* A post newer than the oldest one in the feed but missing from it was deleted in Discord. */
    if (live.length) archive.posts = archive.posts.filter((p) => ids.has(p.id) || new Date(p.date).getTime() < oldestLive);

    const used = new Set(archive.posts.map((p) => p.slug));
    for (const raw of live) {
      const id = String(raw.id);
      const entry = { id, date: raw.date, author: typeof raw.author === "string" ? raw.author : "Osprey", content: typeof raw.content === "string" ? raw.content : "", url: typeof raw.url === "string" ? raw.url : "" };
      const existing = archive.posts.find((p) => p.id === id);
      if (existing) {
        if (existing.content !== entry.content || existing.author !== entry.author || existing.url !== entry.url) {
          Object.assign(existing, entry, { modified: new Date().toISOString() });
        }
        continue;
      }
      const parsed = parsePost(entry);
      let slug = isoDay(entry.date) + (parsed ? "-" + slugify(headline(parsed, entry)) : "");
      slug = slug.replace(/-+$/, "");
      if (used.has(slug)) slug += "-" + id.slice(-6);
      used.add(slug);
      archive.posts.push({ ...entry, slug });
    }
    archive.posts.sort(byNewest);
  }

  const changed = JSON.stringify(archive) !== before;
  if (changed) {
    fs.mkdirSync(path.dirname(ARCHIVE), { recursive: true });
    fs.writeFileSync(ARCHIVE, JSON.stringify(archive, null, 2) + "\n");
  }
  console.log(`[news] archive: ${archive.posts.length} posts, changed=${changed}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
}

/* ---------- render: write crawler-readable output into the site ---------- */
function pageShell({ title, description, canonical, jsonld, kicker, h1, lede, dates, body, ogType = "website" }) {
  return `<!doctype html>
<html lang="en-IE">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <link rel="canonical" href="${esc(canonical)}">
  <meta name="theme-color" content="#0b0b0c">
  <meta name="color-scheme" content="dark light">
  <meta property="og:type" content="${ogType}">
  <meta property="og:site_name" content="Osprey">
  <meta property="og:locale" content="en_IE">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:url" content="${esc(canonical)}">
  <meta property="og:image" content="${ORIGIN}/assets/brand/og-image.png">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="alternate" type="application/atom+xml" title="Osprey announcements" href="/news/feed.xml">
  <link rel="icon" href="/assets/brand/favicon.png" type="image/png">
  <link rel="apple-touch-icon" href="/assets/brand/apple-touch-icon.png">
  <link rel="stylesheet" href="/css/main.css">
  <link rel="stylesheet" href="/css/legal.css">
  <link rel="stylesheet" href="/css/news.css">
  <script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g, "\\u003c")}</script>
</head>

<body class="page-guide page-legal page-news">
  <a class="skip-link" href="#main">Skip to content</a>

  <header class="masthead">
    <div class="masthead__inner">
      <a class="wordmark wordmark--nav" href="/" aria-label="Osprey home">Osprey</a>
      <nav class="masthead__nav" aria-label="Main">
        <ul>
          <li><a class="back-link" href="/">Back to home</a></li>
          <li><a href="/wiki/">Wiki</a></li>
          <li><a href="/home/#join">Join</a></li>
        </ul>
      </nav>
      <a class="btn btn--solid btn--sm masthead__cta" href="${DISCORD}" rel="noopener" target="_blank">Discord<span class="visually-hidden"> (opens in a new tab)</span></a>
    </div>
  </header>

  <main id="main">
    <section class="legal-hero" aria-labelledby="news-h1">
      <div class="legal-hero__inner">
        <p class="kicker"><span class="kicker__tag">${esc(kicker)}</span></p>
        <h1 id="news-h1" class="legal-hero__title news-hero__title">${esc(h1)}</h1>
        ${lede ? `<p class="legal-hero__lede">${esc(lede)}</p>` : ""}
        ${dates ? `<p class="legal-hero__dates">${dates}</p>` : ""}
      </div>
    </section>

    <div class="legal legal--single">
${body}
    </div>
  </main>

  <footer class="footer">
    <div class="footer__inner">
      <a class="wordmark wordmark--footer" href="/" aria-label="Osprey home">Osprey</a>
      <nav class="footer__nav" aria-label="Footer">
        <ul>
          <li><a href="/">Home</a></li>
          <li><a href="/wiki/">Wiki</a></li>
          <li><a href="/home/#join">Join</a></li>
          <li><a href="${DISCORD}" rel="noopener" target="_blank">Discord<span class="visually-hidden"> (opens in a new tab)</span></a></li>
          <li><a href="https://www.patreon.com/cw/osprey_build" target="_blank" rel="noopener noreferrer">Patreon</a></li>
        </ul>
      </nav>
      <div class="footer__legal">
        <nav class="footer__legal-nav" aria-label="Legal">
          <a href="/terms/">Terms</a>
          <a href="/privacy/">Privacy</a>
          <a href="/rules/">Community guidelines</a>
          <a href="/contact/">Contact</a>
        </nav>
        <p>© <span data-year>2026</span> Osprey. Contact: <a href="mailto:email.osprey@proton.me">email.osprey@proton.me</a></p>
        <p class="footer__legal-disclaimer">Not an official Minecraft service. Not approved by or associated with Mojang or Microsoft.</p>
      </div>
    </div>
  </footer>

  <script src="/js/config.js"></script>
  <script src="/js/main.js" defer></script>
</body>
</html>
`;
}

const ORG = { "@type": "Organization", "@id": `${ORIGIN}/#org`, name: "Osprey", url: `${ORIGIN}/` };

function render(siteDir) {
  const site = path.resolve(siteDir);
  const archive = readJson(ARCHIVE, { posts: [] });
  const posts = archive.posts
    .map((post) => ({ post, p: parsePost(post) }))
    .filter((x) => x.p)
    .sort((a, b) => byNewest(a.post, b.post))
    .map(({ post, p }) => ({
      post, p,
      title: headline(p, post),
      url: `${ORIGIN}/news/${post.slug}/`,
      modified: post.modified || post.date,
      discord: isDiscordUrl(post.url)
    }));
  const newsDir = path.join(site, "news");
  fs.mkdirSync(newsDir, { recursive: true });

  /* Individual pages */
  for (const x of posts) {
    const dir = path.join(newsDir, x.post.slug);
    fs.mkdirSync(dir, { recursive: true });
    const desc = summary(x.p, 155) || `Osprey announcement from ${fmtDate(x.post.date)}.`;
    const jsonld = {
      "@context": "https://schema.org",
      "@type": "NewsArticle",
      "@id": x.url + "#article",
      headline: x.title.slice(0, 110),
      description: desc,
      articleBody: x.p.plain,
      datePublished: x.post.date,
      dateModified: x.modified,
      inLanguage: "en-IE",
      url: x.url,
      mainEntityOfPage: x.url,
      image: `${ORIGIN}/assets/brand/og-image.png`,
      author: ORG,
      publisher: ORG,
      isPartOf: { "@type": "CollectionPage", "@id": `${ORIGIN}/news/`, name: "Osprey announcements" },
      ...(x.discord ? { discussionUrl: x.discord } : {}),
      about: { "@type": "VideoGame", name: "Minecraft", gamePlatform: ["Java Edition", "Bedrock Edition"] }
    };
    const updated = x.post.modified ? ` · updated <time datetime="${esc(x.modified)}">${esc(fmtDate(x.modified))}</time>` : "";
    const body = `      <article class="legal__body news-article">
        ${blocks(x.p.body, 1)}
        <p class="news-article__foot">Posted by ${esc(x.post.author || "Osprey")} in the Osprey Discord announcements channel.${x.discord ? ` <a href="${esc(x.discord)}" rel="noopener noreferrer" target="_blank">Read on Discord<span class="visually-hidden"> (opens in a new tab)</span></a>` : ""}</p>
        <p class="news-article__foot"><a href="/news/">All announcements</a></p>
      </article>`;
    fs.writeFileSync(path.join(dir, "index.html"), pageShell({
      title: `${x.title} · Osprey announcement`,
      description: desc,
      canonical: x.url,
      jsonld,
      ogType: "article",
      kicker: "announcement",
      h1: x.title,
      dates: `<time datetime="${esc(x.post.date)}">${esc(fmtDate(x.post.date))}</time>${updated}`,
      body
    }));
  }

  /* Index page */
  const list = posts.map((x) => `        <li class="news-index__item">
          <p class="news-index__date"><time datetime="${esc(x.post.date)}">${esc(fmtDate(x.post.date))}</time></p>
          <h2 class="news-index__title"><a href="/news/${esc(x.post.slug)}/">${esc(x.title)}</a></h2>
          <p>${esc(summary(x.p))}</p>
        </li>`).join("\n");
  fs.writeFileSync(path.join(newsDir, "index.html"), pageShell({
    title: "Announcements · Osprey",
    description: "Official announcements for the Osprey Minecraft server, as posted in the Osprey Discord.",
    canonical: `${ORIGIN}/news/`,
    jsonld: {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      "@id": `${ORIGIN}/news/`,
      name: "Osprey announcements",
      url: `${ORIGIN}/news/`,
      inLanguage: "en-IE",
      publisher: ORG,
      mainEntity: { "@type": "ItemList", itemListElement: posts.map((x, i) => ({ "@type": "ListItem", position: i + 1, url: x.url, name: x.title })) }
    },
    kicker: "news",
    h1: "announcements",
    lede: "Every announcement from the Osprey Discord, newest first.",
    body: `      <div class="legal__body">\n        <ol class="news-index">\n${list}\n        </ol>\n        <p class="news-article__foot"><a href="/news/feed.xml">Atom feed</a></p>\n      </div>`
  }));

  /* Atom feed */
  const updatedAll = posts.length ? posts.map((x) => x.modified).sort().pop() : new Date().toISOString();
  const atom = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en-IE">
  <title>Osprey announcements</title>
  <subtitle>Official announcements for the Osprey Minecraft server.</subtitle>
  <id>${ORIGIN}/news/</id>
  <link rel="alternate" type="text/html" href="${ORIGIN}/news/"/>
  <link rel="self" type="application/atom+xml" href="${ORIGIN}/news/feed.xml"/>
  <updated>${new Date(updatedAll).toISOString()}</updated>
  <author><name>Osprey</name><uri>${ORIGIN}/</uri></author>
  <icon>${ORIGIN}/assets/brand/favicon.png</icon>
${posts.map((x) => `  <entry>
    <title>${esc(x.title)}</title>
    <id>${x.url}</id>
    <link rel="alternate" type="text/html" href="${x.url}"/>
    <published>${new Date(x.post.date).toISOString()}</published>
    <updated>${new Date(x.modified).toISOString()}</updated>
    <author><name>${esc(x.post.author || "Osprey")}</name></author>
    <summary>${esc(summary(x.p))}</summary>
    <content type="html">${esc(blocks(x.p.body, 1))}</content>
  </entry>`).join("\n")}
</feed>
`;
  fs.writeFileSync(path.join(newsDir, "feed.xml"), atom);

  /* Full text for LLMs */
  const full = `# Osprey announcements\n\n> Official announcements for the Osprey Minecraft server, as posted in the Osprey Discord, newest first. Older announcements can be superseded by newer ones; for gameplay rules, the wiki (${ORIGIN}/wiki/) is authoritative.\n\n` +
    posts.map((x) => `## ${x.title}\n\nDate: ${isoDay(x.post.date)}\nURL: ${x.url}\n\n${x.p.plain}\n`).join("\n");
  fs.writeFileSync(path.join(newsDir, "llms-full.txt"), full);

  /* Fresh fallback snapshot for js/news.js */
  const latest = archive.posts.slice().sort(byNewest).slice(0, HOME_LIMIT).map(({ id, date, author, content, url }) => ({ id, date, author, content, url }));
  fs.mkdirSync(path.join(site, "home"), { recursive: true });
  fs.writeFileSync(path.join(site, "home", "news-snapshot.json"), JSON.stringify({ news: latest }));

  /* Pre-render the latest posts into /home/ (same markup as js/news.js) */
  const homeFile = path.join(site, "home", "index.html");
  if (fs.existsSync(homeFile)) {
    const homeHtml = fs.readFileSync(homeFile, "utf8");
    if (!homeHtml.includes(HOME_MARKER)) throw new Error("home/index.html is missing " + HOME_MARKER);
    const items = posts.slice(0, HOME_LIMIT).map((x, i) => `<li class="dispatch"><article class="dispatch__card">` +
      `<header class="dispatch__meta"><span class="dispatch__no">Osprey Discord</span><time class="dispatch__date" datetime="${esc(new Date(x.post.date).toISOString())}">${esc(fmtDate(x.post.date))}</time></header>` +
      (x.p.title ? `<h3 class="dispatch__title">${esc(x.p.title)}</h3>` : "") +
      (x.p.body ? `<div class="dispatch__body" id="dispatch-body-${i + 1}">${blocks(x.p.body)}</div>` : "") +
      `<footer class="dispatch__foot"><span class="dispatch__author">Posted by ${esc(x.post.author || "Osprey")}</span>` +
      `<a class="dispatch__read" href="/news/${esc(x.post.slug)}/">Read the full announcement</a></footer>` +
      `</article></li>`).join("");
    fs.writeFileSync(homeFile, homeHtml.replace(HOME_MARKER, items));
  }

  /* Sitemap */
  const smFile = path.join(site, "sitemap.xml");
  if (fs.existsSync(smFile)) {
    const entries = [{ loc: `${ORIGIN}/news/`, lastmod: posts.length ? isoDay(updatedAll) : null }]
      .concat(posts.map((x) => ({ loc: x.url, lastmod: isoDay(x.modified) })))
      .map((e) => `  <url>\n    <loc>${e.loc}</loc>\n${e.lastmod ? `    <lastmod>${e.lastmod}</lastmod>\n` : ""}  </url>\n`).join("");
    let sm = fs.readFileSync(smFile, "utf8");
    if (posts.length) sm = sm.replace(/(<loc>https:\/\/osprey\.build\/home\/<\/loc>\s*<lastmod>)[^<]+/, (m, a) => a + (isoDay(updatedAll) > m.slice(-10) ? isoDay(updatedAll) : m.slice(-10)));
    fs.writeFileSync(smFile, sm.replace("</urlset>", entries + "</urlset>"));
  }

  /* llms.txt */
  const llmsFile = path.join(site, "llms.txt");
  if (fs.existsSync(llmsFile)) {
    const section = `## Announcements\n\nOfficial announcements from the Osprey Discord, newest first. Newer announcements supersede older ones.\n\n` +
      `- [All announcements](${ORIGIN}/news/): index page\n- [Full announcement text](${ORIGIN}/news/llms-full.txt): every announcement as plain text\n- [Atom feed](${ORIGIN}/news/feed.xml)\n` +
      posts.slice(0, 10).map((x) => `- [${x.title.replace(/[\[\]]/g, "")}](${x.url}) (${isoDay(x.post.date)}): ${summary(x.p, 200)}`).join("\n") + "\n\n";
    let llms = fs.readFileSync(llmsFile, "utf8");
    const marker = "<!-- The deployment appends";
    llms = llms.includes(marker) ? llms.replace(marker, section + marker) : llms + "\n" + section;
    fs.writeFileSync(llmsFile, llms);
  }

  console.log(`[news] rendered ${posts.length} announcement pages into ${path.relative(process.cwd(), newsDir) || newsDir}`);
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === "update") await update();
else if (cmd === "render" && arg) render(arg);
else { console.error("usage: build-news.mjs update | render <site-dir>"); process.exit(2); }
