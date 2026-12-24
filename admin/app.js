const $ = (id) => document.getElementById(id);
const dialog = document.querySelector("dialog");
const titles = {
  overview: "Overview",
  live: "In progress",
  games: "Games",
  clients: "Players & clients",
  database: "Database",
  cache: "Game cache",
};
const icons = {
  games: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  live: "M2 12h5l3-9 4 18 3-9h5",
  players:
    "M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2 M12 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M16 3a4 4 0 0 1 0 8 M18 14q4 1 4 7",
  clients: "M7 2h10q2 0 2 2v16q0 2-2 2H7q-2 0-2-2V4q0-2 2-2 M11 18h2",
};
const icon = (name) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[name]}"/></svg>`;
const esc = (value) =>
  String(value ?? "—")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const short = (id) => (id ? `<code title="${esc(id)}">${esc(id.slice(0, 8))}</code>` : "—");
const gameLink = (id) => (id ? `<a href="#games/${id}">${short(id)}</a>` : "—");
const date = (ms) => new Date(ms).toLocaleString();
const duration = (ms) => Math.floor(ms / 60000) + "m " + Math.floor((ms / 1000) % 60) + "s";
const metric = (name, n, key) =>
  `<div class="metric"><div class="bar"><small>${name}</small><div class="grow"></div>${icon(key)}</div><strong>${n}</strong></div>`;
const panel = (title, actions, body) =>
  `<article><div class="section"><h2>${title}</h2>${actions}</div>${body}</article>`;
const empty = (title, body) =>
  `<div class="empty">${icon("live")}<h2>${title}</h2><p>${body}</p></div>`;
const table = (headers, rows) =>
  `<div class="scroll"><table><thead><tr>${headers.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((v) => `<td>${v}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
const action = (kind, id, label) =>
  `<button class="red" data-action="${kind}" data-id="${id}">${label}</button>`;
const badge = (status) => `<span class="badge ${status}">${status}</span>`;
let revision = 0,
  pendingPath,
  pendingBody,
  loading = false,
  lastHtml = "";
function gate() {
  revision++;
  dialog.close();
  $("dashboard").hidden = true;
  lastHtml = "";
  $("content").replaceChildren();
  $("gate").hidden = false;
  $("password").focus();
}
async function api(path, body) {
  const response = await fetch("/admin/" + path, {
    signal: AbortSignal.timeout(9000),
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Admin": "1" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  if (response.status === 401) {
    gate();
    throw Error(path === "login" ? "Incorrect password." : "Sign in again.");
  }
  if (response.status === 429) throw Error("Too many attempts. Try again in one minute.");
  if (path.startsWith("cache") && !response.ok) {
    throw Error(response.status === 409
      ? "The selection changed. Refresh the cache before clearing."
      : "Could not verify cache status. Check Valkey and refresh before retrying.");
  }
  if (response.status === 503) throw Error("Set ADMIN_PASSWORD on the server to enable sign-in.");
  if (response.status === 404) throw Error("This game or client is no longer active.");
  if (response.status === 409) throw Error("Database state changed. Refresh and check again.");
  if (!response.ok) throw Error("Request failed. Check the server and database connection.");
  if (response.status !== 204) return response.json();
}
function list(games, now, live) {
  if (!games.length)
    return empty(
      live ? "No games in progress" : "No open sessions",
      live
        ? "Games appear here when the host starts play."
        : "New sessions appear here when a host creates a game.",
    );
  return table(
    ["Game", "Status", "Phase", "Round", "Clients", "Elapsed", ""],
    games.map((g) => [
      gameLink(g.id),
      badge(g.status),
      esc(g.phase),
      g.started ? g.round : "—",
      Number(!!g.host) + Number(!!g.seeker) + "/2",
      duration(now - (g.started ?? g.created)),
      `<a href="#games/${g.id}">View →</a>`,
    ]),
  );
}
function dashboard(data, tab) {
  const { games, clients, now, total, started } = data;
  const live = games.filter((g) => ["playing", "paused", "reconnecting"].includes(g.status));
  if (tab === "clients")
    return panel(
      "Connected clients",
      `<small>${clients.length} connected</small>`,
      clients.length
        ? table(
            ["Client", "Role", "Game", ""],
            clients.map((c) => [
              short(c.id),
              badge(c.role),
              gameLink(c.game),
              action("disconnect", c.id, "Disconnect"),
            ]),
          )
        : empty("No clients connected", "Phones appear here when they connect to the relay."),
    );
  if (tab === "live")
    return panel("Live games", `<small>${live.length} sessions</small>`, list(live, now, true));
  if (tab === "games")
    return panel(
      "Open sessions",
      '<a href="#database">Game history →</a>',
      list(games, now, false),
    );
  return (
    `<p>Since server start · ${date(started)}</p><div class="cards">${metric("Games paired", total, "games")}${metric("In progress", live.length, "live")}${metric("Players online", clients.filter((c) => ["host", "seeker"].includes(c.role)).length, "players")}${metric("Clients connected", clients.length, "clients")}</div>` +
    panel(
      "Open sessions",
      '<a href="#games">All games →</a>',
      list(games.slice(-6).reverse(), now, false),
    )
  );
}
function details(g, { state: s, host, seeker, distanceM, triggerM }) {
  const meters = (n) => (n == null ? "—" : n.toFixed(1) + " m");
  const report = (p) =>
    [
      esc(p.source),
      p.valid ? p.point.map(meters).join(", ") : esc(p.issue),
      p.ageMs == null ? "" : (p.ageMs / 1000).toFixed(1) + " s ago · ±" + meters(p.accuracyM),
    ]
      .filter(Boolean)
      .join(" · ");
  const rows = {
    Status: badge(g.status),
    Round: g.round,
    Phase: esc(g.phase),
    Host: short(g.host),
    Seeker: short(g.seeker),
    "Game messages": g.messages,
    "Map center": esc(s?.center?.join(", ")),
    "Hider (east, south)": report(host),
    "Seeker (east, south)": report(seeker),
    Separation: meters(distanceM),
    "Trigger radius": meters(triggerM),
    "Pause reason": esc(s.reason ?? "—"),
  };
  const polygon = s?.points.length
    ? `<polygon points="${s.points.map((v) => v.join(",")).join(" ")}" fill="#d6edff" stroke="#1160c3" stroke-width="6"/>`
    : '<rect x="-805" y="-805" width="1610" height="1610" fill="#d6edff" fill-opacity=".55"/>';
  // Same row-major occupancy map as the phones, supplied uncompressed here.
  let islands = "";
  if (s?.islandMask) {
    const mask = atob(s.islandMask);
    const n = 384;
    const occupied = (i) => mask.charCodeAt(i >> 3) & (1 << (i & 7));
    let path = "";
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n;) {
        if (!occupied(y * n + x)) { x++; continue; }
        const start = x;
        while (x < n && occupied(y * n + x)) x++;
        path += `M${start} ${y}H${x}v1H${start}Z`;
      }
    }
    const side = Number(s.sideM);
    islands = `<path transform="translate(${-side/2} ${-side/2}) scale(${side/n})" d="${path}" fill="#ee5645" opacity=".6"/>`;
  }
  const zone = s?.zone
    ? `<circle cx="${s.zone.center[0]}" cy="${s.zone.center[1]}" r="${s.zone.radiusM}" fill="none" stroke="#c37400" stroke-width="8"/>`
    : "";
  const marker = (p, color) =>
    p.valid
      ? `<circle cx="${p.point[0]}" cy="${p.point[1]}" r="21" stroke="white" stroke-width="6" fill="${color}"/>`
      : "";
  const dot = marker(seeker, "#ef4438") + marker(host, "#7e35ce");
  const map = s
    ? `<svg class="map" viewBox="-804.672 -804.672 1609.344 1609.344"><defs><pattern id="grid" width="100" height="100" patternUnits="userSpaceOnUse"><path d="M100 0H0V100" fill="none" stroke="#becfea" stroke-width="3"/></pattern></defs><rect x="-805" y="-805" width="1610" height="1610" fill="url(#grid)"/>${polygon}${islands}${zone}${dot}</svg>`
    : empty("Waiting for state", "The host has not sent a map yet.");
  return `<a href="#games">← All games</a><div class="split">${panel("Latest map", "<small>1 mile · North up</small>", map + '<p class="pad">Blue = clear area · Purple = hider · Red = seeker · Gold = Endgame zone</p>')}<article class="pad"><h2>Game ${short(g.id)}</h2><dl>${Object.entries(
    rows,
  )
    .map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`)
    .join("")}</dl>${action("end", g.id, "End game")}</article></div>`;
}
function database(d, kind, page) {
  if (d.status === "empty")
    return empty("Database tables missing", "Check the database migration job.");
  if (d.status !== "ready")
    return panel(
      "Game history",
      "",
      d.status === "unknown"
        ? empty("Unrecognized schema", "Check the migration logs and database schema.")
        : empty("Database not configured", "Set DATABASE_URL to connect PostgreSQL."),
    );
  const duration = (ms) =>
    Math.floor(ms / 60000) + ":" + String(Math.floor(ms / 1000) % 60).padStart(2, "0");
  const views = {
    games: [
      "Game history",
      ["Game", "Host", "Started", "Ended", "Rounds", "Reason"],
      (r) => [
        esc(r.id),
        r.host_player_number,
        date(r.started_at),
        date(r.ended_at),
        r.round_count,
        esc(r.end_reason),
      ],
    ],
    players: [
      "Player sessions",
      ["Game", "Player", "Name", "Hiding time", "Messages"],
      (r) => [
        esc(r.game_id),
        r.player_number,
        esc(r.player_name),
        duration(r.hiding_ms),
        r.messages,
      ],
    ],
    rounds: [
      "Round history",
      ["Game", "Round", "Hider", "Started", "Ended", "Hiding time", "Outcome"],
      (r) => [
        esc(r.game_id),
        r.round_number,
        r.hider_number,
        date(r.started_at),
        date(r.ended_at),
        duration(r.hiding_ms),
        esc(r.outcome),
      ],
    ],
  };
  const [title, headers, row] = views[kind];
  const nav = `<a href="#database/games">Games (${d.counts.games})</a><a href="#database/players">Players (${d.counts.players})</a><a href="#database/rounds">Rounds (${d.counts.rounds})</a>`;
  return (
    panel(
      title,
      nav,
      (d.rows.length
        ? table(headers, d.rows.map(row))
        : empty("No history yet", "Paired games are saved when they end.")) +
        `<div class="bar pad">${page ? `<a href="#database/${kind}/${page - 1}">← Previous</a>` : ""}<small>Page ${page + 1}</small>${d.more ? `<a href="#database/${kind}/${page + 1}">Next →</a>` : ""}</div>`,
    ) +
    (d.failedWrites
      ? `<p class="red">${d.failedWrites} summaries could not be saved since startup.</p>`
      : "")
  );
}
function cache(d) {
  if (!d.configured) return empty("Cache not configured", "This relay is running without Valkey.");
  const count = d.games.length;
  const last = d.lastCleanup;
  const status = last
    ? `${esc(date(last.at))} · ${last.cleared} cleared${last.failed ? " · Interrupted" : ""}`
    : "No run recorded yet";
  const next = d.cleaning ? "Cleanup in progress. Refresh for results." : esc(date(d.nextCleanup));
  const schedule = panel("Daily cleanup", "<small>00:00 UTC</small>",
    `<div class="pad"><dl><dt>Last automatic run</dt><dd>${status}</dd>
      <dt>${last?.failed ? "Next retry" : "Next run"}</dt><dd>${next}</dd></dl></div>`);
  const button = count && !d.cleaning
    ? action("clear", d.preview, "Clear " + count + " stale " + (count === 1 ? "game" : "games"))
    : "";
  const rows = count
    ? table(["Game", "Ended", "Status"], d.games.map((g) => [short(g.id), esc(date(g.ended)), badge("stale")]))
    : empty("No stale games", "There are no completed snapshots older than 30 days.");
  return '<div class="cache-view">' + panel("Valkey", "", table(
    ["Cached snapshots", "Stale snapshots", "Awaiting PostgreSQL"],
    [[d.snapshots, d.stale, d.pending]],
  )) + schedule + panel("Older than 30 days", button,
    `<div class="pad">Only games that ended before ${esc(date(d.cutoff))} are eligible.
    Active games and PostgreSQL history are protected. Pending scores and photo cleanup references
    stay queued until archival succeeds.</div>` +
    (count < d.stale ? `<div class="pad">Showing the oldest ${count} of ${d.stale} stale games.</div>` : "") + rows) + "</div>";
}
async function refresh(manual = false) {
  if (loading && !manual) return;
  const version = ++revision;
  loading = true;
  const [route, id, index] = location.hash.slice(1).split("/");
  const tab = Object.hasOwn(titles, route) ? route : "overview";
  const kind = id === "players" || id === "rounds" ? id : "games",
    page = Number(index) || 0;
  try {
    const db = tab === "database";
    const d = await api(tab === "cache" ? "cache" : db ? "database?table=" + kind + "&page=" + page : "overview");
    const g = tab === "games" && id ? d.games.find((v) => v.id === id) : null;
    const detail = g ? await api("games/" + g.id) : null;
    if (version !== revision) return;
    $("gate").hidden = true;
    $("dashboard").hidden = false;
    for (const a of document.querySelectorAll("nav a"))
      a.toggleAttribute("aria-current", a.hash === "#" + tab);
    $("heading").textContent = g ? "Game details" : titles[tab];
    $("connection").textContent = db || tab === "cache" ? "Connected" : "Live";
    $("connection").className = "ok";
    $("notice").className = "";
    $("notice").textContent = "";
    const html = tab === "cache" ? cache(d) : db ? database(d, kind, page) : g ? details(g, detail, d.now) : dashboard(d, tab);
    if (lastHtml !== html) {
      lastHtml = html;
      const scroll = document.querySelector(".scroll")?.scrollLeft;
      $("content").innerHTML = html;
      if (scroll && document.querySelector(".scroll"))
        document.querySelector(".scroll").scrollLeft = scroll;
    }
  } catch (e) {
    if ($("dashboard").hidden) {
      gate();
      if (e.message !== "Sign in again.") $("error").textContent = e.message;
    } else if (version === revision) {
      $("connection").textContent = "Offline";
      $("connection").className = "";
      $("notice").className = "";
      $("notice").textContent = e.message;
      lastHtml = "";
      $("content").replaceChildren();
    }
  } finally {
    loading = false;
  }
}
$("login").onsubmit = async (e) => {
  e.preventDefault();
  $("error").textContent = "";
  try {
    await api("login", { password: $("password").value });
    await refresh(true);
  } catch (e) {
    $("error").textContent = e.message;
  }
  $("password").value = "";
};
$("logout").onclick = async () => {
  try {
    await api("logout", {});
    gate();
  } catch (e) {
    $("notice").className = "";
    $("notice").textContent = e.message;
  }
};
$("refresh").onclick = () => refresh(true);
$("content").onclick = (e) => {
  const button = e.target.closest("[data-action]");
  if (!button) return;
  const { action, id } = button.dataset;
  const description = {
    clear: "Remove the listed game snapshots from Valkey? Pending archives will still retry. Active games and PostgreSQL history will stay unchanged.",
    disconnect:
      "Close this connection. A paired phone can reconnect within 60 seconds. Disconnecting a waiting host closes its session.",
    end: "Close this session for both phones. They will have to pair again.",
  };
  pendingBody = action === "clear" ? { preview: id } : {};
  pendingPath = action === "clear" ? "cache/clear" : action === "end" ? "games/" + id + "/end" : "clients/" + id + "/disconnect";
  $("question").textContent = button.textContent + "?";
  $("description").textContent = description[action];
  $("proceed").textContent = button.textContent;
  $("proceed").disabled = false;
  dialog.showModal();
};
$("cancel").onclick = () => dialog.close();
$("confirmation").onsubmit = async (e) => {
  e.preventDefault();

  $("proceed").disabled = true;
  try {
    const result = await api(pendingPath, pendingBody);
    dialog.close();
    await refresh(true);
    if (result && location.hash === "#cache" && !$("notice").textContent) {
      $("notice").className = "success";
      $("notice").textContent = `Cleared ${result.cleared} stale game ${result.cleared === 1 ? "snapshot" : "snapshots"}.`;
    }
  } catch (e) {
    dialog.close();
    $("notice").className = "";
    $("notice").textContent = e.message;
  }
};
window.onhashchange = () => {
  dialog.close();
  refresh(true);
};
setInterval(() => {
  if (
    !document.hidden &&
    !dialog.open &&
    $("gate").hidden &&
    !location.hash.startsWith("#cache") &&
    !location.hash.startsWith("#database")
  )
    refresh();
}, 2000);
refresh();
