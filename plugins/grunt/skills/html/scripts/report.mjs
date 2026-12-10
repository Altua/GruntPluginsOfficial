// src/cli.mjs
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// src/compiler.mjs
import { parse } from "./vendor/parse5.mjs";
import { DOMParser, XMLSerializer } from "./vendor/xmldom.mjs";

// src/precise-geometry.mjs
function isInteractionPath(value) {
  if (!value || typeof value !== "object")
    return false;
  const path = value;
  if (typeof path.data !== "string" || path.data.length === 0 || path.data.length > 1e5 || ![path.translateX, path.translateY, path.scale].every((n) => typeof n === "number" && Number.isFinite(n)) || path.scale <= 0)
    return false;
  const tokens = path.data.trim().match(/[MLC]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens || tokens[0] !== "M" || tokens.join("") !== path.data.replace(/\s/g, ""))
    return false;
  for (let i = 0; i < tokens.length; ) {
    const command = tokens[i++];
    const count = command === "C" ? 6 : command === "M" || command === "L" ? 2 : 0;
    if (!count || i + count > tokens.length)
      return false;
    for (let j = 0; j < count; j++)
      if (!Number.isFinite(Number(tokens[i++])))
        return false;
  }
  return true;
}
function isInteractionSector(value) {
  if (!value || typeof value !== "object")
    return false;
  const sector = value;
  return [sector.centerX, sector.centerY, sector.innerRadius, sector.outerRadius, sector.startAngle, sector.sweepAngle].every((part) => typeof part === "number" && Number.isFinite(part)) && [
    sector.centerX - sector.outerRadius,
    sector.centerX + sector.outerRadius,
    sector.centerY - sector.outerRadius,
    sector.centerY + sector.outerRadius
  ].every(Number.isFinite) && sector.innerRadius >= 0 && sector.outerRadius > sector.innerRadius && Math.abs(sector.sweepAngle) > 0 && Math.abs(sector.sweepAngle) <= 360;
}
function isInteractionPolygon(value) {
  if (!value || typeof value !== "object")
    return false;
  const polygon = value;
  return (polygon.fillRule === "evenodd" || polygon.fillRule === "nonzero") && Array.isArray(polygon.rings) && polygon.rings.length > 0 && polygon.rings.length <= 1e3 && polygon.rings.every((ring) => Array.isArray(ring) && ring.length >= 3) && polygon.rings.reduce((count, ring) => count + ring.length, 0) <= 1e4 && polygon.rings.every((ring) => ring.every((p) => p && typeof p.x === "number" && typeof p.y === "number" && Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) <= 1e12 && Math.abs(p.y) <= 1e12));
}

// src/interaction-data.mjs
var fail = (message) => {
  throw new Error(message);
};
var assert = (condition, message = "Invalid interaction data") => {
  if (!condition) fail(message);
};
var record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
var bytes = (value) => new TextEncoder().encode(value).byteLength;
var INTERACTION_LIMIT = Object.freeze({ bytes: 1024 * 1024, objects: 50, regions: 2e4, components: 50, cells: 2e5, text: 2e3, series: 1e4 });
var KINDS = /* @__PURE__ */ new Set(["object", "series", "category", "datum", "point", "cell", "group", "gantt", "shape"]);
var SERIES_TYPES = /* @__PURE__ */ new Set(["segment", "line", "area", "bubble", "slice", "dumbbell", "mekkoSegment", "waterfallSegment"]);
var REGION_FIELDS = ["kind", "rect", "seriesKey", "seriesIndex", "categoryKey", "categoryIndex", "dataPointKey", "rowIndex", "columnIndex", "xCategoryIndex", "yCategoryIndex"];
var INDEX_FIELDS = ["seriesIndex", "categoryIndex", "rowIndex", "columnIndex", "xCategoryIndex", "yCategoryIndex"];
var KEY_FIELDS = ["seriesKey", "categoryKey", "dataPointKey"];
var PRECISE_FIELDS = ["sector", "polygon", "clipToRect", "resolvedValue", "role", "targetObjectKey", "groupKey", "groupLabel", "groupSize", "gantt", "shape"];
var hex32 = (value) => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
var colorRe = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
var localeRe = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
var finite = (value) => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1e7;
var index = (value) => Number.isInteger(value) && value >= 0 && value <= 1e6;
var normalizeKey = (value) => typeof value === "string" ? value.toLowerCase().replaceAll("-", "") : "";
function rect(value) {
  assert(record(value) && Object.keys(value).length === 4 && ["x", "y", "width", "height"].every((k) => finite(value[k])), "Invalid interaction rectangle");
  return { x: value.x, y: value.y, width: value.width, height: value.height };
}
function parseViewBox(text) {
  const vb = String(text ?? "").trim().split(/[\s,]+/).map(Number);
  return vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0 ? { x: vb[0], y: vb[1], width: vb[2], height: vb[3] } : null;
}
var near = (a, b) => Math.abs(a - b) <= Math.max(50001e-9, 1e-6 * Math.max(1, Math.abs(a), Math.abs(b)));
var sameRect = (a, b) => ["x", "y", "width", "height"].every((k) => near(a[k], b[k]));
function objectViewports(root) {
  const viewports = [];
  for (const child of Array.from(root.childNodes ?? [])) {
    if (child.nodeType !== 1 || child.localName !== "g") continue;
    const elements = Array.from(child.childNodes ?? []).filter((n) => n.nodeType === 1);
    if (elements.length === 1 && elements[0].localName === "svg") viewports.push({ wrapper: child, svg: elements[0] });
  }
  return viewports;
}
function validRegion(value) {
  assert(record(value) && KINDS.has(value.kind), "Unsupported interaction region");
  const out = { kind: value.kind, rect: rect(value.rect) };
  assert(out.rect.width > 0 && out.rect.height > 0, "Degenerate interaction region");
  for (const k of INDEX_FIELDS) if (value[k] !== void 0 && value[k] !== null) {
    assert(index(value[k]), "Invalid interaction index");
    out[k] = value[k];
  }
  for (const k of KEY_FIELDS) if (value[k] !== void 0 && value[k] !== null) {
    assert(hex32(value[k]), "Invalid interaction key");
    out[k] = value[k];
  }
  if (value.sector != null) {
    assert(isInteractionSector(value.sector), "Invalid interaction sector");
    const s = value.sector;
    out.sector = { centerX: s.centerX, centerY: s.centerY, innerRadius: s.innerRadius, outerRadius: s.outerRadius, startAngle: s.startAngle, sweepAngle: s.sweepAngle };
  }
  if (value.polygon != null) {
    assert(isInteractionPolygon(value.polygon), "Invalid interaction polygon");
    out.polygon = { rings: value.polygon.rings.map((r) => r.map((p) => ({ x: p.x, y: p.y }))), fillRule: value.polygon.fillRule };
  }
  if (value.clipToRect != null) {
    assert(typeof value.clipToRect === "boolean", "Invalid contour clip");
    out.clipToRect = value.clipToRect;
  }
  if (value.resolvedValue != null) {
    assert(typeof value.resolvedValue === "number" && Number.isFinite(value.resolvedValue), "Invalid rendered value");
    out.resolvedValue = value.resolvedValue;
  }
  if (value.role != null) {
    assert(value.role === "legend", "Invalid interaction role");
    out.role = value.role;
  }
  if (value.targetObjectKey != null) {
    const k = normalizeKey(value.targetObjectKey);
    assert(hex32(k), "Invalid target object");
    out.targetObjectKey = k;
  }
  if (value.groupKey != null) {
    assert(hex32(value.groupKey), "Invalid group key");
    out.groupKey = value.groupKey;
  }
  if (value.groupLabel != null) {
    assert(typeof value.groupLabel === "string" && value.groupLabel.length <= INTERACTION_LIMIT.text, "Invalid group label");
    out.groupLabel = value.groupLabel;
  }
  if (value.groupSize != null) {
    assert(index(value.groupSize), "Invalid group size");
    out.groupSize = value.groupSize;
  }
  for (const field of ["gantt", "shape"]) if (value[field] != null) {
    const item = value[field], keys2 = field === "gantt" ? ["elementKey", "elementType", "label", "start", "end"] : ["elementKey", "elementType", "label"];
    assert(record(item) && Object.keys(item).every((k) => keys2.includes(k)) && keys2.every((k) => typeof item[k] === "string" && item[k].length <= INTERACTION_LIMIT.text), "Invalid element identity");
    if (field === "gantt") assert(hex32(item.elementKey) && ["bar", "process", "milestone"].includes(item.elementType) && [item.start, item.end].every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)), "Invalid timeline element");
    out[field] = Object.fromEntries(keys2.map((k) => [k, item[k]]));
  }
  if (out.kind === "gantt") assert(out.gantt, "Missing timeline identity");
  if (out.kind === "shape") assert(out.shape, "Missing shape identity");
  if (out.kind === "group") assert(out.groupKey, "Missing group identity");
  if (out.kind === "datum") assert(out.seriesIndex !== void 0 && out.categoryIndex !== void 0, "Datum region without identity");
  if (out.kind === "category") assert(out.categoryIndex !== void 0, "Category region without identity");
  if (out.kind === "cell") assert(out.rowIndex !== void 0 && out.columnIndex !== void 0, "Cell region without identity");
  if (out.kind === "series") assert(out.seriesIndex !== void 0, "Series region without identity");
  return out;
}
function validOutline(value) {
  assert(record(value) && index(value.seriesIndex) && isInteractionPath(value.path), "Invalid series outline");
  const out = { rect: rect(value.rect), seriesIndex: value.seriesIndex, path: { data: value.path.data, translateX: value.path.translateX, translateY: value.path.translateY, scale: value.path.scale } };
  if (value.seriesKey != null) {
    assert(hex32(value.seriesKey), "Invalid outline series key");
    out.seriesKey = value.seriesKey;
  }
  return out;
}
function validCells(values, formats) {
  assert(Array.isArray(values) && values.length <= INTERACTION_LIMIT.cells, "Invalid interaction cell values");
  let count = 0;
  for (const row of values) {
    assert(Array.isArray(row), "Invalid interaction cell row");
    count += row.length;
    assert(count <= INTERACTION_LIMIT.cells, "Interaction data cell limit exceeded");
    for (const v of row) assert(v === null || typeof v === "boolean" || typeof v === "number" && Number.isFinite(v) || typeof v === "string" && v.length <= INTERACTION_LIMIT.text, "Unsupported cell value");
  }
  if (formats !== void 0) {
    assert(Array.isArray(formats) && formats.length <= values.length, "Invalid interaction number formats");
    for (const row of formats) {
      assert(Array.isArray(row), "Invalid interaction number formats");
      for (const f of row) assert(f === null || typeof f === "string" && f.length <= 255, "Invalid number format");
    }
  }
}
function validateComponent(c) {
  assert(record(c) && (c.type === "chart" || c.type === "table") && hex32(c.key), "Invalid interaction component");
  assert(Object.keys(c).every((k) => ["type", "key", "locale", "plotType", "primaryOrientation", "seriesDirection", "defaultSeriesType", "series", "categories", "values", "numberFormats"].includes(k)), "Unsupported interaction component field");
  if (c.primaryOrientation !== void 0) assert(["x", "y"].includes(c.primaryOrientation), "Invalid plot orientation");
  validCells(c.values, c.numberFormats);
  if (c.locale !== void 0) assert(typeof c.locale === "string" && localeRe.test(c.locale), "Invalid locale");
  if (c.seriesDirection !== void 0) assert(c.seriesDirection === "rows" || c.seriesDirection === "columns", "Invalid series direction");
  if (c.defaultSeriesType !== void 0) assert(SERIES_TYPES.has(c.defaultSeriesType), "Invalid series type");
  if (c.plotType !== void 0) assert(typeof c.plotType === "string" && /^[a-z]{1,32}$/.test(c.plotType), "Invalid plot type");
  if (c.series !== void 0) {
    assert(Array.isArray(c.series) && c.series.length <= INTERACTION_LIMIT.series, "Invalid series items");
    for (const s of c.series) {
      assert(record(s) && index(s.recordIndex) && Object.keys(s).every((k) => ["recordIndex", "key", "seriesType", "color", "visible"].includes(k)), "Invalid series item");
      if (s.key !== void 0) assert(hex32(s.key), "Invalid series key");
      if (s.seriesType !== void 0) assert(SERIES_TYPES.has(s.seriesType), "Invalid series type");
      if (s.color !== void 0) assert(colorRe.test(s.color), "Invalid series color");
      if (s.visible !== void 0) assert(s.visible === false, "Invalid series visibility");
    }
  }
  if (c.categories !== void 0) {
    assert(Array.isArray(c.categories) && c.categories.length <= INTERACTION_LIMIT.series, "Invalid category items");
    for (const k of c.categories) {
      assert(record(k) && index(k.recordIndex) && Object.keys(k).every((f) => ["recordIndex", "key"].includes(f)), "Invalid category item");
      if (k.key !== void 0) assert(hex32(k.key), "Invalid category key");
    }
  }
}
function validateInteraction(interaction, root) {
  assert(record(interaction) && interaction.version === 1 && interaction.source === "data-elements" && Array.isArray(interaction.objects) && Array.isArray(interaction.components) && Object.keys(interaction).length === 4, "Unsupported interaction snapshot");
  assert(interaction.objects.length <= INTERACTION_LIMIT.objects && interaction.components.length <= INTERACTION_LIMIT.components, "Interaction object limit exceeded");
  const viewports = objectViewports(root);
  assert(viewports.length === interaction.objects.length, "Interaction objects do not match the composed SVG");
  let regions = 0;
  interaction.objects.forEach((o, i) => {
    assert(record(o) && hex32(o.key) && typeof o.type === "string" && o.type.length <= 100 && Array.isArray(o.regions) && Object.keys(o).every((k) => ["key", "type", "viewBox", "regions", "seriesOutlines"].includes(k)), "Invalid interaction object");
    const viewBox = rect(o.viewBox), actual = parseViewBox(viewports[i].svg.getAttribute("viewBox"));
    assert(actual && sameRect(actual, viewBox), "Interaction coordinate space differs from the rendered object");
    const declared = viewports[i].wrapper.getAttribute("data-grunt-object");
    assert(!declared || normalizeKey(declared) === o.key, "Interaction object identity mismatch");
    regions += o.regions.length;
    assert(regions <= INTERACTION_LIMIT.regions, "Interaction region limit exceeded");
    for (const r of o.regions) {
      assert(!("hitId" in r), "Response-local hit IDs are not retained");
      assert(Object.keys(r).every((k) => REGION_FIELDS.includes(k) || PRECISE_FIELDS.includes(k)), "Unsupported retained region field");
      validRegion(r);
    }
    if (o.seriesOutlines !== void 0) {
      assert(Array.isArray(o.seriesOutlines) && o.seriesOutlines.length <= INTERACTION_LIMIT.series, "Invalid series outlines");
      for (const line of o.seriesOutlines) validOutline(line);
    }
  });
  assert(new Set(interaction.objects.map((o) => o.key)).size === interaction.objects.length, "Duplicate interaction object");
  const keys2 = /* @__PURE__ */ new Set();
  for (const c of interaction.components) {
    validateComponent(c);
    assert(!keys2.has(c.key), "Duplicate interaction component");
    keys2.add(c.key);
  }
  assert(bytes(JSON.stringify(interaction)) <= INTERACTION_LIMIT.bytes, "Interaction snapshot size limit exceeded");
}
function denseSheet(workbook) {
  const sheet = Array.isArray(workbook?.sheets) ? workbook.sheets.find((s) => record(s) && s.$type === "spreadsheet" && record(s.cells) && s.cells.$type === "dense") : null;
  if (!sheet) return null;
  const out = { values: sheet.cells.values };
  if (Array.isArray(sheet.cells.numberFormats)) out.numberFormats = sheet.cells.numberFormats;
  return out;
}
function projectComponent(c, canvasWorkbooks) {
  if (!record(c) || c.$type !== "chart" && c.$type !== "table") return null;
  const key = normalizeKey(c.key);
  if (!hex32(key)) return null;
  let sheet = denseSheet(c.workbook);
  if (!sheet && typeof c.workbook?.key === "string") sheet = denseSheet(canvasWorkbooks.find((w) => record(w) && w.key === c.workbook.key));
  if (!sheet) return null;
  const out = { type: c.$type, key, values: sheet.values };
  if (sheet.numberFormats) out.numberFormats = sheet.numberFormats;
  if (typeof c.locale === "string" && localeRe.test(c.locale)) out.locale = c.locale;
  const plot = c.$type === "chart" && Array.isArray(c.plots) ? c.plots[0] : null;
  if (record(plot)) {
    if (typeof plot.$type === "string" && /^[a-z]{1,32}$/.test(plot.$type)) out.plotType = plot.$type;
    if (plot.seriesDirection === "rows" || plot.seriesDirection === "columns") out.seriesDirection = plot.seriesDirection;
    if (plot.primaryOrientation === "x" || plot.primaryOrientation === "y") out.primaryOrientation = plot.primaryOrientation;
    out.defaultSeriesType = SERIES_TYPES.has(plot.defaultSeriesType) ? plot.defaultSeriesType : { numeric: "bubble", radial: "slice", mekko: "mekkoSegment", waterfall: "waterfallSegment" }[plot.$type] ?? "segment";
    if (plot.series?.$type === "explicit" && Array.isArray(plot.series.items)) out.series = plot.series.items.filter((i) => record(i) && index(i.recordIndex)).map((i) => {
      const s = { recordIndex: i.recordIndex };
      if (hex32(i.key)) s.key = i.key;
      if (SERIES_TYPES.has(i.seriesType)) s.seriesType = i.seriesType;
      if (i.color?.$type === "single" && colorRe.test(i.color.color)) s.color = i.color.color;
      if (i.visible === false) s.visible = false;
      return s;
    });
    if (plot.categories?.$type === "explicit" && Array.isArray(plot.categories.items)) out.categories = plot.categories.items.filter((i) => record(i) && index(i.recordIndex)).map((i) => hex32(i.key) ? { recordIndex: i.recordIndex, key: i.key } : { recordIndex: i.recordIndex });
  }
  return out;
}
function buildInteraction(exportJson, dataJson, commit, root) {
  assert(record(exportJson) && Array.isArray(exportJson.objects) && exportJson.projectCommitKey === commit, "Interaction export does not match the pinned commit");
  assert(record(dataJson) && record(dataJson.canvasJson) && dataJson.projectCommitKey === commit, "Interaction data does not match the pinned commit");
  assert(exportJson.objects.length <= INTERACTION_LIMIT.objects, "Interaction object limit exceeded");
  const objects = exportJson.objects.map((o) => {
    assert(record(o) && record(o.interactionManifest), "Renderer did not return an interaction manifest");
    const m = o.interactionManifest;
    assert(m.version === 1 && Array.isArray(m.regions), "Unsupported interaction manifest version");
    assert(m.extendedRegions == null || Array.isArray(m.extendedRegions), "Invalid extended regions");
    const regions = [...m.regions, ...m.extendedRegions ?? []];
    if (regions.every((r) => index(r.paintOrder))) regions.sort((a, b) => a.paintOrder - b.paintOrder);
    const retained = { key: normalizeKey(o.pageObjectKey), type: typeof o.objectType === "string" ? o.objectType.slice(0, 100) : "Object", viewBox: rect(m.coordinateSpace), regions: regions.map(validRegion) };
    if (m.seriesOutlines != null) {
      assert(Array.isArray(m.seriesOutlines), "Invalid series outlines");
      retained.seriesOutlines = m.seriesOutlines.map(validOutline);
    }
    return retained;
  });
  const canvas = dataJson.canvasJson, workbooks = Array.isArray(canvas.workbooks) ? canvas.workbooks : [];
  const components = (Array.isArray(canvas.components) ? canvas.components : []).map((c) => projectComponent(c, workbooks)).filter(Boolean);
  const interaction = { version: 1, source: "data-elements", objects, components };
  validateInteraction(interaction, root);
  return interaction;
}
function validateInteractionOptions(options) {
  const record3 = (v) => v && typeof v === "object" && !Array.isArray(v);
  if (options === void 0) return;
  if (!record3(options) || Object.keys(options).some((k) => k !== "legend")) throw new Error("Invalid interaction options");
  const l = options.legend;
  if (l === void 0) return;
  if (!record3(l) || Object.keys(l).some((k) => !["mode", "maxRows", "categoryIndexes", "description"].includes(k)) || l.mode !== void 0 && !["auto", "summary", "values"].includes(l.mode) || l.maxRows !== void 0 && (!Number.isInteger(l.maxRows) || l.maxRows < 1 || l.maxRows > 12) || l.categoryIndexes !== void 0 && (!Array.isArray(l.categoryIndexes) || l.categoryIndexes.length > 12 || new Set(l.categoryIndexes).size !== l.categoryIndexes.length || !l.categoryIndexes.every((n) => Number.isInteger(n) && n >= 0)) || l.description !== void 0 && (typeof l.description !== "string" || l.description.length > 240)) throw new Error("Invalid legend disclosure options");
}

// src/core.mjs
var VERSION = "1.0.0";
var LIMIT = Object.freeze({
  html: 16 * 1024 * 1024,
  package: 8 * 1024 * 1024,
  svg: 1024 * 1024,
  snapshots: 4 * 1024 * 1024,
  manifest: 128 * 1024,
  placements: 100,
  elements: 2e4,
  reportElements: 1e5,
  depth: 100,
  export: 8 * 1024 * 1024,
  data: 4 * 1024 * 1024
});
var bytes2 = (value) => new TextEncoder().encode(value).byteLength;
var clone = (value) => JSON.parse(JSON.stringify(value));
var assert2 = (condition, message = "Invalid report data") => {
  if (!condition) throw new Error(message);
};
var notice = (message) => Object.assign(new Error(message), { notice: true });
var escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
var scriptJson = (value) => JSON.stringify(value).replace(/</g, "\\u003c");
var isCommit = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
var isId = (value) => typeof value === "string" && /^[a-zA-Z][\w-]{0,63}$/.test(value);
var isAsset = (value) => typeof value === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
var record2 = (value) => value && typeof value === "object" && !Array.isArray(value);
var keys = (value, allowed) => assert2(record2(value) && Object.keys(value).every((k) => allowed.includes(k)));
async function digest(value) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))].map((n) => n.toString(16).padStart(2, "0")).join("");
}
function trustedUrl(value, origins) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid asset URL");
  }
  assert2(url.protocol === "https:" && !url.username && !url.password && origins.includes(url.origin), "Untrusted asset origin");
  return url;
}
var THEME_IDS = Object.freeze(["light", "dark"]);
var THEME_SLOTS = Object.freeze(["text1", "background1", "text2", "background2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6"]);
var isColor = (value) => typeof value === "string" && /^#[0-9A-F]{6}$/.test(value);
var themeIds = (pkg) => pkg.themes ? THEME_IDS.filter((id) => Object.hasOwn(pkg.themes, id)) : [];
function placementPage(pkg, placement, themeId) {
  const theme = pkg.themes[themeId], page = { background: placement.background?.[themeId] ?? theme.background };
  if (theme.colors) page.colors = THEME_SLOTS.map((slot) => theme.colors[slot]);
  return page;
}
var placementSnapshots = (p) => p.snapshots ? THEME_IDS.filter((id) => Object.hasOwn(p.snapshots, id)).map((id) => [id, p.snapshots[id]]) : [[null, p.snapshotId]];
function validThemes(themes) {
  keys(themes, THEME_IDS);
  assert2(Object.keys(themes).length > 0, "Invalid themes");
  for (const theme of Object.values(themes)) {
    keys(theme, ["background", "colors"]);
    assert2(isColor(theme.background), "Invalid theme background");
    if (theme.colors !== void 0) {
      keys(theme.colors, THEME_SLOTS);
      assert2(THEME_SLOTS.every((slot) => isColor(theme.colors[slot])), "Invalid theme colors");
    }
  }
}
function sourceUrl(value, binding, config, commit = binding.commit, render, interaction = false, page) {
  const url = trustedUrl(value, config.assetOrigins);
  assert2(url.pathname.split("/").at(-1) === binding.assetId && !url.hash && url.searchParams.get("token")?.length > 0, "Invalid permanent source");
  assert2([...url.searchParams.keys()].every((k) => ["commit", "token", "width", "height"].includes(k)) && [...new Set(url.searchParams.keys())].length === [...url.searchParams.keys()].length, "Invalid source parameters");
  if (commit === null) url.searchParams.delete("commit");
  else {
    assert2(isCommit(commit));
    url.searchParams.set("commit", commit);
  }
  if (render) {
    url.searchParams.set("width", render.width);
    url.searchParams.set("height", render.height);
  }
  if (interaction) url.searchParams.set("interaction", "data-elements");
  if (page) {
    url.searchParams.set("pageBackground", page.background.slice(1));
    if (page.colors) url.searchParams.set("themeColors", page.colors.map((color) => color.slice(1)).join(","));
  }
  return url.href;
}
function validRender(render) {
  keys(render, ["width", "height"]);
  assert2([render.width, render.height].every((n) => Number.isInteger(n) && n > 0 && n <= 4e3), "Invalid dimensions");
  assert2(render.width * render.height <= 8e6, "Render area limit exceeded");
}
function walk(root, visit2, depth = 0, count = { value: 0 }) {
  assert2(depth <= LIMIT.depth && ++count.value <= LIMIT.elements, "SVG complexity limit exceeded");
  if (root.nodeType === 1) visit2(root);
  for (const child of Array.from(root.childNodes ?? [])) walk(child, visit2, depth + 1, count);
}
var SVG_NS = "http://www.w3.org/2000/svg";
var tags = new Set("svg g defs style path rect circle ellipse line polyline polygon text tspan textPath title desc clipPath mask linearGradient radialGradient stop pattern use marker symbol".split(" "));
var attrs = new Set("id viewBox width height x y x1 x2 y1 y2 cx cy r rx ry d points transform fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-miterlimit opacity color font-family font-size font-weight font-style text-anchor dominant-baseline alignment-baseline baseline-shift letter-spacing word-spacing textLength lengthAdjust dx dy rotate offset stop-color stop-opacity gradientUnits gradientTransform spreadMethod patternUnits patternContentUnits patternTransform preserveAspectRatio clip-path clip-rule mask maskUnits maskContentUnits marker-start marker-mid marker-end markerWidth markerHeight markerUnits refX refY orient overflow visibility display vector-effect href xlink:href xmlns xmlns:xlink role aria-label aria-labelledby aria-describedby focusable data-grunt-src data-grunt-asset data-grunt-commit style".split(" "));
var styleProperties = new Set("fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset opacity color font-family font-size font-weight font-style text-anchor dominant-baseline alignment-baseline letter-spacing word-spacing clip-path mask".split(" "));
for (const property of ["font-variant", "text-decoration", "direction", "writing-mode", "shape-rendering", "baseline-shift"]) styleProperties.add(property);
for (const attribute of ["class", "type", "shape-rendering", "font-variant", "text-decoration", "direction", "writing-mode", "clipPathUnits", "data-grunt-scope", "data-grunt-object"]) attrs.add(attribute);
var pageStamp = { "data-grunt-page-background": 1, "data-grunt-theme-colors": THEME_SLOTS.length };
function cssValue(value, refs) {
  assert2(!/[\\<>@{}]|\/\*|(?:https?:|data:|javascript:)/i.test(value), "Unsupported SVG CSS");
  const cleaned = value.replace(/url\(\s*['"]?#([\w.:-]+)['"]?\s*\)/g, (_, id) => {
    refs.push(id);
    return "";
  });
  for (const call of cleaned.matchAll(/([\w-]+)\s*\(/g)) assert2(["rgb", "rgba", "hsl", "hsla"].includes(call[1].toLowerCase()), "Unsupported SVG CSS function");
}
function declarations(text, refs) {
  for (const declaration of text.split(";").filter((s) => s.trim())) {
    const colon = declaration.indexOf(":");
    assert2(colon > 0 && styleProperties.has(declaration.slice(0, colon).trim()), "Unsupported SVG style");
    cssValue(declaration.slice(colon + 1), refs);
  }
}
function stylesheet(css, refs) {
  assert2(css.length <= 1e5 && !/[\\<@]|\/\*/.test(css), "Unsupported SVG stylesheet");
  const rules = [], pattern = /\s*([^{}]+)\{([^{}]*)\}/gy;
  let match, at = 0;
  while (match = pattern.exec(css)) {
    at = pattern.lastIndex;
    const selectors = match[1].split(",").map((s) => s.trim().replace(/^svg\[data-grunt-scope="[\w-]+"\]\s+/, ""));
    assert2(selectors.every((s) => /^[.#A-Za-z_][\w.# >:-]*$/.test(s) && !s.includes(":") && !s.includes("..")), "Unsupported SVG selector");
    declarations(match[2], refs);
    rules.push({ selectors, body: match[2] });
  }
  assert2(!css.slice(at).trim(), "Malformed SVG stylesheet");
  return rules;
}
function parseSvg(svg, parseXml) {
  assert2(typeof svg === "string" && bytes2(svg) <= LIMIT.svg, "SVG size limit exceeded");
  assert2(!/<!(?!--)|<\?|[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(svg), "Unsupported SVG declaration");
  const doc = parseXml(svg);
  assert2(doc && !doc.getElementsByTagName("parsererror").length && doc.documentElement?.localName === "svg", "Invalid SVG");
  const ids = /* @__PURE__ */ new Set(), refs = [];
  walk(doc.documentElement, (el) => {
    assert2(el.namespaceURI === SVG_NS && tags.has(el.localName), "Unsupported SVG element");
    if (el.localName === "style") stylesheet(el.textContent ?? "", refs);
    for (const a of Array.from(el.attributes)) {
      assert2(attrs.has(a.name) || Object.hasOwn(pageStamp, a.name) || ["data-grunt-link-version", "version", "xml:space"].includes(a.name), "Unsupported SVG attribute");
      const v = a.value;
      if (a.name === "data-grunt-src") {
        assert2(el === doc.documentElement, "Nested source carrier");
        continue;
      }
      if (Object.hasOwn(pageStamp, a.name)) {
        assert2(el === doc.documentElement && v.split(",").length === pageStamp[a.name] && v.split(",").every(isColor), "Invalid page stamp");
        continue;
      }
      if (a.name === "xmlns" || a.name === "xmlns:xlink") {
        assert2(v === SVG_NS || v === "http://www.w3.org/1999/xlink");
        continue;
      }
      assert2(!/[\\<>\u0000-\u001f]/.test(v) && !/(?:https?:|data:|javascript:|@import|expression\s*\()/i.test(v), "Active SVG content");
      if (a.name === "id") {
        assert2(/^[A-Za-z_][\w.:-]{0,127}$/.test(v) && !ids.has(v), "Invalid or duplicate SVG ID");
        ids.add(v);
      }
      if (a.name === "href" || a.name === "xlink:href") {
        assert2(/^#[A-Za-z_][\w.:-]*$/.test(v), "External SVG reference");
        refs.push(v.slice(1));
      }
      if (a.name === "aria-labelledby" || a.name === "aria-describedby") refs.push(...v.trim().split(/\s+/));
      if (a.name === "style") declarations(v, refs);
      if (a.name === "class") assert2(v.trim().split(/\s+/).every((c) => /^[-A-Za-z_][\w-]*$/.test(c)), "Unsupported SVG class");
      const cleaned = v.replace(/url\(\s*['"]?#([\w.:-]+)['"]?\s*\)/g, (_, id) => {
        refs.push(id);
        return "";
      });
      assert2(!/url\s*\(|\/\*/i.test(cleaned), "Unsupported SVG reference");
    }
  });
  assert2(refs.every((ref) => ids.has(ref)), "Unresolved SVG reference");
  return doc;
}
function validateSvg(svg, binding, render, config, parseXml, detached = false, page) {
  const doc = parseSvg(svg, parseXml), root = doc.documentElement;
  const stamp = (name) => root.hasAttribute(name) ? root.getAttribute(name) : void 0;
  if (stamp("data-grunt-page-background") !== page?.background || stamp("data-grunt-theme-colors") !== page?.colors?.join(","))
    throw notice(page ? 'The Grunt service did not draw a chart for the page a theme asks for. Assemble without "themes", or use a Grunt service that supports them.' : "A chart was drawn for a page the report did not ask for.");
  if (detached) assert2(!root.hasAttribute("data-grunt-src") && root.getAttribute("data-grunt-asset") === binding.assetId && root.getAttribute("data-grunt-commit") === binding.commit, "Detached SVG identity mismatch");
  else {
    assert2(root.getAttribute("data-grunt-link-version") === "1", "Unsupported SVG carrier version");
    const actual = root.getAttribute("data-grunt-src");
    assert2(actual && new URL(actual).searchParams.get("commit") === binding.commit, "Unpinned SVG source");
    const a = new URL(sourceUrl(actual, binding, config)), b = new URL(sourceUrl(binding.view.source, binding, config));
    for (const u of [a, b]) {
      u.searchParams.delete("width");
      u.searchParams.delete("height");
      u.searchParams.sort();
    }
    assert2(a.href === b.href, "SVG source mismatch");
  }
  const vb = root.getAttribute("viewBox")?.trim().split(/[ ,]+/).map(Number);
  assert2(vb?.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0, "Invalid SVG viewBox");
  validRender(render);
  return doc;
}
function displaySvg(svg, placementId, alt, parseXml, serializeXml, render, themeId) {
  const doc = parseSvg(svg, parseXml), root = doc.documentElement, prefix = `grunt-${placementId.length}-${placementId}-${themeId ? themeId + "-" : ""}`;
  const renderId = themeId ? `${placementId}:${themeId}` : placementId;
  if (render) {
    if (!root.hasAttribute("width")) root.setAttribute("width", String(render.width));
    if (!root.hasAttribute("height")) root.setAttribute("height", String(render.height));
  }
  walk(root, (el) => {
    if (el !== root) el.removeAttribute("xmlns");
    el.removeAttribute("xmlns:xlink");
    if (el.hasAttribute("xlink:href")) {
      const href = el.getAttribute("xlink:href");
      el.removeAttribute("xlink:href");
      el.setAttribute("href", href);
    }
    if (el.localName === "style") {
      el.textContent = stylesheet(el.textContent ?? "", []).map((rule) => {
        const selectors = rule.selectors.map((s) => `[data-grunt-render-id="${renderId}"] ` + s.replace(/([.#])([\w-]+)/g, (_, mark, id) => mark + prefix + id)).join(",");
        return `${selectors}{${rule.body.replace(/url\(\s*['"]?#([\w.:-]+)['"]?\s*\)/g, (_, id) => `url(#${prefix}${id})`)}}`;
      }).join("");
    }
    for (const a of Array.from(el.attributes)) {
      let value = a.value;
      if (a.name === "id") value = prefix + value;
      else if (a.name === "class") value = value.trim().split(/\s+/).map((c) => prefix + c).join(" ");
      else if (a.name === "href" || a.name === "xlink:href") value = "#" + prefix + value.slice(1);
      else if (a.name === "aria-labelledby" || a.name === "aria-describedby") value = value.split(/\s+/).map((id) => prefix + id).join(" ");
      else if (a.name !== "data-grunt-src") value = value.replace(/url\(\s*['"]?#([\w.:-]+)['"]?\s*\)/g, (_, id) => `url(#${prefix}${id})`);
      el.setAttribute(a.name, value);
    }
  });
  root.setAttribute("role", "img");
  root.setAttribute("aria-label", alt);
  root.setAttribute("focusable", "false");
  root.setAttribute("data-grunt-render-id", renderId);
  root.removeAttribute("aria-labelledby");
  return serializeXml(root);
}
async function makeSnapshot(svg, binding, render, config, parseXml, detached = false, interaction = null, page) {
  const doc = validateSvg(svg, binding, render, config, parseXml, detached, page);
  const value = { assetId: binding.assetId, commit: binding.commit, render: clone(render), mediaType: "image/svg+xml", svg };
  if (page) value.page = clone(page);
  if (interaction) {
    validateInteraction(interaction, doc.documentElement);
    value.interaction = clone(interaction);
  }
  return { id: await digest(JSON.stringify(value)), value };
}
function boundedJson(text, maxBytes, maxDepth, label = "Report package") {
  assert2(typeof text === "string" && bytes2(text) <= maxBytes, `${label} size limit exceeded`);
  let depth = 0, string = false, escaped = false;
  for (const c of text) {
    if (string) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') string = false;
    } else if (c === '"') string = true;
    else if (c === "{" || c === "[") assert2(++depth <= maxDepth, `${label} nesting limit exceeded`);
    else if (c === "}" || c === "]") depth--;
  }
  return JSON.parse(text);
}
function readPackage(text) {
  return boundedJson(text, LIMIT.package, 24);
}
async function validatePackage(pkg, runtime, adapters2) {
  keys(pkg, ["schemaVersion", "reportId", "reportRevision", "parentRevision", "mode", "profile", "source", "bindings", "placements", "snapshots", "themes", "runtime", "config", "reviewState"]);
  assert2(pkg.schemaVersion === 1 && pkg.profile === "managed-static-v1", "Unsupported report format");
  if (pkg.themes !== void 0) validThemes(pkg.themes);
  const themes = themeIds(pkg);
  assert2(isId(pkg.reportId) && isId(pkg.reportRevision) && (pkg.parentRevision === null || isId(pkg.parentRevision)));
  assert2(["draft", "linked-view", "detached"].includes(pkg.mode));
  keys(pkg.runtime, ["version", "digest"]);
  assert2(pkg.runtime.version === VERSION && await digest(runtime) === pkg.runtime.digest, "Runtime integrity mismatch");
  assert2(!/<\/script|<!--/i.test(runtime), "Invalid runtime embedding");
  keys(pkg.config, ["assetOrigins", "deliveryOrigins", "editorOrigin"]);
  assert2([pkg.config.assetOrigins, pkg.config.deliveryOrigins].every((a) => Array.isArray(a) && a.length <= 8 && a.every((x) => new URL(x).origin === x && x.startsWith("https://"))));
  assert2(new URL(pkg.config.editorOrigin).origin === pkg.config.editorOrigin && pkg.config.editorOrigin.startsWith("https://"));
  assert2(record2(pkg.bindings) && record2(pkg.placements) && record2(pkg.snapshots));
  const placements = Object.entries(pkg.placements), bindings = Object.entries(pkg.bindings);
  assert2(placements.length > 0 && placements.length <= LIMIT.placements && bindings.length > 0 && bindings.length <= LIMIT.placements);
  assert2(Array.isArray(pkg.source) && pkg.source.length <= LIMIT.placements * 2 + 2);
  assert2(pkg.source.at(-1)?.type === "literal" && pkg.source.at(-1).text.startsWith("</body>"), "Missing structural body boundary");
  const slots = /* @__PURE__ */ new Set();
  for (const part of pkg.source) {
    keys(part, part.type === "literal" ? ["type", "text"] : ["type", "placementId"]);
    if (part.type === "literal") assert2(typeof part.text === "string");
    else {
      assert2(part.type === "slot" && isId(part.placementId) && Object.hasOwn(pkg.placements, part.placementId) && !slots.has(part.placementId));
      slots.add(part.placementId);
    }
  }
  assert2(slots.size === placements.length, "Placement/source mismatch");
  assert2(bytes2(runtime) <= 512 * 1024, "Runtime size limit exceeded");
  adapters2.validateSource(pkg.source, Object.keys(pkg.placements));
  const used = /* @__PURE__ */ new Set(), usedBindings = /* @__PURE__ */ new Set();
  assert2(Object.values(pkg.snapshots).reduce((n, s) => n + bytes2(s.svg) + (s.interaction ? bytes2(JSON.stringify(s.interaction)) : 0), 0) <= LIMIT.snapshots, "Total snapshot size limit exceeded");
  let renderedElements = 0;
  const unmanaged = pkg.source.filter((p) => p.type === "literal").map((p) => p.text).join("") + Object.values(pkg.snapshots).map((s) => s.svg).join("");
  for (const [id, b] of bindings) {
    assert2(isId(id));
    keys(b, ["assetId", "commit", "view", "edit", "policy", "editorAvailable"]);
    assert2(b.editorAvailable === void 0 || typeof b.editorAvailable === "boolean", "Invalid editor availability");
    assert2(isAsset(b.assetId) && isCommit(b.commit) && ["pinned", "notify"].includes(b.policy));
    if (pkg.mode === "detached") assert2(b.view === null && !b.edit);
    else {
      keys(b.view, ["source", "linkId"]);
      assert2(typeof b.view.linkId === "string" && b.view.linkId.length <= 100);
      assert2(new URL(b.view.source).searchParams.get("commit") === b.commit);
      sourceUrl(b.view.source, b, pkg.config);
      if (b.edit) {
        assert2(pkg.mode === "draft");
        keys(b.edit, ["source", "linkId"]);
        assert2(typeof b.edit.linkId === "string" && b.edit.linkId.length <= 100);
        sourceUrl(b.edit.source, b, pkg.config);
        assert2(new URL(b.edit.source).searchParams.get("token") !== new URL(b.view.source).searchParams.get("token"), "Edit and view grants must be distinct");
        const token = new URL(b.edit.source).searchParams.get("token");
        assert2(![token, escapeHtml(token), encodeURIComponent(token)].some((value) => unmanaged.includes(value)), "Edit grant escaped its managed section");
      }
    }
  }
  for (const [id, p] of placements) {
    assert2(isId(id));
    keys(p, ["bindingId", "render", "snapshotId", "snapshots", "background", "alt", "interaction", "interactionOptions", "controls", "fit"]);
    if (themes.length) {
      keys(p.snapshots, themes);
      assert2(p.snapshotId === void 0 && Object.keys(p.snapshots).length === themes.length, "Placement needs one drawing per theme");
      if (p.background !== void 0) {
        keys(p.background, themes);
        assert2(Object.values(p.background).every(isColor), "Invalid placement background");
      }
    } else assert2(p.snapshots === void 0 && p.background === void 0 && typeof p.snapshotId === "string", "Placement needs one drawing");
    if (p.controls !== void 0) {
      keys(p.controls, ["edit", "refresh", "checkForUpdates"]);
      assert2(Object.values(p.controls).every((value) => typeof value === "boolean"), "Invalid placement controls");
    }
    assert2(Object.hasOwn(pkg.bindings, p.bindingId) && typeof p.alt === "string" && p.alt.length <= 1e3);
    validRender(p.render);
    assert2(p.interaction === void 0 || p.interaction === true, "Invalid placement interaction flag");
    assert2(p.fit === void 0 || p.fit === "scroll", "Invalid placement fit");
    validateInteractionOptions(p.interactionOptions);
    assert2(p.interactionOptions === void 0 || p.interaction === true, "Interaction options require an interactive placement");
    usedBindings.add(p.bindingId);
    const b = pkg.bindings[p.bindingId];
    for (const [themeId, snapshotId] of placementSnapshots(p)) {
      const s = pkg.snapshots[snapshotId], page = themeId ? placementPage(pkg, p, themeId) : void 0;
      keys(s, ["assetId", "commit", "render", "mediaType", "svg", "page", "interaction"]);
      assert2(s.assetId === b.assetId && s.commit === b.commit && JSON.stringify(s.render) === JSON.stringify(p.render) && s.mediaType === "image/svg+xml");
      assert2(JSON.stringify(s.page) === JSON.stringify(page), "Snapshot was drawn for another page");
      assert2(Object.hasOwn(s, "interaction") === (p.interaction === true), "Placement interaction does not match its snapshot");
      assert2(await digest(JSON.stringify(s)) === snapshotId, "Snapshot integrity mismatch");
      const doc = validateSvg(s.svg, b, p.render, pkg.config, adapters2.parseXml, pkg.mode === "detached", page);
      used.add(snapshotId);
      if (s.interaction) validateInteraction(s.interaction, doc.documentElement);
      renderedElements += doc.getElementsByTagName("*").length;
      assert2(renderedElements <= LIMIT.reportElements, "Report SVG complexity limit exceeded");
    }
  }
  assert2(used.size === Object.keys(pkg.snapshots).length, "Unreferenced snapshots");
  assert2(usedBindings.size === bindings.length, "Unreferenced bindings");
  const publicFields = clone(pkg);
  for (const b of Object.values(publicFields.bindings)) delete b.edit;
  assertNoEditTokens(scriptJson(publicFields), pkg);
  keys(pkg.reviewState, ["analysis", "derivatives"]);
  assert2(["current", "review-required"].includes(pkg.reviewState.analysis) && ["current", "stale"].includes(pkg.reviewState.derivatives));
  assert2(bytes2(scriptJson(pkg)) <= LIMIT.package, "Report package size limit exceeded");
}
var THEME_SWITCH_STYLE = "@media not screen{[data-grunt-theme-render=dark]{display:none!important}}@media screen{:root[data-grunt-theme=light] [data-grunt-theme-render=dark],:root[data-grunt-theme=dark] [data-grunt-theme-render=light]{display:none!important}}@media screen and (prefers-color-scheme:dark){:root:not([data-grunt-theme]) [data-grunt-theme-render=light]{display:none!important}}@media not screen and (prefers-color-scheme:dark){:root:not([data-grunt-theme]) [data-grunt-theme-render=dark]{display:none!important}}";
var paper = (background) => {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(background.slice(at, at + 2), 16));
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5 ? "dark" : "light";
};
function placementMarkup(pkg, id, adapters2) {
  const p = pkg.placements[id], drawing = (themeId, snapshotId) => displaySvg(pkg.snapshots[snapshotId].svg, id, p.alt, adapters2.parseXml, adapters2.serializeXml, p.render, themeId);
  const fit = p.fit === "scroll" ? ' data-grunt-fit="scroll" style="overflow-x:auto"' : "";
  if (!p.snapshots) return `<div data-grunt-placement="${id}"${fit} data-grunt-snapshot-id="${p.snapshotId}">${drawing(null, p.snapshotId)}</div>`;
  const drawings = placementSnapshots(p);
  const style = drawings.length > 1 && pkg.source.find((part) => part.type === "slot").placementId === id ? `<style>${THEME_SWITCH_STYLE}</style>` : "";
  return `<div data-grunt-placement="${id}"${fit}>${style}${drawings.map(([themeId, snapshotId]) => {
    const background = pkg.snapshots[snapshotId].page.background;
    return `<div data-grunt-theme-render="${themeId}" data-grunt-snapshot-id="${snapshotId}" data-grunt-paper="${paper(background)}" style="--grunt-page-background:${background}">${drawing(themeId, snapshotId)}</div>`;
  }).join("")}</div>`;
}
async function serializeReport(pkg, runtime, adapters2) {
  pkg = clone(pkg);
  await validatePackage(pkg, runtime, adapters2);
  const source = pkg.source.slice(0, -1).map((p) => p.type === "literal" ? p.text : placementMarkup(pkg, p.placementId, adapters2)).join("");
  const owned = `<script id="grunt-report-package" type="application/json">${scriptJson(pkg)}</script><script id="grunt-report-runtime">${runtime}</script>`;
  const html = source + owned + pkg.source.at(-1).text;
  assert2(bytes2(html) <= LIMIT.html, "HTML size limit exceeded");
  return html;
}
function pruneSnapshots(pkg) {
  pkg.snapshots = Object.fromEntries([...new Set(Object.values(pkg.placements).flatMap((p) => placementSnapshots(p).map(([, id]) => id)))].map((id) => [id, pkg.snapshots[id]]));
}
function assertNoEditTokens(text, original) {
  for (const b of Object.values(original.bindings)) if (b.edit) {
    const token = new URL(b.edit.source).searchParams.get("token");
    assert2(
      token && ![token, escapeHtml(token), encodeURIComponent(token)].some((value) => text.includes(value)),
      "Edit grant escaped its managed section"
    );
  }
}

// src/network.mjs
async function fetchBounded(url, mediaType, maxBytes, fetcher = fetch) {
  await fetcher.beforeRequest?.();
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 2e4);
  try {
    const response = await fetcher(url, { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store", signal: controller.signal });
    assert2(response.ok && response.headers.get("content-type")?.split(";")[0].trim() === mediaType, "Asset request failed");
    const length = response.headers.get("content-length");
    assert2(!length || Number(length) <= maxBytes, "Asset response too large");
    assert2(response.body, "Missing asset response");
    const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true });
    let size = 0, text = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        assert2(size <= maxBytes, "Asset response too large");
        text += decoder.decode(value, { stream: true });
      }
      return text + decoder.decode();
    } finally {
      await reader.cancel().catch(() => {
      });
    }
  } catch {
    throw new Error("Could not load a valid asset response. Check access and retry.");
  } finally {
    clearTimeout(timer);
  }
}
function representation(link, config) {
  assert2(link?.type === "application/json" && link.schemaVersion === 1, "Unsupported manifest representation");
  return trustedUrl(link.href, config.deliveryOrigins).href;
}
async function manifest(binding, config, { commit = binding.commit, render, edit = false, interaction = false, page, fetcher } = {}) {
  const reference = edit ? binding.edit : binding.view;
  assert2(reference, "Missing asset grant");
  const url = sourceUrl(reference.source, binding, config, commit, render, interaction, page);
  const data = JSON.parse(await fetchBounded(url, "application/json", LIMIT.manifest, fetcher));
  assert2(data.schemaVersion === 1 && data.assetId === binding.assetId && isCommit(data.resolvedCommit) && isCommit(data.latestCommit) && (commit === null || data.resolvedCommit === commit) && data.scope === (edit ? "edit" : "view"), "Manifest identity or scope mismatch");
  assert2(data.links?.self?.type === "application/json" && data.links?.svg?.type === "image/svg+xml", "Unsupported manifest");
  if (render) assert2(data.dimensions?.width === render.width && data.dimensions?.height === render.height, "Render specification mismatch");
  const self = data.links.self.href;
  assert2(new URL(self).searchParams.get("commit") === data.resolvedCommit, "Unpinned manifest source");
  const expected = new URL(sourceUrl(reference.source, binding, config, data.resolvedCommit));
  const actual = new URL(sourceUrl(self, binding, config, data.resolvedCommit));
  for (const u of [expected, actual]) {
    u.searchParams.delete("width");
    u.searchParams.delete("height");
    u.searchParams.sort();
  }
  assert2(expected.href === actual.href, "Manifest source mismatch");
  trustedUrl(data.links.svg.href, config.deliveryOrigins);
  if (interaction) {
    representation(data.links.export, config);
    representation(data.links.data, config);
  }
  return data;
}
async function fetchInteraction(m, binding, svg, config, parseXml, fetcher) {
  const root = parseSvg(svg, parseXml).documentElement;
  const exportJson = boundedJson(await fetchBounded(representation(m.links.export, config), "application/json", LIMIT.export, fetcher), LIMIT.export, 32, "Interaction export");
  const dataJson = boundedJson(await fetchBounded(representation(m.links.data, config), "application/json", LIMIT.data, fetcher), LIMIT.data, 32, "Interaction data");
  return buildInteraction(exportJson, dataJson, binding.commit, root);
}
async function drawPlacement(pkg, placement, adapters2, fetcher, staged = /* @__PURE__ */ new Map()) {
  const b = pkg.bindings[placement.bindingId], interactive = placement.interaction === true, themes = themeIds(pkg);
  let latest;
  for (const themeId of themes.length ? themes : [null]) {
    const page = themeId ? placementPage(pkg, placement, themeId) : void 0, key = JSON.stringify([placement.render, interactive, page]);
    if (!staged.has(key)) {
      const m2 = await manifest(b, pkg.config, { render: placement.render, interaction: interactive, page, fetcher });
      const svg = await fetchBounded(m2.links.svg.href, "image/svg+xml", LIMIT.svg, fetcher);
      const interaction = interactive ? await fetchInteraction(m2, b, svg, pkg.config, adapters2.parseXml, fetcher) : null;
      staged.set(key, { manifest: m2, snapshot: await makeSnapshot(svg, b, placement.render, pkg.config, adapters2.parseXml, false, interaction, page) });
    }
    const { manifest: m, snapshot: s } = staged.get(key);
    latest = m;
    pkg.snapshots[s.id] = s.value;
    if (themeId) (placement.snapshots ??= {})[themeId] = s.id;
    else placement.snapshotId = s.id;
  }
  return latest;
}
async function refreshBinding(pkg, bindingId, commit, adapters2, fetcher) {
  const next = clone(pkg), b = next.bindings[bindingId];
  assert2(b && next.mode !== "detached" && isCommit(commit));
  b.commit = commit;
  b.view.source = sourceUrl(b.view.source, b, next.config);
  if (b.edit) b.edit.source = sourceUrl(b.edit.source, b, next.config);
  if (b.edit) b.editorAvailable = await bindingEditorAvailable(b, next.config, null, fetcher);
  const staged = /* @__PURE__ */ new Map();
  for (const p of Object.values(next.placements).filter((p2) => p2.bindingId === bindingId)) {
    const m = await drawPlacement(next, p, adapters2, fetcher, staged);
    if (!b.edit) b.editorAvailable = hasSupportedEditor(m, next.config);
  }
  next.reviewState = { analysis: "review-required", derivatives: "stale" };
  pruneSnapshots(next);
  return next;
}
function hasSupportedEditor(m, config) {
  try {
    editorUrl(m, config, "capability-check", "file:null");
    return true;
  } catch {
    return false;
  }
}
async function bindingEditorAvailable(binding, config, viewManifest, fetcher) {
  try {
    return hasSupportedEditor(binding.edit ? await manifest(binding, config, { edit: true, fetcher }) : viewManifest, config);
  } catch {
    return false;
  }
}
function editorUrl(m, config, sessionId, returnOrigin) {
  assert2(m.links.editor?.type === "text/html" && ["account", "GruntLink"].includes(m.links.editor.authentication), "No supported editor advertised");
  const url = trustedUrl(m.links.editor.href, [config.editorOrigin]);
  url.searchParams.set("sessionId", sessionId);
  url.searchParams.set("returnOrigin", returnOrigin);
  return url.href;
}
function pacedFetch(fetcher = fetch, intervalMs = 1200) {
  let next = 0;
  return async (...args) => {
    const wait = Math.max(0, next - Date.now());
    next = Math.max(next, Date.now()) + intervalMs;
    if (wait) await new Promise((resolve2) => setTimeout(resolve2, wait));
    return fetcher(...args);
  };
}

// src/author.mjs
var tags2 = new Set("html head body title meta style main header footer nav article section aside div figure figcaption h1 h2 h3 h4 h5 h6 p span strong b em i small br hr ul ol li dl dt dd blockquote pre code table caption thead tbody tfoot tr th td a img".split(" "));
var attributes = new Set("id class style title role lang dir charset name content href src alt width height colspan rowspan scope start value reversed data-grunt-slot".split(" "));
function validateAuthorTree(root, placementIds) {
  const slots = [];
  let count = 0;
  function visit2(node, depth = 0) {
    assert2(depth <= LIMIT.depth && ++count <= 1e5, "HTML complexity limit exceeded");
    const tag = node.tagName?.toLowerCase(), children = Array.from(node.childNodes ?? []);
    if (tag) {
      assert2(tags2.has(tag), "Managed reports require static author HTML; unsupported element");
      const attrs2 = Object.fromEntries(Array.from(node.attrs ?? node.attributes).map((a) => [a.name, a.value]));
      for (const [key, value] of Object.entries(attrs2)) {
        assert2(attributes.has(key) || /^aria-[a-z-]+$/.test(key), "Unsupported author attribute");
        assert2(!/grunt-report-|grunt-ui-/.test(value) && !/[?&#](?:token|access_token)=|GruntLink\s/i.test(value), "Reserved or credential-bearing author content");
        if (key === "id" || key === "class") assert2(!value.split(/\s+/).some((v) => v.startsWith("grunt-")), "Reserved author namespace");
        if (key === "src") assert2(tag === "img" && /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(value), "Only embedded static images are supported");
        if (key === "href") assert2(tag === "a" && (/^#[\w-]+$/.test(value) || /^https:\/\//.test(value)), "Unsupported author link");
        if (key === "style") assert2(!/url\s*\(|@import|\\|expression\s*\(|\/\*/i.test(value), "Unsupported author style");
      }
      if (tag === "meta") assert2(Object.keys(attrs2).every((k) => ["charset", "name", "content"].includes(k)), "Author policy overrides are unsupported");
      if (tag === "style") assert2(!/url\s*\(|@import|\\|<\/script|GruntLink\s|[?&#]token=|\/\*/i.test(children.map((n) => n.value ?? n.textContent ?? "").join("")), "Unsupported author stylesheet");
      if (attrs2["data-grunt-slot"]) {
        const id = attrs2["data-grunt-slot"];
        assert2(isId(id) && placementIds.includes(id) && ["div", "figure", "section"].includes(tag), "Invalid placement slot");
        assert2(children.every((n) => (n.nodeName === "#text" || n.nodeType === 3) && !(n.value ?? n.textContent).trim()), "Slots must be empty");
        slots.push({ id, node });
      }
    }
    for (const child of children) visit2(child, depth + 1);
  }
  visit2(root);
  assert2(slots.length === placementIds.length && new Set(slots.map((s) => s.id)).size === placementIds.length, "Missing or duplicate placement slot");
  return slots;
}

// src/compiler.mjs
var adapters = {
  parseXml: (text) => new DOMParser({ errorHandler: { warning: () => {
    throw new Error("Malformed SVG");
  }, error: () => {
    throw new Error("Malformed SVG");
  }, fatalError: () => {
    throw new Error("Malformed SVG");
  } } }).parseFromString(text, "image/svg+xml"),
  serializeXml: (el) => new XMLSerializer().serializeToString(el),
  validateSource: (parts, ids) => validateAuthorTree(parse(parts.map((p) => p.type === "literal" ? p.text : "").join("")), ids)
};
function visit(node, action, depth = 0, counter = { value: 0 }) {
  assert2(depth <= LIMIT.depth && ++counter.value <= 1e5, "HTML complexity limit exceeded");
  action(node);
  for (const child of node.childNodes ?? []) visit(child, action, depth + 1, counter);
}
function compileSource(html, placementIds) {
  assert2(bytes2(html) <= LIMIT.html && placementIds.length <= LIMIT.placements, "HTML size limit exceeded");
  const errors = [], doc = parse(html, { sourceCodeLocationInfo: true, onParseError: (e) => errors.push(e) }), ranges = [];
  assert2(!errors.some((e) => e.code !== "missing-doctype"), "Malformed author HTML");
  let bodyEnd;
  const slots = validateAuthorTree(doc, placementIds);
  visit(doc, (node) => {
    if (node.tagName === "body") bodyEnd = node.sourceCodeLocation?.endTag;
  });
  for (const { id, node } of slots) {
    const loc = node.sourceCodeLocation;
    assert2(loc?.startTag && loc?.endTag, "Placement needs explicit closing tag");
    ranges.push({ id, start: loc.startTag.endOffset, end: loc.endTag.startOffset });
  }
  assert2(bodyEnd && ranges.length === placementIds.length && new Set(ranges.map((r) => r.id)).size === placementIds.length, "Missing or duplicate placement slot");
  html = html.slice(0, bodyEnd.startOffset) + "</body>" + html.slice(bodyEnd.endOffset);
  ranges.sort((a, b) => a.start - b.start);
  const parts = [];
  let at = 0;
  for (const r of ranges) {
    assert2(r.start >= at);
    parts.push({ type: "literal", text: html.slice(at, r.start) }, { type: "slot", placementId: r.id });
    at = r.end;
  }
  parts.push(
    { type: "literal", text: html.slice(at, bodyEnd.startOffset) },
    { type: "literal", text: html.slice(bodyEnd.startOffset) }
  );
  return parts;
}
function authoredColor(value, where) {
  if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value)) throw notice(`${where} must be a color written as #RRGGBB.`);
  return value.toUpperCase();
}
function authoredThemes(themes, placements) {
  const record3 = (value) => value && typeof value === "object" && !Array.isArray(value), ids = record3(themes) ? Object.keys(themes) : [];
  if (!ids.length || !ids.every((id) => THEME_IDS.includes(id))) throw notice('"themes" names the pages the charts are drawn for: "light", "dark" or both.');
  const result = {};
  for (const id of THEME_IDS.filter((id2) => ids.includes(id2))) {
    const theme = themes[id];
    if (!record3(theme) || !Object.keys(theme).every((key) => ["background", "colors"].includes(key))) throw notice(`themes.${id} takes "background" and, optionally, "colors".`);
    result[id] = { background: authoredColor(theme.background, `themes.${id}.background`) };
    if (theme.colors !== void 0) {
      if (!record3(theme.colors) || Object.keys(theme.colors).length !== THEME_SLOTS.length || !THEME_SLOTS.every((slot) => Object.hasOwn(theme.colors, slot)))
        throw notice(`themes.${id}.colors needs exactly these ten colors: ${THEME_SLOTS.join(", ")}.`);
      result[id].colors = Object.fromEntries(THEME_SLOTS.map((slot) => [slot, authoredColor(theme.colors[slot], `themes.${id}.colors.${slot}`)]));
    }
  }
  for (const p of Object.values(placements)) if (p.background !== void 0) {
    if (!record3(p.background) || !Object.keys(p.background).every((id) => Object.hasOwn(result, id))) throw notice('A placement "background" takes a color for each theme the report declares.');
    p.background = Object.fromEntries(Object.entries(p.background).map(([id, color]) => [id, authoredColor(color, `A placement "background" for ${id}`)]));
  }
  return result;
}
async function assemble({ html, bindings, placements, config, themes, mode = "linked-view", reportId = "report-" + crypto.randomUUID(), runtime }, fetcher) {
  assert2(["draft", "linked-view"].includes(mode), "Assemble a linked report before detaching");
  const pkg = {
    schemaVersion: 1,
    profile: "managed-static-v1",
    reportId,
    reportRevision: "revision-" + crypto.randomUUID(),
    parentRevision: null,
    mode,
    source: compileSource(html, Object.keys(placements)),
    bindings: clone(bindings),
    placements: clone(placements),
    snapshots: {},
    runtime: { version: VERSION, digest: await digest(runtime) },
    config: clone(config),
    reviewState: { analysis: "current", derivatives: "current" }
  };
  for (const p of Object.values(pkg.placements)) {
    if (p.interaction === false) delete p.interaction;
    if (p.fit === "zoom") delete p.fit;
    if (p.fit !== void 0 && p.fit !== "scroll") throw notice('A placement "fit" is "zoom", which shrinks the chart to its slot, or "scroll".');
  }
  if (themes !== void 0) pkg.themes = authoredThemes(themes, pkg.placements);
  else if (Object.values(pkg.placements).some((p) => p.background !== void 0)) throw notice('A placement "background" needs "themes" in the report configuration.');
  for (const b of Object.values(pkg.bindings)) {
    const m = await manifest(b, config, { fetcher });
    b.view.source = sourceUrl(m.links.self.href, b, config);
    if (b.edit) assert2(mode === "draft");
    b.editorAvailable = await bindingEditorAvailable(b, config, m, fetcher);
  }
  for (const p of Object.values(pkg.placements)) await drawPlacement(pkg, p, adapters, fetcher);
  return { pkg, html: await serializeReport(pkg, runtime, adapters) };
}
function extractReport(html) {
  assert2(bytes2(html) <= LIMIT.html, "HTML size limit exceeded");
  const doc = parse(html), found = {};
  visit(doc, (n) => {
    if (n.tagName === "script") {
      const id = n.attrs.find((a) => a.name === "id")?.value;
      if (["grunt-report-package", "grunt-report-runtime"].includes(id)) {
        assert2(!found[id], "Duplicate managed block");
        found[id] = n.childNodes.map((n2) => n2.value ?? "").join("");
      }
    }
  });
  assert2(found["grunt-report-package"] && found["grunt-report-runtime"], "Missing report package");
  return { pkg: readPackage(found["grunt-report-package"]), runtime: found["grunt-report-runtime"] };
}

// src/export.mjs
async function exportMode(pkg, mode, adapters2, fetcher) {
  const copy = clone(pkg);
  assert2(["draft", "linked-view", "detached"].includes(mode));
  assert2(mode !== "draft" || pkg.mode === "draft", "Cannot create edit authority");
  if (mode === "linked-view") {
    assert2(pkg.mode !== "detached", "Detached reports have no grants");
    if (pkg.mode === "draft") for (const b of Object.values(copy.bindings))
      b.editorAvailable = hasSupportedEditor(await manifest(b, copy.config, { fetcher }), copy.config);
    for (const b of Object.values(copy.bindings)) delete b.edit;
  }
  if (mode === "detached" && pkg.mode !== "detached") {
    for (const p of Object.values(copy.placements)) for (const [themeId, snapshotId] of placementSnapshots(p)) {
      const b = copy.bindings[p.bindingId], linked = copy.snapshots[snapshotId], doc = adapters2.parseXml(linked.svg), root = doc.documentElement;
      root.removeAttribute("data-grunt-src");
      root.removeAttribute("data-grunt-link-version");
      root.setAttribute("data-grunt-asset", b.assetId);
      root.setAttribute("data-grunt-commit", b.commit);
      const s = await makeSnapshot(adapters2.serializeXml(root), b, p.render, copy.config, adapters2.parseXml, true, linked.interaction ?? null, linked.page);
      copy.snapshots[s.id] = s.value;
      if (themeId) p.snapshots[themeId] = s.id;
      else p.snapshotId = s.id;
    }
    for (const b of Object.values(copy.bindings)) {
      b.view = null;
      delete b.edit;
      delete b.editorAvailable;
      b.policy = "pinned";
    }
    pruneSnapshots(copy);
  }
  copy.mode = mode;
  if (mode !== "draft") assertNoEditTokens(scriptJson(copy), pkg);
  return copy;
}

// src/cli.mjs
async function run(args) {
  const [command, input, output, vectorFile] = args;
  assert2(
    ["assemble", "regenerate", "detach", "view-copy"].includes(command) && input && output,
    "Usage: node src/cli.mjs assemble config.json output.html | regenerate input.html output.html [commits.json] | detach input.html output.html | view-copy input.html output.html"
  );
  assert2(resolve(input) !== resolve(output), "Choose a new output file");
  let html;
  const fetcher = pacedFetch();
  const trustedRuntime = await readFile(fileURLToPath(new URL("../dist/grunt-report.js", import.meta.url)), "utf8");
  if (command === "assemble") {
    const config = JSON.parse(await readFile(input, "utf8"));
    config.html = await readFile(resolve(config.template), "utf8");
    delete config.template;
    config.runtime = trustedRuntime;
    html = (await assemble(config, fetcher)).html;
  } else {
    const imported = extractReport(await readFile(input, "utf8"));
    let pkg = clone(imported.pkg);
    assert2(await digest(imported.runtime) === await digest(trustedRuntime), "Imported runtime differs from this CLI version; re-import author source");
    await validatePackage(pkg, imported.runtime, adapters);
    const source = pkg.source.map((p) => p.type === "literal" ? p.text : "").join("");
    assert2(JSON.stringify(compileSource(source, Object.keys(pkg.placements))) === JSON.stringify(pkg.source), "Author source needs re-import");
    if (vectorFile) {
      assert2(command === "regenerate");
      const vector = JSON.parse(await readFile(vectorFile, "utf8"));
      for (const [bindingId, commit] of Object.entries(vector)) pkg = await refreshBinding(pkg, bindingId, commit, adapters, fetcher);
    }
    if (command === "detach") pkg = await exportMode(pkg, "detached", adapters, fetcher);
    if (command === "view-copy") pkg = await exportMode(pkg, "linked-view", adapters, fetcher);
    pkg.parentRevision = pkg.reportRevision;
    pkg.reportRevision = "revision-" + crypto.randomUUID();
    html = await serializeReport(pkg, imported.runtime, adapters);
    if (pkg.mode !== "draft") assertNoEditTokens(html, imported.pkg);
  }
  await writeFile(output, html, { encoding: "utf8", flag: "wx" });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2)).catch((error) => {
    console.error(error?.notice === true ? `${error.message} No file was written.` : "Report operation failed. Check input, access and limits; choose a new output path. No existing file was overwritten.");
    process.exitCode = 1;
  });
}
export {
  run
};
