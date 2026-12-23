// --- Numbers and tables -------------------------------------------------------------------------
const FORMAT = {
  int: d3.format(",.0f"),
  n1: d3.format(",.1f"),
  n2: (v) =>
    v >= 100 ? d3.format(",.0f")(v) : v >= 10 ? d3.format(".1f")(v) : d3.format(".2f")(v),
  ms: (v) => `${d3.format(",.0f")(v)} ms`,
  times: (v) => `${d3.format(v >= 10 ? ".0f" : v >= 2 ? ".1f" : ".2f")(v)}×`,
  usd: (v) => `$${d3.format(".2f")(v)}`,
};
const show = (value, format) =>
  value == null ? null : format ? FORMAT[format](Number(value)) : String(value);
const rowsOf = (id) => {
  const d = dash.data(id);
  return d.status === "ok" && Array.isArray(d.data) ? d.data : null;
};

for (const el of document.querySelectorAll(".vb")) {
  el.style.setProperty("--vb-c0", dash.colors[0]);
  el.style.setProperty("--vb-c1", dash.colors[1]);
}

dash.calc("summary", {
  title: "Summary over all requests",
  description:
    "Geometric means of the CPU ratios against Next.js, and the range of the price ratios between Vercel and Workers.",
  inputs: ["local", "cost", "live"],
  fn: (local, cost, live) => {
    const mean = (key) => {
      const l = local.map((r) => r[key]).filter((v) => v > 0);
      return l.length ? Math.exp(l.reduce((a, v) => a + Math.log(v), 0) / l.length) : null;
    };
    const ratio = cost.map((r) => r.vercel / r.workers);
    const isolates = live.map((r) => r.isolates);
    return [
      {
        pages: local.length,
        today: mean("todayRatio"),
        fixed: mean("fixedRatio"),
        tuned: mean("tunedRatio"),
        costPages: cost.filter((r) => r.workers < r.vercel).length,
        costLow: Math.min(...ratio),
        costHigh: Math.max(...ratio),
        computeCheaper: cost.filter((r) => r.vercelCompute < r.workers).length,
        isolatesLow: Math.min(...isolates),
        isolatesHigh: Math.max(...isolates),
      },
    ];
  },
});

dash.calc("cold-table", {
  title: "Cold starts on one machine, by server",
  description: "The rows of the cold starts on one machine, with one column per page.",
  inputs: ["cold-local"],
  fn: (cold) => {
    const names = [
      ["vinext-workerd|today", "vinext on workerd, today"],
      ["vinext-workerd|fixed", "vinext on workerd, with patches"],
      ["next-vercel-fn|today", "Next.js, Vercel function"],
      ["next-vercel-fn|bytecode", "the same with bytecode cache"],
      ["vinext-node|fixed", "vinext on Node.js, with patches"],
      ["next-node|today", "Next.js on Node.js"],
      ["next-node|bytecode", "the same with bytecode cache"],
    ];
    const ms = (key, page) => cold.find((r) => r.id === `${key}|${page}`)?.ms ?? null;
    return names.map(([key, server]) => ({
      server,
      api: ms(key, "api-json"),
      product: ms(key, "product-ssr"),
      listing: ms(key, "listing"),
    }));
  },
});

/** A number in a sentence or a tile: its marks say which. */
dash.draw("num", (el) => {
  const rows = rowsOf(el.dataset.source);
  let row = null;
  if (rows && el.dataset.where) {
    const [key, value] = el.dataset.where.split("=").map(decodeURIComponent);
    row = rows.find((r) => String(r[key]) === value);
  } else if (rows) row = rows[Number(el.dataset.row ?? 0)];
  el.textContent = show(row?.[el.dataset.field], el.dataset.format) ?? "—";
});

/** The body of a table, from the fields of its header. */
dash.draw("rows", (body) => {
  const table = body.closest("table");
  const d = dash.data(table.dataset.source);
  const heads = [...table.querySelectorAll("th[data-field]")];
  if (d.status !== "ok") {
    body.replaceChildren();
    if (d.status === "error") {
      const cell = body.insertRow().insertCell();
      cell.colSpan = heads.length;
      cell.textContent = "This table could not be loaded.";
    }
    return;
  }
  body.replaceChildren(
    ...d.data.map((r) => {
      const tr = document.createElement("tr");
      tr.dataset.key = String(r[table.dataset.rowKey]);
      for (const th of heads) {
        const td = tr.insertCell();
        td.textContent = show(r[th.dataset.field], th.dataset.format) ?? th.dataset.empty ?? "–";
      }
      return tr;
    }),
  );
});

// --- Charts -------------------------------------------------------------------------------------
/**
 * One row per request, with marks on a common scale.
 *   marks  [{ key, name, color, shape: "dot" | "hollow" | "diamond", low, high }], the last one on top
 *   link   the two keys that a line connects
 */
function rowChart(el, id, { marks, link, log, ticks, tick, reference, value, label, group }) {
  const d = dash.data(id);
  if (d.status !== "loading") el.classList.remove("dash-skeleton");
  if (d.status !== "ok") {
    el.textContent = d.status === "error" ? "This chart could not be loaded." : "";
    return;
  }
  const rows = d.data;
  const width = el.clientWidth;
  if (!width) return;
  const narrow = width < 560;
  const rowHeight = narrow ? 40 : 26;
  const top = 26;
  const left = narrow ? 6 : 270;
  const right = 22;
  // Rows of one group stand together, with some room between groups.
  let y = top;
  const at = rows.map((r, i) => {
    if (group && i > 0 && r[group] !== rows[i - 1][group]) y += 10;
    const mine = y;
    y += rowHeight;
    return mine + (narrow ? 27 : rowHeight / 2);
  });
  const height = y + 8;
  const all = rows.flatMap((r) =>
    marks.flatMap((m) => [r[m.key], r[m.low], r[m.high]]).filter((v) => v != null),
  );
  if (reference != null) all.push(reference);
  const domain = log ? [d3.min(all) * 0.92, d3.max(all) * 1.08] : [0, d3.max(all) * 1.04];
  const x = (log ? d3.scaleLog() : d3.scaleLinear()).domain(domain).range([left, width - right]);

  el.replaceChildren();
  const svg = d3
    .select(el)
    .append("svg")
    .attr("viewBox", `0 0 ${width} ${height}`)
    .attr("height", height)
    .attr("role", "img")
    .attr("aria-label", label);
  const shown = ticks
    .filter((t) => t >= domain[0] && t <= domain[1])
    .filter((t, i, l) => !narrow || l.length < 6 || i % 2 === 0 || t === reference);
  const grid = svg.append("g");
  for (const t of shown) {
    grid
      .append("line")
      .attr("x1", x(t))
      .attr("x2", x(t))
      .attr("y1", top - 4)
      .attr("y2", height - 6)
      .style("stroke", t === reference ? "var(--cds-chart-reference)" : "var(--cds-chart-grid)")
      .style("stroke-width", t === reference ? 1.5 : 1);
    grid.append("text").attr("x", x(t)).attr("y", 12).attr("text-anchor", "middle").text(tick(t));
  }
  const tip = document.createElement("div");
  tip.className = "vb-tip";
  tip.hidden = true;
  const row = svg
    .append("g")
    .selectAll("g")
    .data(rows)
    .join("g")
    .attr("transform", (_, i) => `translate(0,${at[i]})`);
  row
    .append("text")
    .attr("class", "vb-row-label")
    .attr("x", narrow ? left : 0)
    .attr("y", narrow ? -13 : 4)
    .text((r) => r.page);
  if (link)
    row
      .filter((r) => r[link[0]] != null && r[link[1]] != null)
      .append("line")
      .attr("x1", (r) => x(r[link[0]]))
      .attr("x2", (r) => x(r[link[1]]))
      .style("stroke", "var(--cds-chart-muted)")
      .style("stroke-width", 2)
      .style("opacity", 0.55);
  for (const m of marks) {
    const mine = row.filter((r) => r[m.key] != null);
    if (m.low)
      mine
        .append("line")
        .attr("x1", (r) => x(r[m.low]))
        .attr("x2", (r) => x(r[m.high]))
        .style("stroke", m.color)
        .style("stroke-width", 1);
    if (m.shape === "diamond")
      mine
        .append("path")
        .attr("d", d3.symbol(d3.symbolDiamond, 90)())
        .attr("transform", (r) => `translate(${x(r[m.key])},0)`)
        .style("fill", m.color)
        .style("stroke", "var(--color-panel)")
        .style("stroke-width", 1.5);
    else
      mine
        .append("circle")
        .attr("cx", (r) => x(r[m.key]))
        .attr("r", m.shape === "hollow" ? 4.5 : 5.5)
        .style("fill", m.shape === "hollow" ? "var(--color-panel)" : m.color)
        .style("stroke", m.shape === "hollow" ? m.color : "var(--color-panel)")
        .style("stroke-width", m.shape === "hollow" ? 2 : 1.5);
  }
  row
    .append("rect")
    .attr("x", 0)
    .attr("y", narrow ? -27 : -rowHeight / 2)
    .attr("width", width)
    .attr("height", rowHeight)
    .style("fill", "transparent")
    .on("pointerenter pointermove", (event, r) => {
      tip.replaceChildren();
      const head = document.createElement("strong");
      head.textContent = r.page;
      tip.append(head);
      for (const m of marks) {
        const line = document.createElement("div");
        line.textContent = `${m.name}: ${r[m.key] == null ? "no server, CDN" : value(r, m)}`;
        tip.append(line);
      }
      tip.hidden = false;
      const [px, py] = d3.pointer(event, el);
      tip.style.left = `${Math.max(0, Math.min(px + 14, width - tip.offsetWidth))}px`;
      const below = py + 16;
      tip.style.top = `${below + tip.offsetHeight > height ? py - tip.offsetHeight - 10 : below}px`;
    })
    .on("pointerleave", () => (tip.hidden = true));
  el.append(tip);
}

const TODAY = "var(--cds-chart-muted)";
const FIXED = dash.colors[0];
const OTHER = dash.colors[1];

dash.draw("cpu-chart", (el) =>
  rowChart(el, "local", {
    marks: [
      {
        key: "todayRatio",
        name: "vinext today",
        color: TODAY,
        low: "todayLow",
        high: "todayHigh",
        ms: "todayCpu",
      },
      {
        key: "fixedRatio",
        name: "with the patches",
        color: FIXED,
        low: "fixedLow",
        high: "fixedHigh",
        ms: "fixedCpu",
      },
    ],
    link: ["todayRatio", "fixedRatio"],
    log: true,
    ticks: [0.25, 0.33, 0.5, 0.75, 1, 1.5, 2, 3],
    tick: (t) => `${t}×`,
    reference: 1,
    group: "group",
    value: (r, m) =>
      `${FORMAT.times(r[m.key])} (${FORMAT.n2(r[m.ms])} against ${FORMAT.n2(r.nextCpu)} ms)`,
    label:
      "CPU time per request of vinext as a multiple of Next.js, today and with the patches, for each request. The table below has all values.",
  }),
);

dash.draw("wall-chart", (el) =>
  rowChart(el, "live-ab", {
    marks: [
      { key: "wallBefore", name: "vinext today", color: TODAY },
      { key: "wallVercel", name: "Next.js on Vercel", color: OTHER, shape: "diamond" },
      { key: "wallAfter", name: "vinext with the patches", color: FIXED },
    ],
    link: ["wallBefore", "wallAfter"],
    ticks: [0, 50, 100, 150, 200, 250],
    tick: (t) => `${t}`,
    value: (r, m) => FORMAT.ms(r[m.key]),
    label:
      "Median time inside the server per page: vinext today, vinext with the patches and Next.js on Vercel. The table below has all values.",
  }),
);

dash.draw("cost-chart", (el) =>
  rowChart(el, "cost", {
    marks: [
      {
        key: "vercelCompute",
        name: "Vercel without the CDN request fee",
        color: OTHER,
        shape: "hollow",
      },
      { key: "vercel", name: "Vercel", color: OTHER },
      { key: "workers", name: "Workers", color: FIXED },
    ],
    ticks: [0, 2, 4, 6, 8],
    tick: (t) => `$${t}`,
    value: (r, m) => FORMAT.usd(r[m.key]),
    label:
      "Cost of a million requests in US dollars on Workers and on Vercel, for each request type.",
  }),
);

dash.draw("cold-chart", (el) => {
  const d = dash.data("cold-live");
  if (d.status !== "loading") el.classList.remove("dash-skeleton");
  if (d.status !== "ok") {
    el.textContent = d.status === "error" ? "This chart could not be loaded." : "";
    return;
  }
  const width = el.clientWidth;
  if (!width) return;
  const apps = d3.groups(d.data, (r) => r.app);
  const top = 26;
  const rowHeight = 58;
  const height = top + apps.length * rowHeight;
  const x = d3
    .scaleLinear()
    .domain([0, d3.max(d.data, (r) => Math.max(r.first, r.second)) * 1.05])
    .range([8, width - 14]);
  el.replaceChildren();
  const svg = d3
    .select(el)
    .append("svg")
    .attr("viewBox", `0 0 ${width} ${height}`)
    .attr("height", height)
    .attr("role", "img")
    .attr(
      "aria-label",
      `Time to the first byte after a quiet period. Median of the first request: ${apps
        .map(([app, rows]) => `${app} ${FORMAT.ms(d3.median(rows, (r) => r.first))}`)
        .join(", ")}.`,
    );
  for (const t of x.ticks(width < 420 ? 4 : 6)) {
    svg
      .append("line")
      .attr("x1", x(t))
      .attr("x2", x(t))
      .attr("y1", top - 6)
      .attr("y2", height)
      .style("stroke", "var(--cds-chart-grid)");
    svg
      .append("text")
      .attr("x", x(t))
      .attr("y", 12)
      .attr("text-anchor", t === 0 ? "start" : "middle")
      .text(FORMAT.int(t));
  }
  const tip = document.createElement("div");
  tip.className = "vb-tip";
  tip.hidden = true;
  apps.forEach(([app, rows], i) => {
    const color = app.startsWith("Next") ? OTHER : app === "vinext today" ? TODAY : FIXED;
    const g = svg.append("g").attr("transform", `translate(0,${top + i * rowHeight + 14})`);
    g.append("text")
      .attr("class", "vb-row-label")
      .attr("x", 8)
      .text(
        `${app}: median ${FORMAT.int(d3.median(rows, (r) => r.first))}, then ${FORMAT.int(d3.median(rows, (r) => r.second))}`,
      );
    for (const [key, dy] of [
      ["second", 26],
      ["first", 14],
    ])
      g.append("g")
        .selectAll("circle")
        .data(rows)
        .join("circle")
        .attr("cx", (r) => x(r[key]))
        .attr("cy", dy)
        .attr("r", 4.5)
        .style("fill", key === "first" ? color : "var(--color-panel)")
        .style("stroke", key === "first" ? "var(--color-panel)" : color)
        .style("stroke-width", key === "first" ? 1 : 2)
        .on("pointerenter", (event, r) => {
          tip.replaceChildren();
          const head = document.createElement("strong");
          head.textContent = app;
          const line = document.createElement("div");
          line.textContent = `first ${FORMAT.ms(r.first)}, second ${FORMAT.ms(r.second)}`;
          tip.append(head, line);
          tip.hidden = false;
          const [px, py] = d3.pointer(event, el);
          tip.style.left = `${Math.max(0, Math.min(px + 12, width - tip.offsetWidth))}px`;
          tip.style.top = `${py + 14 + tip.offsetHeight > height ? py - tip.offsetHeight - 8 : py + 14}px`;
        })
        .on("pointerleave", () => (tip.hidden = true));
  });
  el.append(tip);
});
