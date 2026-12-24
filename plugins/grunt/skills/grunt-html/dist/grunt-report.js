(() => {
  // src/precise-geometry.mjs
  var EPSILON = 1e-7;
  function shapeForRegion(region) {
    if (region.polygon) return ["path", { d: region.polygon.rings.map((ring) => `M ${ring.map((p) => `${p.x} ${p.y}`).join(" L ")} Z`).join(" "), "fill-rule": region.polygon.fillRule }];
    if (region.sector) return ["path", { d: sectorPath(region.sector), "fill-rule": "evenodd" }];
    if (region.path) return ["path", { d: region.path.data, transform: `translate(${region.path.translateX} ${region.path.translateY}) scale(${region.path.scale})` }];
    return ["rect", { ...region.rect }];
  }
  function containsRegion(region, x, y) {
    const b = region.rect;
    const inside = x >= b.x && y >= b.y && x <= b.x + b.width && y <= b.y + b.height;
    if (region.clipToRect && !inside) return false;
    if (region.sector) return sectorContainsPoint(region.sector, x, y);
    if (region.polygon) return polygonContainsPoint(region.polygon, x, y);
    return inside;
  }
  var radians = (degrees) => degrees * Math.PI / 180;
  var normalizeAngle = (degrees) => (degrees % 360 + 360) % 360;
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
  function polygonContainsPoint(polygon, x, y) {
    if (!isInteractionPolygon(polygon) || !Number.isFinite(x) || !Number.isFinite(y))
      return false;
    let winding = 0;
    for (const ring of polygon.rings)
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const cross = (b.x - a.x) * (y - a.y) - (x - a.x) * (b.y - a.y);
        if (Math.abs(cross) <= EPSILON * Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)) && x >= Math.min(a.x, b.x) - EPSILON && x <= Math.max(a.x, b.x) + EPSILON && y >= Math.min(a.y, b.y) - EPSILON && y <= Math.max(a.y, b.y) + EPSILON)
          return true;
        if (a.y <= y && b.y > y && cross > 0)
          winding++;
        if (a.y > y && b.y <= y && cross < 0)
          winding--;
      }
    return polygon.fillRule === "evenodd" ? Math.abs(winding) % 2 === 1 : winding !== 0;
  }
  function sectorContainsPoint(sector, x, y) {
    if (!isInteractionSector(sector) || !Number.isFinite(x) || !Number.isFinite(y))
      return false;
    const dx = x - sector.centerX;
    const dy = y - sector.centerY;
    const distance = Math.hypot(dx, dy);
    if (distance < sector.innerRadius || distance > sector.outerRadius)
      return false;
    if (Math.abs(sector.sweepAngle) >= 360 - EPSILON)
      return true;
    if (distance === 0 && sector.innerRadius === 0)
      return true;
    const angle = Math.atan2(dy, dx) * 180 / Math.PI;
    const progress = sector.sweepAngle > 0 ? normalizeAngle(angle - normalizeAngle(sector.startAngle)) : normalizeAngle(normalizeAngle(sector.startAngle) - angle);
    return progress <= Math.abs(sector.sweepAngle) + EPSILON;
  }
  function polarPoint(sector, radius, angle) {
    return `${sector.centerX + radius * Math.cos(radians(angle))} ${sector.centerY + radius * Math.sin(radians(angle))}`;
  }
  function sectorPath(sector) {
    if (!isInteractionSector(sector))
      return "";
    const { innerRadius, outerRadius, sweepAngle } = sector;
    const startAngle = normalizeAngle(sector.startAngle);
    const endAngle = startAngle + sweepAngle;
    const clockwise = sweepAngle > 0 ? 1 : 0;
    const reverse = clockwise ? 0 : 1;
    const arc = (radius, angle, large2, direction) => `A ${radius} ${radius} 0 ${large2} ${direction} ${polarPoint(sector, radius, angle)}`;
    if (Math.abs(sweepAngle) >= 360 - EPSILON) {
      const middle = startAngle + sweepAngle / 2;
      const outer2 = `M ${polarPoint(sector, outerRadius, startAngle)} ${arc(outerRadius, middle, 0, clockwise)} ${arc(outerRadius, endAngle, 0, clockwise)} Z`;
      if (innerRadius === 0)
        return outer2;
      return `${outer2} M ${polarPoint(sector, innerRadius, startAngle)} ${arc(innerRadius, startAngle - sweepAngle / 2, 0, reverse)} ${arc(innerRadius, startAngle - sweepAngle, 0, reverse)} Z`;
    }
    const large = Math.abs(sweepAngle) > 180 ? 1 : 0;
    const outer = `M ${polarPoint(sector, outerRadius, startAngle)} ${arc(outerRadius, endAngle, large, clockwise)}`;
    return innerRadius === 0 ? `${outer} L ${sector.centerX} ${sector.centerY} Z` : `${outer} L ${polarPoint(sector, innerRadius, endAngle)} ${arc(innerRadius, startAngle, large, reverse)} Z`;
  }

  // src/interaction-data.mjs
  var fail = (message2) => {
    throw new Error(message2);
  };
  var assert = (condition, message2 = "Invalid interaction data") => {
    if (!condition) fail(message2);
  };
  var record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  var bytes = (value) => new TextEncoder().encode(value).byteLength;
  var INTERACTION_LIMIT = Object.freeze({ bytes: 1024 * 1024, objects: 50, regions: 2e4, components: 50, cells: 2e5, text: 2e3, series: 1e4 });
  var KINDS = /* @__PURE__ */ new Set(["object", "series", "category", "datum", "point", "cell", "group", "gantt", "shape"]);
  var SERIES_TYPES = /* @__PURE__ */ new Set(["segment", "line", "area", "bubble", "slice", "dumbbell", "mekkoSegment", "waterfallSegment"]);
  var POINT_TYPES = /* @__PURE__ */ new Set(["line", "area", "dumbbell", "bubble"]);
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
  function parseViewBox(text2) {
    const vb = String(text2 ?? "").trim().split(/[\s,]+/).map(Number);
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
  function tokenize(format) {
    const sections = [[]];
    let i = 0;
    while (i < format.length) {
      const c = format[i];
      if (c === '"') {
        const end = format.indexOf('"', i + 1);
        if (end < 0) return null;
        sections.at(-1).push({ literal: format.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
      if (c === "\\") {
        if (i + 1 >= format.length) return null;
        sections.at(-1).push({ literal: format[i + 1] });
        i += 2;
        continue;
      }
      if (c === "[") {
        const end = format.indexOf("]", i);
        if (end < 0) return null;
        const body = format.slice(i + 1, end);
        if (body.startsWith("$")) sections.at(-1).push({ literal: body.slice(1).split("-")[0] });
        i = end + 1;
        continue;
      }
      if (c === "_") {
        sections.at(-1).push({ literal: " " });
        i += 2;
        continue;
      }
      if (c === "*") {
        i += 2;
        continue;
      }
      if (c === ";") {
        sections.push([]);
        i++;
        continue;
      }
      if (c === "%") {
        sections.at(-1).push({ percent: true, literal: "%" });
        i++;
        continue;
      }
      if ("0#?.,".includes(c)) {
        sections.at(-1).push({ digit: c });
        i++;
        continue;
      }
      if ("$-+/():! ".includes(c)) {
        sections.at(-1).push({ literal: c });
        i++;
        continue;
      }
      if (/[A-Za-z]/.test(c)) return null;
      sections.at(-1).push({ literal: c });
      i++;
    }
    return sections;
  }
  function compileSection(tokens) {
    const first = tokens.findIndex((t) => t.digit), last = tokens.length - 1 - [...tokens].reverse().findIndex((t) => t.digit);
    if (first < 0) return null;
    const pattern = tokens.slice(first, last + 1);
    if (!pattern.every((t) => t.digit)) return null;
    let text2 = pattern.map((t) => t.digit).join(""), scale = 0;
    while (text2.endsWith(",")) {
      scale++;
      text2 = text2.slice(0, -1);
    }
    const [integer, fraction = ""] = text2.split(".");
    if (fraction.includes(".")) return null;
    return {
      prefix: tokens.slice(0, first).map((t) => t.literal ?? "").join(""),
      suffix: tokens.slice(last + 1).map((t) => t.literal ?? "").join(""),
      percent: tokens.some((t) => t.percent),
      grouping: integer.includes(","),
      minInt: Math.min(21, (integer.match(/0/g) ?? []).length),
      scale: Math.min(scale, 6),
      minFrac: Math.min(20, (fraction.match(/0/g) ?? []).length),
      maxFrac: Math.min(20, fraction.replace(/,/g, "").length)
    };
  }
  function numberFormatter(locale, options) {
    try {
      return new Intl.NumberFormat(locale ?? void 0, options);
    } catch {
      return new Intl.NumberFormat(void 0, options);
    }
  }
  function formatCellValue(value, format, locale) {
    if (value === null || value === void 0) return null;
    if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
    if (typeof value === "string") return value;
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    const general = () => numberFormatter(locale, { maximumFractionDigits: 6 }).format(value);
    if (typeof format !== "string" || !format.trim() || /^general$/i.test(format.trim())) return general();
    const sections = tokenize(format);
    if (!sections) return general();
    const compiled = sections.slice(0, 3).map(compileSection);
    let section = compiled[0], magnitude = value;
    if (value === 0 && compiled[2]) section = compiled[2];
    else if (value < 0 && compiled[1]) {
      section = compiled[1];
      magnitude = -value;
    }
    if (!section) return general();
    if (section.percent) magnitude *= 100;
    magnitude /= 1e3 ** section.scale;
    const digits = numberFormatter(locale, { minimumFractionDigits: section.minFrac, maximumFractionDigits: Math.max(section.minFrac, section.maxFrac), useGrouping: section.grouping, minimumIntegerDigits: Math.max(1, section.minInt) }).format(Math.abs(magnitude));
    const sign = magnitude < 0 ? "-" : "";
    return `${sign}${section.prefix}${digits}${section.suffix}`;
  }
  var componentFor = (interaction, object, region) => interaction.components.find((c) => c.key === (region?.targetObjectKey ?? object.key)) ?? null;
  function seriesTypeFor(component, seriesIndex) {
    if (!component || component.type !== "chart") return null;
    return component.series?.find((s) => s.recordIndex === seriesIndex)?.seriesType ?? component.defaultSeriesType ?? "segment";
  }
  function isPointLike(region, component) {
    if (region.kind === "point") return true;
    return region.kind === "datum" && POINT_TYPES.has(seriesTypeFor(component, region.seriesIndex) ?? "");
  }
  var cellAt = (c, row, col) => {
    const r = c.values[row];
    return Array.isArray(r) && col < r.length ? r[col] ?? null : void 0;
  };
  var formatAt = (c, row, col) => {
    const f = c.numberFormats?.[row]?.[col];
    return typeof f === "string" ? f : null;
  };
  var address = (c, series, category) => c.seriesDirection === "rows" ? [series, category] : c.seriesDirection === "columns" ? [category, series] : null;
  var text = (value) => value === void 0 || value === null || value === "" ? null : String(value);
  function seriesLabel(c, series) {
    const at = address(c, series, 0);
    return (at && text(cellAt(c, ...at))) ?? `Series ${series}`;
  }
  function categoryLabel(c, category) {
    const at = address(c, 0, category);
    return (at && text(cellAt(c, ...at))) ?? `Category ${category}`;
  }
  function valueRow(c, series, category, resolvedValue) {
    const at = address(c, series, category), value = resolvedValue ?? (at ? cellAt(c, ...at) : void 0);
    return { label: seriesLabel(c, series), seriesIndex: series, categoryIndex: category, value: value === void 0 ? null : value, formatted: at ? formatCellValue(value, formatAt(c, ...at), c.locale) : null };
  }
  function seriesIndexes(object, c) {
    const listed = c?.series?.filter((s) => s.visible !== false).map((s) => s.recordIndex);
    if (listed?.length) return listed;
    return [...new Set(object.regions.filter((r) => r.seriesIndex !== void 0).map((r) => r.seriesIndex))].sort((a, b) => a - b);
  }
  function categoryIndexes(object, c) {
    if (c?.categories?.length) return c.categories.map((k) => k.recordIndex);
    const seen = [...new Set(object.regions.filter((r) => r.categoryIndex !== void 0).map((r) => r.categoryIndex))].sort((a, b) => a - b);
    if (seen.length) return seen;
    const count = c.seriesDirection === "rows" ? Math.max(0, ...c.values.map((r) => r.length)) : c.values.length;
    return Array.from({ length: Math.max(0, count - 1) }, (_, i) => i + 1);
  }
  function seriesColor(c, series) {
    return c?.series?.find((s) => s.recordIndex === series)?.color ?? null;
  }
  function resolveHit(interaction, objectIndex, regionIndex) {
    const object = interaction.objects[objectIndex], region = object.regions[regionIndex], c = componentFor(interaction, object, region);
    const hit = { target: { type: "region", object: objectIndex, region: regionIndex }, kind: region.kind, object: { key: object.key, type: object.type }, region, locale: c?.locale ?? null, title: object.type, subtitle: null, rows: [] };
    if (region.kind === "gantt") {
      hit.title = region.gantt.label || region.gantt.elementType;
      hit.subtitle = region.gantt.elementType === "milestone" ? "Milestone" : "Activity";
      hit.rows = (region.gantt.start === region.gantt.end ? [["Date", region.gantt.start]] : [["Start", region.gantt.start], ["End", region.gantt.end]]).map(([label, value]) => ({ label, value, formatted: value }));
      return hit;
    }
    if (region.kind === "shape") hit.title = region.shape.label;
    if (region.kind === "group") {
      hit.title = region.groupLabel || "Group";
      hit.subtitle = region.groupSize === void 0 ? null : `${region.groupSize} points`;
    }
    if (!c) return hit;
    switch (region.kind) {
      case "group": {
        const target = interaction.objects.find((o) => o.key === (region.targetObjectKey ?? object.key));
        hit.rows = (target?.regions ?? []).filter((r) => r.kind === "point" && r.groupKey === region.groupKey).map((r) => {
          const x = valueRow(c, r.seriesIndex, r.xCategoryIndex), y = valueRow(c, r.seriesIndex, r.yCategoryIndex);
          return { label: seriesLabel(c, r.seriesIndex), value: null, formatted: `${categoryLabel(c, r.xCategoryIndex)}: ${x.formatted ?? "\u2014"} \xB7 ${categoryLabel(c, r.yCategoryIndex)}: ${y.formatted ?? "\u2014"}` };
        });
        break;
      }
      case "shape": {
        if (region.shape.elementType === "football-range") {
          const categoryKey = region.shape.elementKey.split(":")[0], datum = object.regions.find((r) => r.categoryKey === categoryKey && r.categoryIndex !== void 0);
          if (datum) {
            hit.title = categoryLabel(c, datum.categoryIndex);
            hit.subtitle = region.shape.label;
            hit.rows = seriesIndexes(object, c).map((s) => valueRow(c, s, datum.categoryIndex));
          }
        }
        if (c.plotType === "sankey") resolveSankey(hit, c, region.shape, object);
        break;
      }
      case "datum":
        hit.title = categoryLabel(c, region.categoryIndex);
        hit.rows = [valueRow(c, region.seriesIndex, region.categoryIndex, region.resolvedValue)];
        break;
      case "category": {
        hit.title = categoryLabel(c, region.categoryIndex);
        hit.rows = seriesIndexes(object, c).map((s) => valueRow(c, s, region.categoryIndex));
        if (isDumbbellRelationship(region, c)) {
          hit.rows = hit.rows.filter((row) => object.regions.some((r) => r.kind === "datum" && r.categoryIndex === region.categoryIndex && r.seriesIndex === row.seriesIndex));
          hit.subtitle = hit.rows.map((row) => row.label).join(" \u2192 ");
          if (hit.rows.length === 2 && c.seriesDirection) {
            const [a, b] = hit.rows, af = formatAt(c, ...address(c, a.seriesIndex, region.categoryIndex)), bf = formatAt(c, ...address(c, b.seriesIndex, region.categoryIndex));
            if (typeof a.value === "number" && typeof b.value === "number" && af === bf) {
              const delta = b.value - a.value, percent = typeof af === "string" && tokenize(af)?.[0]?.some((t) => t.percent);
              if (Number.isFinite(delta)) hit.rows.push({ label: `Change (${b.label} \u2212 ${a.label})`, value: delta, formatted: (delta > 0 ? "+" : "") + (percent ? `${formatCellValue(delta * 100, null, c.locale)} pp` : formatCellValue(delta, af, c.locale)) });
            }
          }
        }
        break;
      }
      case "series":
        hit.title = seriesLabel(c, region.seriesIndex);
        hit.rows = categoryIndexes(interaction.objects.find((o) => o.key === c.key) ?? object, c).map((k) => ({ ...valueRow(c, region.seriesIndex, k), label: categoryLabel(c, k) }));
        break;
      case "point":
        if (region.seriesIndex === void 0) {
          hit.title = object.type;
          hit.subtitle = "Point";
          break;
        }
        hit.title = seriesLabel(c, region.seriesIndex);
        if (region.xCategoryIndex !== void 0 && region.yCategoryIndex !== void 0)
          hit.rows = [region.xCategoryIndex, region.yCategoryIndex].map((k) => ({ ...valueRow(c, region.seriesIndex, k), label: categoryLabel(c, k) }));
        else hit.subtitle = "Point";
        break;
      case "cell": {
        const value = cellAt(c, region.rowIndex, region.columnIndex);
        hit.title = text(cellAt(c, 0, region.columnIndex)) ?? `Column ${region.columnIndex}`;
        hit.rows = [{ label: text(cellAt(c, region.rowIndex, 0)) ?? `Row ${region.rowIndex}`, value: value === void 0 ? null : value, formatted: formatCellValue(value, formatAt(c, region.rowIndex, region.columnIndex), c.locale) }];
        break;
      }
      default:
        hit.title = object.type;
    }
    return hit;
  }
  var isDumbbellRelationship = (region, component) => region.kind === "category" && (component?.defaultSeriesType === "dumbbell" || component?.series?.some((s) => s.visible !== false && s.seriesType === "dumbbell"));
  function validateInteractionOptions(options) {
    const record3 = (v) => v && typeof v === "object" && !Array.isArray(v);
    if (options === void 0) return;
    if (!record3(options) || Object.keys(options).some((k) => k !== "legend")) throw new Error("Invalid interaction options");
    const l = options.legend;
    if (l === void 0) return;
    if (!record3(l) || Object.keys(l).some((k) => !["mode", "maxRows", "categoryIndexes", "description"].includes(k)) || l.mode !== void 0 && !["auto", "summary", "values"].includes(l.mode) || l.maxRows !== void 0 && (!Number.isInteger(l.maxRows) || l.maxRows < 1 || l.maxRows > 12) || l.categoryIndexes !== void 0 && (!Array.isArray(l.categoryIndexes) || l.categoryIndexes.length > 12 || new Set(l.categoryIndexes).size !== l.categoryIndexes.length || !l.categoryIndexes.every((n) => Number.isInteger(n) && n >= 0)) || l.description !== void 0 && (typeof l.description !== "string" || l.description.length > 240)) throw new Error("Invalid legend disclosure options");
  }
  function presentHit(hit, options) {
    if (hit.region?.role !== "legend") return hit;
    const l = options?.legend ?? {}, max = l.maxRows ?? 6, total = hit.rows.length;
    const candidates = l.categoryIndexes ? hit.rows.filter((r) => l.categoryIndexes.includes(r.categoryIndex)) : hit.rows;
    const summary = l.mode === "summary" || (l.mode ?? "auto") === "auto" && !l.categoryIndexes && total > max;
    const rows = summary ? [] : candidates.slice(0, max);
    const noun = hit.kind === "group" ? "points" : "observations";
    const count = summary ? `${total} ${noun}` : rows.length < total ? `${rows.length} of ${total} ${noun}` : null;
    return { ...hit, rows, subtitle: [l.description, count, ...summary ? ["Hover a mark for its values."] : []].filter(Boolean).join(" \xB7 ") || hit.subtitle };
  }
  function resolveSankey(hit, c, shape, object) {
    const node = (key) => {
      const match = /^([A-Za-z0-9+/=]+):(unpinned|-?\d+)$/.exec(key);
      if (!match) return null;
      try {
        return { name: new TextDecoder().decode(Uint8Array.from(atob(match[1]), (c2) => c2.charCodeAt(0))), level: match[2] };
      } catch {
        return null;
      }
    };
    const header = c.values[0] ?? [], levelColumn = header.findIndex((v) => String(v).toLowerCase() === "level");
    if (levelColumn >= 0) return;
    const rows = c.values.slice(1).filter((r) => typeof r[2] === "number" && Number.isFinite(r[2]));
    const row = (label, value) => ({ label, value, formatted: formatCellValue(value, null, c.locale) });
    const flowFor = (key) => {
      const match = /^(.+)>(.+)#(\d+)$/.exec(key);
      if (!match) return null;
      const from = node(match[1]), to = node(match[2]);
      if (!from || !to) return null;
      return rows.filter((r) => r[0] === from.name && r[1] === to.name)[Number(match[3])] ?? null;
    };
    if (shape.elementType === "sankey-link") {
      const flow = flowFor(shape.elementKey);
      if (flow) hit.rows = [row("Flow", flow[2])];
    } else if (shape.elementType === "sankey-node") {
      const n = node(shape.elementKey);
      if (!n) return;
      const rendered = object.regions.filter((r) => r.shape?.elementType === "sankey-link").map((r) => flowFor(r.shape.elementKey)).filter(Boolean);
      const incoming = rendered.filter((r) => r[1] === n.name), outgoing = rendered.filter((r) => r[0] === n.name);
      if (incoming.length) hit.rows.push(row("Incoming", incoming.reduce((n2, r) => n2 + r[2], 0)));
      if (outgoing.length) hit.rows.push(row("Outgoing", outgoing.reduce((n2, r) => n2 + r[2], 0)));
    }
  }
  function resolveCategory(interaction, objectIndex, categoryIndex) {
    const object = interaction.objects[objectIndex], c = componentFor(interaction, object);
    const hit = { target: { type: "category", object: objectIndex, category: categoryIndex }, kind: "category", object: { key: object.key, type: object.type }, region: null, locale: c?.locale ?? null, title: c ? categoryLabel(c, categoryIndex) : object.type, subtitle: null, rows: [] };
    if (!c) return hit;
    hit.rows = seriesIndexes(object, c).map((s) => {
      const regionIndex = object.regions.findIndex((r) => r.kind === "datum" && r.seriesIndex === s && r.categoryIndex === categoryIndex);
      return { ...valueRow(c, s, categoryIndex, object.regions[regionIndex]?.resolvedValue), regionIndex };
    });
    return hit;
  }
  function describeHit(hit) {
    return [hit.title, hit.subtitle, ...hit.rows.map((r) => `${r.label}: ${r.formatted ?? "no value"}`)].filter(Boolean).join(". ");
  }
  function objectModel(interaction, objectIndex) {
    const object = interaction.objects[objectIndex], component = componentFor(interaction, object);
    const pointLike = object.regions.map((r) => isPointLike(r, component));
    const grouped = object.regions.map((r, i) => pointLike[i] && r.kind === "datum" && !r.polygon && r.categoryIndex !== void 0 && component?.primaryOrientation !== "y" && ["line", "area"].includes(seriesTypeFor(component, r.seriesIndex)));
    for (const category of new Set(object.regions.filter((_, i) => grouped[i]).map((r) => r.categoryIndex))) {
      const indexes = object.regions.flatMap((r, i) => grouped[i] && r.categoryIndex === category ? [i] : []), xs = indexes.map((i) => object.regions[i].rect.x + object.regions[i].rect.width / 2);
      if (Math.max(...xs) - Math.min(...xs) > 0.5) for (const i of indexes) grouped[i] = false;
    }
    const categories = [];
    if (grouped.some(Boolean)) {
      const groups = /* @__PURE__ */ new Map();
      object.regions.forEach((r, i) => {
        if (!grouped[i]) return;
        const g = groups.get(r.categoryIndex) ?? { categoryIndex: r.categoryIndex, xs: [], regionIndexes: [] };
        g.xs.push(r.rect.x + r.rect.width / 2);
        g.regionIndexes.push(i);
        groups.set(r.categoryIndex, g);
      });
      const marks = object.regions.filter((_, i) => grouped[i]);
      const yMin = Math.min(...marks.map((r) => r.rect.y)), yMax = Math.max(...marks.map((r) => r.rect.y + r.rect.height));
      const list = [...groups.values()].map((g) => ({ categoryIndex: g.categoryIndex, x: g.xs.reduce((a, b) => a + b, 0) / g.xs.length, regionIndexes: g.regionIndexes, yMin, yMax })).sort((a, b) => a.x - b.x);
      list.forEach((cat, i) => {
        const prev = list[i - 1]?.x, next = list[i + 1]?.x;
        const half = next !== void 0 ? (next - cat.x) / 2 : prev !== void 0 ? (cat.x - prev) / 2 : Math.max(8, object.viewBox.width / 4);
        const left = prev !== void 0 ? (cat.x + prev) / 2 : cat.x - half, right = next !== void 0 ? (cat.x + next) / 2 : cat.x + half;
        cat.band = { x: left, width: Math.max(right - left, 1) };
      });
      categories.push(...list);
    }
    const navigation = [];
    object.regions.forEach((r, i) => {
      if (!grouped[i]) navigation.push({ type: "region", region: i, x: r.rect.x + r.rect.width / 2, y: r.rect.y + r.rect.height / 2 });
    });
    for (const cat of categories) navigation.push({ type: "category", category: cat.categoryIndex, x: cat.x, y: cat.yMin });
    navigation.sort((a, b) => a.x - b.x || a.y - b.y);
    return { object, component, pointLike, grouped, categories, navigation };
  }
  var POINT_HIT_PX = 13;
  var GUIDE_RADIUS_PX = [4, 8];
  var pointHitPad = (rect2, unitsPerPx) => Math.max(0, (POINT_HIT_PX * unitsPerPx - Math.min(rect2.width, rect2.height)) / 2);
  var guideRadius = (rect2, unitsPerPx) => Math.max(GUIDE_RADIUS_PX[0] * unitsPerPx, Math.min(GUIDE_RADIUS_PX[1] * unitsPerPx, Math.max(rect2.width, rect2.height) / 2));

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
  var assert2 = (condition, message2 = "Invalid report data") => {
    if (!condition) throw new Error(message2);
  };
  var notice = (message2) => Object.assign(new Error(message2), { notice: true });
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
  function walk(root, visit, depth = 0, count = { value: 0 }) {
    assert2(depth <= LIMIT.depth && ++count.value <= LIMIT.elements, "SVG complexity limit exceeded");
    if (root.nodeType === 1) visit(root);
    for (const child of Array.from(root.childNodes ?? [])) walk(child, visit, depth + 1, count);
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
  function declarations(text2, refs) {
    for (const declaration of text2.split(";").filter((s) => s.trim())) {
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
  function boundedJson(text2, maxBytes, maxDepth, label = "Report package") {
    assert2(typeof text2 === "string" && bytes2(text2) <= maxBytes, `${label} size limit exceeded`);
    let depth = 0, string = false, escaped = false;
    for (const c of text2) {
      if (string) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') string = false;
      } else if (c === '"') string = true;
      else if (c === "{" || c === "[") assert2(++depth <= maxDepth, `${label} nesting limit exceeded`);
      else if (c === "}" || c === "]") depth--;
    }
    return JSON.parse(text2);
  }
  function readPackage(text2) {
    return boundedJson(text2, LIMIT.package, 24);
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
    assert2(!/<\/script|\x3c!--/i.test(runtime), "Invalid runtime embedding");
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
    const style2 = drawings.length > 1 && pkg.source.find((part) => part.type === "slot").placementId === id ? `<style>${THEME_SWITCH_STYLE}</style>` : "";
    return `<div data-grunt-placement="${id}"${fit}>${style2}${drawings.map(([themeId, snapshotId]) => {
      const background = pkg.snapshots[snapshotId].page.background;
      return `<div data-grunt-theme-render="${themeId}" data-grunt-snapshot-id="${snapshotId}" data-grunt-paper="${paper(background)}" style="--grunt-page-background:${background}">${drawing(themeId, snapshotId)}</div>`;
    }).join("")}</div>`;
  }
  async function serializeReport(pkg, runtime, adapters2) {
    pkg = clone(pkg);
    await validatePackage(pkg, runtime, adapters2);
    const source = pkg.source.slice(0, -1).map((p) => p.type === "literal" ? p.text : placementMarkup(pkg, p.placementId, adapters2)).join("");
    const owned = `<script id="grunt-report-package" type="application/json">${scriptJson(pkg)}<\/script><script id="grunt-report-runtime">${runtime}<\/script>`;
    const html = source + owned + pkg.source.at(-1).text;
    assert2(bytes2(html) <= LIMIT.html, "HTML size limit exceeded");
    return html;
  }
  function pruneSnapshots(pkg) {
    pkg.snapshots = Object.fromEntries([...new Set(Object.values(pkg.placements).flatMap((p) => placementSnapshots(p).map(([, id]) => id)))].map((id) => [id, pkg.snapshots[id]]));
  }
  function assertNoEditTokens(text2, original) {
    for (const b of Object.values(original.bindings)) if (b.edit) {
      const token = new URL(b.edit.source).searchParams.get("token");
      assert2(
        token && ![token, escapeHtml(token), encodeURIComponent(token)].some((value) => text2.includes(value)),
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
      let size = 0, text2 = "";
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          assert2(size <= maxBytes, "Asset response too large");
          text2 += decoder.decode(value, { stream: true });
        }
        return text2 + decoder.decode();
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
  function rateLimitedFetch(fetcher = fetch, { limit = 24, windowMs = 6e4, active = () => true } = {}) {
    let requests = [], tail = Promise.resolve();
    const wrapped = (...args) => fetcher(...args);
    wrapped.beforeRequest = () => {
      const admitted = tail.then(async () => {
        for (; ; ) {
          assert2(active(), "Report session ended");
          const now = Date.now();
          requests = requests.filter((t) => now - t < windowMs);
          if (requests.length < limit) {
            requests.push(now);
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, Math.max(1, requests[0] + windowMs - now)));
        }
      });
      tail = admitted.catch(() => {
      });
      return admitted;
    };
    return wrapped;
  }

  // src/author.mjs
  var tags2 = new Set("html head body title meta style main header footer nav article section aside div figure figcaption h1 h2 h3 h4 h5 h6 p span strong b em i small br hr ul ol li dl dt dd blockquote pre code table caption thead tbody tfoot tr th td a img".split(" "));
  var attributes = new Set("id class style title role lang dir charset name content href src alt width height colspan rowspan scope start value reversed data-grunt-slot".split(" "));
  function validateAuthorTree(root, placementIds) {
    const slots = [];
    let count = 0;
    function visit(node, depth = 0) {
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
      for (const child of children) visit(child, depth + 1);
    }
    visit(root);
    assert2(slots.length === placementIds.length && new Set(slots.map((s) => s.id)).size === placementIds.length, "Missing or duplicate placement slot");
    return slots;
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

  // src/interaction.mjs
  var SVG_NS2 = "http://www.w3.org/2000/svg";
  var mounts = /* @__PURE__ */ new WeakMap();
  var THEME_VARIABLES = Object.freeze({
    // The optional shared accent is deliberately unset so default states differ.
    "--grunt-interaction-hover": "var(--grunt-interaction-accent, #D97B2F)",
    "--grunt-interaction-selection": "var(--grunt-interaction-accent, #0A3C47)",
    "--grunt-interaction-surface": "#FFFFFF",
    "--grunt-tooltip-background": "#0F2233",
    "--grunt-tooltip-color": "#FFFFFF",
    "--grunt-tooltip-muted": "#B7C7D4",
    "--grunt-tooltip-border": "#314759"
  });
  var INTERACTION_STYLE = [
    ".grunt-interactive{position:relative}",
    ".grunt-interaction-layer{position:absolute;overflow:visible;outline:none;user-select:none;-webkit-user-select:none;pointer-events:none;",
    "--grunt-ia-hover:var(--grunt-interaction-hover,var(--grunt-interaction-accent,#D97B2F));--grunt-ia-selection:var(--grunt-interaction-selection,var(--grunt-interaction-accent,#0A3C47));--grunt-ia-surface:var(--grunt-interaction-surface,var(--grunt-page-background,#FFFFFF))}",
    ".grunt-interaction-layer:focus-visible{outline:2px solid var(--grunt-ia-hover);outline-offset:2px}",
    ".grunt-interaction-object{overflow:visible}",
    ".grunt-hit{fill:#000;fill-opacity:0;stroke:none;pointer-events:none}",
    ".grunt-hit-band{cursor:crosshair}",
    ".grunt-hit-hover{fill:var(--grunt-ia-hover);fill-opacity:.035;stroke:var(--grunt-ia-hover);stroke-width:1.5px;vector-effect:non-scaling-stroke}",
    ".grunt-hit-selected{fill:var(--grunt-ia-selection);fill-opacity:.06;stroke:var(--grunt-ia-selection);stroke-width:2.5px;vector-effect:non-scaling-stroke}",
    ".grunt-series-band{fill:none;stroke:var(--grunt-ia-hover);stroke-width:5px;stroke-opacity:.20;vector-effect:non-scaling-stroke}",
    ".grunt-series-band.grunt-guide-selected{stroke:var(--grunt-ia-selection);stroke-width:7px;stroke-opacity:.30}",
    ".grunt-guide-layer *{pointer-events:none}",
    ".grunt-guide-line{stroke:var(--grunt-ia-hover);stroke-width:1px;stroke-dasharray:4 3;vector-effect:non-scaling-stroke}",
    ".grunt-guide-rect{fill:var(--grunt-ia-hover);fill-opacity:.035;stroke:var(--grunt-ia-hover);stroke-width:1.5px;vector-effect:non-scaling-stroke}",
    ".grunt-guide-point{fill:var(--grunt-ia-surface);stroke:var(--grunt-ia-hover);stroke-width:2px;vector-effect:non-scaling-stroke}",
    ".grunt-guide-selected{stroke:var(--grunt-ia-selection)}",
    ".grunt-guide-line.grunt-guide-selected{stroke-dasharray:none;stroke-width:1.5px}",
    ".grunt-guide-rect.grunt-guide-selected{fill:var(--grunt-ia-selection);fill-opacity:.06;stroke-width:2.5px}",
    ".grunt-guide-point.grunt-guide-selected{stroke-width:3px}",
    ".grunt-tooltip{position:absolute;z-index:20;pointer-events:none;box-sizing:border-box;min-width:min(140px,calc(100vw - 24px));max-width:min(320px,calc(100vw - 24px));max-height:min(420px,calc(100dvh - 24px));overflow:auto;padding:10px 12px;border-radius:7px;",
    'background:var(--grunt-tooltip-background,#0F2233);color:var(--grunt-tooltip-color,#FFFFFF);border:1px solid var(--grunt-tooltip-border,#314759);box-shadow:0 6px 18px rgba(15,34,51,.28);font:12px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}',
    ".grunt-tooltip-pinned{pointer-events:auto;user-select:text;-webkit-user-select:text}",
    ".grunt-tooltip-header{font-weight:600;margin-bottom:4px}",
    ".grunt-tooltip-sub{color:var(--grunt-tooltip-muted,#B7C7D4);font-size:11px;margin-bottom:4px}",
    ".grunt-tooltip-row{display:flex;align-items:center;gap:8px;padding:1px 0}",
    ".grunt-tooltip-swatch{flex:none;width:9px;height:9px;border-radius:2px;background:var(--grunt-interaction-accent,#D97B2F)}",
    ".grunt-tooltip-label{flex:1 1 auto;min-width:0;color:var(--grunt-tooltip-muted,#B7C7D4);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    ".grunt-tooltip-value{flex:none;font-weight:600;font-variant-numeric:tabular-nums}",
    ".grunt-tooltip-empty{font-weight:400;color:var(--grunt-tooltip-muted,#B7C7D4)}",
    // Defaults on dark paper, where the light-paper selection and tooltip colors disappear. :where keeps
    // the specificity of the rules above, so a token the host sets wins exactly as it does on light paper.
    ":where([data-grunt-paper=dark]) .grunt-interaction-layer{--grunt-ia-selection:var(--grunt-interaction-selection,var(--grunt-interaction-accent,#E6EEF2))}",
    ":where([data-grunt-paper=dark]) .grunt-tooltip{background:var(--grunt-tooltip-background,#F4F7F9);color:var(--grunt-tooltip-color,#0F2233);border-color:var(--grunt-tooltip-border,#C9D6DF)}",
    ":where([data-grunt-paper=dark]) :is(.grunt-tooltip-sub,.grunt-tooltip-label,.grunt-tooltip-empty){color:var(--grunt-tooltip-muted,#4A6072)}",
    "@media(forced-colors:active){.grunt-hit-hover,.grunt-hit-selected,.grunt-guide-line,.grunt-guide-point,.grunt-series-band{stroke:Highlight;forced-color-adjust:none}.grunt-tooltip{border:1px solid CanvasText;background:Canvas;color:CanvasText}.grunt-tooltip-label,.grunt-tooltip-sub{color:CanvasText}}",
    "@media print{.grunt-interaction-layer,.grunt-tooltip{display:none!important}}"
  ].join("");
  var counter = 0;
  function ensureStyle(doc) {
    if (doc.getElementById("grunt-interaction-style")) return;
    const style2 = doc.createElement("style");
    style2.id = "grunt-interaction-style";
    style2.textContent = INTERACTION_STYLE;
    doc.head.append(style2);
  }
  function svgEl(doc, name, attrs2 = {}) {
    const el = doc.createElementNS(SVG_NS2, name);
    for (const [k, v] of Object.entries(attrs2)) if (v !== void 0 && v !== null) el.setAttribute(k, String(v));
    return el;
  }
  function copyAttrs(source, target, names) {
    for (const n of names) {
      const v = source.getAttribute(n);
      if (v !== null) target.setAttribute(n, v);
    }
  }
  var targetKey = (t) => t ? `${t.type === "region" ? "r" : "c"}:${t.object}:${t.type === "region" ? t.region : t.category}` : null;
  var sameTarget = (a, b) => targetKey(a) === targetKey(b);
  function mountInteraction({ container, svg, interaction, interactionOptions, label = "Interactive chart", onHoverChange, onSelectionChange }) {
    const doc = container?.ownerDocument, win = doc?.defaultView;
    if (!win || !svg || svg.namespaceURI !== SVG_NS2 || svg.localName !== "svg" || !container.contains(svg)) throw new Error("mountInteraction needs the rendered <svg> inside its container");
    validateInteraction(interaction, svg);
    validateInteractionOptions(interactionOptions);
    mounts.get(container)?.destroy();
    ensureStyle(doc);
    const id = `grunt-ia-${++counter}`, viewports = objectViewports(svg);
    const models = interaction.objects.map((_, i) => objectModel(interaction, i));
    const overlay = svgEl(doc, "svg", { class: "grunt-interaction-layer", role: "listbox", tabindex: "0", "aria-label": label, "aria-multiselectable": "false", viewBox: svg.getAttribute("viewBox") });
    copyAttrs(svg, overlay, ["preserveAspectRatio"]);
    overlay.id = id;
    overlay.setAttribute("aria-describedby", `${id}-hint`);
    const hint = doc.createElement("span");
    hint.id = `${id}-hint`;
    hint.hidden = true;
    hint.textContent = "Use arrow keys to move between data points, Enter to select, Escape to clear.";
    const options = /* @__PURE__ */ new Map(), regionElements = [], layers = [], inners = [];
    models.forEach((model, o) => {
      const wrapper = svgEl(doc, "g");
      copyAttrs(viewports[o].wrapper, wrapper, ["transform"]);
      const inner = svgEl(doc, "svg", { class: "grunt-interaction-object" });
      copyAttrs(viewports[o].svg, inner, ["viewBox", "width", "height", "x", "y", "preserveAspectRatio"]);
      const hits = svgEl(doc, "g"), guide = svgEl(doc, "g", { class: "grunt-guide-layer" });
      for (const cat of model.categories) {
        const target = { type: "category", object: o, category: cat.categoryIndex };
        const el = svgEl(doc, "rect", { class: "grunt-hit grunt-hit-band", x: cat.band.x, y: cat.yMin - 6, width: cat.band.width, height: cat.yMax - cat.yMin + 12, role: "option", "aria-selected": "false", id: `${id}-o${o}-c${cat.categoryIndex}` });
        el.dataset.gruntHit = targetKey(target);
        el.setAttribute("aria-label", describeHit(resolveCategory(interaction, o, cat.categoryIndex)));
        hits.append(el);
        options.set(targetKey(target), el);
      }
      regionElements.push(model.object.regions.map((r, ri) => {
        const [tag, attributes2] = shapeForRegion(r);
        const el = svgEl(doc, tag, { class: "grunt-hit", ...attributes2 });
        if (r.clipToRect) {
          const clip = svgEl(doc, "clipPath", { id: `${id}-clip-${o}-${ri}` });
          clip.append(svgEl(doc, "rect", r.rect));
          inner.append(clip);
          el.setAttribute("clip-path", `url(#${clip.id})`);
        }
        if (model.grouped[ri]) {
          el.dataset.gruntHit = targetKey({ type: "category", object: o, category: r.categoryIndex });
          el.setAttribute("aria-hidden", "true");
        } else {
          const target = { type: "region", object: o, region: ri };
          el.dataset.gruntHit = targetKey(target);
          el.id = `${id}-o${o}-r${ri}`;
          el.setAttribute("role", "option");
          el.setAttribute("aria-selected", "false");
          el.setAttribute("aria-label", describeHit(presentHit(resolveHit(interaction, o, ri), interactionOptions)));
          options.set(targetKey(target), el);
        }
        hits.append(el);
        return el;
      }));
      inner.append(hits, guide);
      wrapper.append(inner);
      overlay.append(wrapper);
      layers.push(guide);
      inners.push(inner);
    });
    const navigation = models.flatMap((m, o) => m.navigation.map((n) => n.type === "region" ? { type: "region", object: o, region: n.region } : { type: "category", object: o, category: n.category }));
    const tooltip = doc.createElement("div");
    tooltip.className = "grunt-tooltip";
    tooltip.setAttribute("role", "tooltip");
    tooltip.id = `${id}-tip`;
    tooltip.hidden = true;
    container.classList.add("grunt-interactive");
    container.append(overlay, tooltip, hint);
    let hover = null, selected = null, active = null, pointerFocus = false, destroyed = false, pointer = null, down = null;
    const resolve = (t) => presentHit(t.type === "region" ? resolveHit(interaction, t.object, t.region) : resolveCategory(interaction, t.object, t.category), interactionOptions);
    const isText = (event) => !!event.target?.closest?.('text,tspan,textPath,a,button,input,select,textarea,[contenteditable="true"]');
    const selectingText = () => !!win.getSelection()?.toString();
    function parseTarget(event) {
      if (!svg.contains(event.target) || isText(event)) return null;
      for (let o = models.length - 1; o >= 0; o--) {
        const matrix = inners[o].getScreenCTM();
        if (!matrix) continue;
        const p = new win.DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse()), model = models[o];
        const vb = model.object.viewBox;
        if (p.x < vb.x || p.y < vb.y || p.x > vb.x + vb.width || p.y > vb.y + vb.height) continue;
        for (let ri = model.object.regions.length - 1; ri >= 0; ri--) {
          const r = model.object.regions[ri];
          let hit = containsRegion(r, p.x, p.y);
          if (isDumbbellRelationship(r, model.component)) continue;
          if (!hit && model.pointLike[ri] && !r.sector && !r.polygon) {
            const pad = pointHitPad(r.rect, 1 / Math.hypot(matrix.a, matrix.b));
            hit = containsRegion({ rect: { x: r.rect.x - pad, y: r.rect.y - pad, width: r.rect.width + 2 * pad, height: r.rect.height + 2 * pad } }, p.x, p.y);
          }
          if (hit) return model.grouped[ri] ? { type: "category", object: o, category: r.categoryIndex } : { type: "region", object: o, region: ri };
        }
        for (let ri = model.object.regions.length - 1; ri >= 0; ri--) {
          const r = model.object.regions[ri];
          if (!isDumbbellRelationship(r, model.component)) continue;
          const b = r.rect, vertical = b.height >= b.width, pad = 5 / (vertical ? Math.hypot(matrix.a, matrix.b) : Math.hypot(matrix.c, matrix.d));
          const rect2 = vertical ? { ...b, x: b.x - pad, width: b.width + 2 * pad } : { ...b, y: b.y - pad, height: b.height + 2 * pad };
          if (containsRegion({ rect: rect2 }, p.x, p.y)) return { type: "region", object: o, region: ri };
        }
        for (const cat of model.categories) if (p.x >= cat.band.x && p.x <= cat.band.x + cat.band.width && p.y >= cat.yMin - 6 && p.y <= cat.yMax + 6) return { type: "category", object: o, category: cat.categoryIndex };
      }
      return null;
    }
    function rowColor(o, row) {
      if (row.seriesIndex === void 0) return null;
      let color = seriesColor(models[o].component, row.seriesIndex);
      if (color && /^#[0-9a-fA-F]{8}$/.test(color)) color = `#${color.slice(3)}${color.slice(1, 3)}`;
      return color;
    }
    const unitsPerPx = (o) => {
      const m = inners[o].getScreenCTM();
      return m ? 1 / Math.hypot(m.a, m.b) : 0.75;
    };
    function drawCategory(t, state) {
      const model = models[t.object], layer = layers[t.object], cat = model.categories.find((c) => c.categoryIndex === t.category);
      if (!cat) return;
      layer.append(svgEl(doc, "line", { class: `grunt-guide-line grunt-guide-${state}`, x1: cat.x, x2: cat.x, y1: cat.yMin - 6, y2: cat.yMax + 6 }));
      model.object.regions.forEach((r, i) => {
        if (r.kind !== "datum" || r.categoryIndex !== t.category) return;
        if (model.pointLike[i] && !r.polygon) {
          const point = svgEl(doc, "circle", { class: `grunt-guide-point grunt-guide-${state}`, cx: r.rect.x + r.rect.width / 2, cy: r.rect.y + r.rect.height / 2, r: guideRadius(r.rect, unitsPerPx(t.object)) });
          const color = rowColor(t.object, { seriesIndex: r.seriesIndex });
          if (color) point.style.fill = color;
          layer.append(point);
        } else {
          const [tag, attrs2] = shapeForRegion(r);
          layer.append(svgEl(doc, tag, { class: `grunt-guide-rect grunt-guide-${state}`, ...attrs2 }));
        }
      });
    }
    function draw(t, state) {
      const option = options.get(targetKey(t));
      if (state === "selected") option?.setAttribute("aria-selected", "true");
      if (t.type === "category") return drawCategory(t, state);
      const model = models[t.object], r = model.object.regions[t.region];
      if (isDumbbellRelationship(r, model.component)) {
        const b = r.rect, vertical = b.height >= b.width;
        layers[t.object].append(svgEl(doc, "line", { class: `grunt-series-band grunt-guide-${state}`, x1: vertical ? b.x + b.width / 2 : b.x, x2: vertical ? b.x + b.width / 2 : b.x + b.width, y1: vertical ? b.y : b.y + b.height / 2, y2: vertical ? b.y + b.height : b.y + b.height / 2 }));
        for (const mark of model.object.regions) if (mark.kind === "datum" && mark.categoryIndex === r.categoryIndex) {
          const [tag, attrs2] = mark.sector || mark.polygon ? shapeForRegion(mark) : ["circle", { cx: mark.rect.x + mark.rect.width / 2, cy: mark.rect.y + mark.rect.height / 2, r: Math.max(mark.rect.width, mark.rect.height) / 2 }];
          const el = svgEl(doc, tag, { class: `grunt-guide-rect grunt-guide-${state}`, ...attrs2 });
          const ri = model.object.regions.indexOf(mark);
          if (mark.clipToRect) el.setAttribute("clip-path", `url(#${id}-clip-${t.object}-${ri})`);
          layers[t.object].append(el);
        }
        return;
      }
      if (r.kind === "group") {
        const target = models.findIndex((m) => m.object.key === (r.targetObjectKey ?? model.object.key));
        if (target >= 0) {
          for (const mark of models[target].object.regions) if (mark.kind === "point" && mark.groupKey === r.groupKey) {
            const [tag, attrs2] = shapeForRegion(mark);
            layers[target].append(svgEl(doc, tag, { class: `grunt-guide-rect grunt-guide-${state}`, ...attrs2 }));
          }
        }
      }
      if (r.kind === "series") {
        const target = models.findIndex((m) => m.object.key === (r.targetObjectKey ?? model.object.key));
        if (target >= 0) {
          for (const line of models[target].object.seriesOutlines ?? []) if (line.seriesIndex === r.seriesIndex) {
            const [tag, attrs2] = shapeForRegion(line);
            layers[target].append(svgEl(doc, tag, { class: `grunt-series-band grunt-guide-${state}`, ...attrs2 }));
          }
        }
        if (target >= 0 && r.role === "legend") {
          for (const mark of models[target].object.regions) if (mark.seriesIndex === r.seriesIndex && mark.role !== "legend" && ["datum", "point", "series"].includes(mark.kind)) {
            const [tag, attrs2] = shapeForRegion(mark);
            layers[target].append(svgEl(doc, tag, { class: `grunt-guide-rect grunt-guide-${state}`, ...attrs2 }));
          }
        }
      }
      if (model.pointLike[t.region] && !r.sector && !r.polygon) layers[t.object].append(svgEl(doc, "circle", { class: `grunt-guide-point grunt-guide-${state}`, cx: r.rect.x + r.rect.width / 2, cy: r.rect.y + r.rect.height / 2, r: guideRadius(r.rect, unitsPerPx(t.object)) }));
      else option?.classList.add(`grunt-hit-${state}`);
    }
    function paint() {
      for (const el of options.values()) {
        el.classList.remove("grunt-hit-hover", "grunt-hit-selected");
        el.setAttribute("aria-selected", "false");
      }
      for (const layer of layers) layer.replaceChildren();
      if (selected) draw(selected, "selected");
      const shown = hover ?? active;
      if (shown && !sameTarget(shown, selected)) draw(shown, "hover");
    }
    function anchorRect(t) {
      const el = options.get(targetKey(t)) ?? regionElements[t.object][t.region], b = el.getBoundingClientRect();
      if (t.type !== "category") return b;
      const cat = models[t.object].categories.find((c) => c.categoryIndex === t.category);
      const marks = cat.regionIndexes.map((ri) => regionElements[t.object][ri].getBoundingClientRect());
      const top = Math.min(...marks.map((m) => m.top)), bottom = Math.max(...marks.map((m) => m.bottom));
      return { left: b.left + b.width / 2 - 1, width: 2, top, bottom, height: bottom - top };
    }
    function visibleBox() {
      const box = { left: 8, top: 8, right: win.innerWidth - 8, bottom: win.innerHeight - 8 };
      for (let el = container; el && el !== doc.body; el = el.parentElement) {
        const { overflowX, overflowY } = win.getComputedStyle(el);
        if (overflowX === "visible" && overflowY === "visible" || !el.clientWidth) continue;
        const r = el.getBoundingClientRect(), left = r.left + el.clientLeft, top = r.top + el.clientTop;
        if (overflowX !== "visible") {
          box.left = Math.max(box.left, left);
          box.right = Math.min(box.right, left + el.clientWidth);
        }
        if (overflowY !== "visible") {
          box.top = Math.max(box.top, top);
          box.bottom = Math.min(box.bottom, top + el.clientHeight);
        }
      }
      return box;
    }
    function position(t) {
      const anchor = anchorRect(t), c = container.getBoundingClientRect(), box = visibleBox(), w = tooltip.offsetWidth, h = tooltip.offsetHeight, gap = 12;
      let left = hover && pointer ? pointer.x + 16 : anchor.left + anchor.width / 2 - w / 2;
      if (hover && pointer && left + w > box.right) left = pointer.x - w - 16;
      left = Math.max(box.left, Math.min(left, box.right - w));
      let top = hover && pointer ? pointer.y + 16 : anchor.top - h - gap;
      if (hover && pointer && top + h > box.bottom) top = pointer.y - h - 16;
      if (top < box.top) top = anchor.bottom + gap;
      if (top + h > box.bottom) top = Math.max(box.top, box.bottom - h);
      tooltip.style.left = `${left - c.left - container.clientLeft + container.scrollLeft}px`;
      tooltip.style.top = `${top - c.top - container.clientTop + container.scrollTop}px`;
    }
    function showTooltip() {
      const t = hover ?? active ?? selected;
      if (!t) {
        tooltip.hidden = true;
        tooltip.replaceChildren();
        overlay.setAttribute("aria-describedby", `${id}-hint`);
        return;
      }
      const hit = resolve(t);
      tooltip.replaceChildren();
      tooltip.classList.toggle("grunt-tooltip-pinned", !(hover ?? active) && !!selected);
      const header = doc.createElement("div");
      header.className = "grunt-tooltip-header";
      header.textContent = hit.title;
      tooltip.append(header);
      if (hit.subtitle) {
        const sub = doc.createElement("div");
        sub.className = "grunt-tooltip-sub";
        sub.textContent = hit.subtitle;
        tooltip.append(sub);
      }
      for (const row of hit.rows) {
        const line = doc.createElement("div");
        line.className = "grunt-tooltip-row";
        const swatch = doc.createElement("span");
        swatch.className = "grunt-tooltip-swatch";
        const color = rowColor(t.object, row);
        if (color) {
          swatch.style.backgroundColor = color;
          line.append(swatch);
        }
        const name = doc.createElement("span");
        name.className = "grunt-tooltip-label";
        name.textContent = row.label;
        const value = doc.createElement("span");
        value.className = "grunt-tooltip-value";
        if (row.formatted === null) {
          value.textContent = "\u2014";
          value.classList.add("grunt-tooltip-empty");
          value.setAttribute("aria-label", "No value");
        } else value.textContent = row.formatted;
        line.append(name, value);
        tooltip.append(line);
      }
      tooltip.hidden = false;
      overlay.setAttribute("aria-describedby", `${id}-hint ${id}-tip`);
      position(t);
    }
    const update = () => {
      if (destroyed) return;
      paint();
      showTooltip();
    };
    function setHover(t) {
      if (sameTarget(t, hover)) return;
      hover = t;
      update();
      onHoverChange?.(t ? resolve(t) : null);
    }
    function setActive(t) {
      active = t;
      if (t) overlay.setAttribute("aria-activedescendant", options.get(targetKey(t)).id);
      else overlay.removeAttribute("aria-activedescendant");
      update();
    }
    function setSelection(t) {
      if (sameTarget(t, selected)) return;
      selected = t;
      update();
      onSelectionChange?.(t ? resolve(t) : null);
    }
    const toggle = (t) => setSelection(sameTarget(t, selected) ? null : t);
    function layout() {
      if (destroyed) return;
      const r = svg.getBoundingClientRect(), c = container.getBoundingClientRect();
      overlay.style.left = `${r.left - c.left - container.clientLeft + container.scrollLeft}px`;
      overlay.style.top = `${r.top - c.top - container.clientTop + container.scrollTop}px`;
      overlay.style.width = `${r.width}px`;
      overlay.style.height = `${r.height}px`;
      if (!tooltip.hidden) position(hover ?? active ?? selected);
    }
    const reposition = () => {
      if (destroyed) return;
      pointer = null;
      setHover(null);
      setActive(null);
      if (!tooltip.hidden && selected) position(selected);
    };
    const onPointerDown = (event) => {
      down = { x: event.clientX, y: event.clientY, type: event.pointerType };
      if (isText(event) || selectingText()) setHover(null);
    };
    const onPointerMove = (event) => {
      if (event.pointerType === "touch" || event.buttons || selectingText()) {
        setHover(null);
        return;
      }
      pointer = { x: event.clientX, y: event.clientY };
      if (active) setActive(null);
      setHover(parseTarget(event));
      if (!tooltip.hidden) position(hover ?? selected);
    };
    const onPointerLeave = () => {
      pointer = null;
      setHover(null);
    };
    const onClick = (event) => {
      if (isText(event) || selectingText() || down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 5) return;
      if (!svg.contains(event.target)) return;
      const t = parseTarget(event);
      setActive(null);
      if (t) {
        pointerFocus = true;
        if (down?.type !== "touch") overlay.focus({ preventScroll: true });
        pointerFocus = false;
        toggle(t);
      } else setSelection(null);
      if (down?.type === "touch") setHover(null);
      down = null;
    };
    const onFocus = () => {
      if (!pointerFocus && !active && navigation.length) setActive(selected ?? navigation[0]);
    };
    const onBlur = () => {
      pointer = null;
      setHover(null);
      if (active) setActive(null);
    };
    const onKey = (event) => {
      const i = active ? navigation.findIndex((n) => sameTarget(n, active)) : -1;
      const move = (n) => {
        if (!navigation.length) return;
        event.preventDefault();
        setActive(navigation[Math.max(0, Math.min(navigation.length - 1, n))]);
      };
      switch (event.key) {
        case "ArrowRight":
        case "ArrowDown":
          return move(i + 1);
        case "ArrowLeft":
        case "ArrowUp":
          return move(i < 0 ? 0 : i - 1);
        case "Home":
          return move(0);
        case "End":
          return move(navigation.length - 1);
        case "Enter":
        case " ":
          if (active) {
            event.preventDefault();
            toggle(active);
          }
          return;
        case "Escape":
          if (selected || active || hover) {
            event.preventDefault();
            setSelection(null);
            setActive(null);
            setHover(null);
          }
          return;
        default:
      }
    };
    const onOutside = (event) => {
      if (selected && !container.contains(event.target)) setSelection(null);
    };
    const onEscape = (event) => {
      if (event.key === "Escape" && !event.defaultPrevented && event.target !== overlay && (selected || hover)) {
        setSelection(null);
        setHover(null);
      }
    };
    container.addEventListener("pointerdown", onPointerDown);
    container.addEventListener("pointermove", onPointerMove);
    container.addEventListener("pointerleave", onPointerLeave);
    container.addEventListener("pointercancel", onPointerLeave);
    container.addEventListener("click", onClick);
    overlay.addEventListener("keydown", onKey);
    overlay.addEventListener("focus", onFocus);
    overlay.addEventListener("blur", onBlur);
    doc.addEventListener("pointerdown", onOutside, true);
    doc.addEventListener("keydown", onEscape);
    win.addEventListener("resize", layout);
    doc.addEventListener("scroll", reposition, { passive: true, capture: true });
    const observer = typeof win.ResizeObserver === "function" ? new win.ResizeObserver(layout) : null;
    observer?.observe(svg);
    observer?.observe(container);
    layout();
    const handle = {
      overlay,
      tooltip,
      getSelection: () => selected ? resolve(selected) : null,
      getHover: () => hover ? resolve(hover) : null,
      select: (target) => setSelection(target && options.has(targetKey(target)) ? target : null),
      clearSelection: () => setSelection(null),
      destroy() {
        if (destroyed) return;
        destroyed = true;
        observer?.disconnect();
        container.removeEventListener("pointerdown", onPointerDown);
        container.removeEventListener("pointermove", onPointerMove);
        container.removeEventListener("pointerleave", onPointerLeave);
        container.removeEventListener("pointercancel", onPointerLeave);
        container.removeEventListener("click", onClick);
        doc.removeEventListener("pointerdown", onOutside, true);
        doc.removeEventListener("keydown", onEscape);
        win.removeEventListener("resize", layout);
        doc.removeEventListener("scroll", reposition, { capture: true });
        overlay.remove();
        tooltip.remove();
        hint.remove();
        container.classList.remove("grunt-interactive");
        hover = selected = active = null;
        if (mounts.get(container) === handle) mounts.delete(container);
      }
    };
    mounts.set(container, handle);
    return handle;
  }

  // src/browser.mjs
  var adapters = { validateSource: (parts, ids) => validateAuthorTree(new DOMParser().parseFromString(parts.map((p) => p.type === "literal" ? p.text : "").join(""), "text/html"), ids), parseXml: (text2) => new DOMParser().parseFromString(text2, "image/svg+xml"), serializeXml: (el) => new XMLSerializer().serializeToString(el) };
  var randomId = () => crypto.randomUUID().replaceAll("-", "");
  var style = `
[data-grunt-placement]>svg,[data-grunt-theme-render]>svg{max-width:100%;height:auto}
[data-grunt-fit=scroll]>svg,[data-grunt-fit=scroll]>[data-grunt-theme-render]>svg{max-width:none}
:where(:root[data-grunt-theme=dark]){--grunt-control-background:#16293b;--grunt-control-color:#e6eef2;--grunt-control-border:#3a5166;--grunt-control-hover-background:#1f3a52;--grunt-control-hover-color:#fff;--grunt-control-focus-ring:#7fd1c7}
.grunt-report-tools button[aria-pressed=true]{background:var(--grunt-control-hover-background,#e8f3ee);color:var(--grunt-control-hover-color,#07272e)}
.grunt-report-tools{font:14px/1.5 system-ui,sans-serif;background:var(--grunt-control-background,#fff);color:var(--grunt-control-color,#163932);border:1px solid var(--grunt-control-border,#c7d8d2);padding:12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.grunt-report-status{flex-basis:100%;min-block-size:3em}
.grunt-chart-frame{position:relative;min-width:0}
.grunt-chart-frame:focus-visible{outline:2px solid var(--grunt-control-focus-ring,#027371);outline-offset:4px}
.grunt-chart-tools{position:absolute;inset-block-start:8px;inset-inline:8px;z-index:30;display:flex;justify-content:flex-end;align-items:center;gap:6px;flex-wrap:wrap;font:13px/1.4 system-ui,sans-serif;opacity:0;pointer-events:none;transition:opacity 140ms ease}
.grunt-chart-frame:hover>.grunt-chart-tools,.grunt-chart-frame:focus-within>.grunt-chart-tools,.grunt-chart-tools[data-feedback=true]{opacity:1}
.grunt-report-tools button,.grunt-chart-tools button{appearance:none;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;min-height:36px;padding:8px 12px;margin:0;border:1px solid var(--grunt-control-border,#c7d8d2);border-radius:var(--grunt-control-radius,8px);background:var(--grunt-control-background,#fff);color:var(--grunt-control-color,#163932);font:600 13px/1.4 system-ui,sans-serif;text-decoration:none;white-space:normal;cursor:pointer;box-shadow:0 2px 6px #07272e14;transition:background-color 140ms ease,color 140ms ease}
.grunt-chart-tools button{max-width:100%;pointer-events:none}
.grunt-chart-frame:hover>.grunt-chart-tools button,.grunt-chart-frame:focus-within>.grunt-chart-tools button{pointer-events:auto}
.grunt-report-tools button:hover:not(:disabled),.grunt-chart-tools button:hover:not(:disabled){background:var(--grunt-control-hover-background,#e8f3ee);color:var(--grunt-control-hover-color,#07272e)}
.grunt-report-tools button:focus-visible,.grunt-chart-tools button:focus-visible{outline:2px solid var(--grunt-control-focus-ring,#027371);outline-offset:3px}
.grunt-report-tools button:disabled,.grunt-chart-tools button:disabled{cursor:default;opacity:.5;box-shadow:none}
.grunt-update-slot{display:flex;flex:0 0 36px;width:36px;height:36px}
.grunt-chart-tools .grunt-update-button{width:36px;height:36px;min-height:36px;padding:8px;flex:none}
.grunt-update-button[aria-hidden=true]{visibility:hidden;pointer-events:none!important}
.grunt-update-button>svg{width:18px;height:18px;flex:none;pointer-events:none}
.grunt-update-button[aria-busy=true]>svg{animation:grunt-update-spin 900ms linear infinite}
@keyframes grunt-update-spin{to{transform:rotate(360deg)}}
.grunt-chart-status,.grunt-update-tooltip{position:absolute;inset-block-start:calc(100% + 8px);inset-inline-end:0;box-sizing:border-box;width:max-content;max-width:100%;padding:8px 12px;border:1px solid var(--grunt-control-border,#c7d8d2);border-radius:var(--grunt-control-radius,8px);background:var(--grunt-control-background,#fff);color:var(--grunt-control-color,#163932);box-shadow:0 2px 6px #07272e14;pointer-events:none;overflow-wrap:anywhere}
.grunt-chart-status:empty{padding:0;border:0;box-shadow:none}
.grunt-update-tooltip{visibility:hidden}
.grunt-update-slot[data-available=true]:hover>.grunt-update-tooltip,.grunt-update-slot[data-available=true]:focus-within>.grunt-update-tooltip{visibility:visible}
.grunt-chart-tools[data-feedback=true] .grunt-update-slot>.grunt-update-tooltip{visibility:hidden}
.grunt-report-tools [hidden],.grunt-chart-tools[hidden],.grunt-chart-tools [hidden]{display:none!important}
@media(hover:none){.grunt-chart-tools{opacity:1}.grunt-chart-tools button{pointer-events:auto;min-height:44px}.grunt-update-slot{flex-basis:44px;width:44px;height:44px}.grunt-chart-tools .grunt-update-button{width:44px;height:44px;min-height:44px}}
@media(prefers-reduced-motion:reduce){.grunt-chart-tools,.grunt-report-tools button,.grunt-chart-tools button{transition:none}.grunt-update-button[aria-busy=true]>svg{animation:none}}
@media(forced-colors:active){.grunt-report-tools,.grunt-chart-status,.grunt-report-tools button,.grunt-chart-tools button{border-color:ButtonText;background:Canvas;color:ButtonText;box-shadow:none}}
@media print{.grunt-report-tools,.grunt-chart-tools{display:none!important}}
`;
  function button(label, parent, action) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.onclick = action;
    parent.append(b);
    return b;
  }
  function message(parent, text2) {
    const span = document.createElement("span");
    span.textContent = text2;
    span.setAttribute("role", "status");
    parent.append(span);
    return span;
  }
  function element(markup) {
    const t = document.createElement("template");
    t.innerHTML = markup;
    return t.content.firstElementChild;
  }
  async function start() {
    const runtimeNode = document.getElementById("grunt-report-runtime"), dataNode = document.getElementById("grunt-report-package");
    assert2(runtimeNode && dataNode && document.querySelectorAll("#grunt-report-runtime").length === 1 && document.querySelectorAll("#grunt-report-package").length === 1);
    const runtime = runtimeNode.textContent;
    let pkg = readPackage(dataNode.textContent);
    const themes = themeIds(pkg), themeKey = `grunt-report-theme:${pkg.reportId}`, systemDark = matchMedia("(prefers-color-scheme: dark)");
    let chosenTheme = null, theme = null;
    try {
      const stored = localStorage.getItem(themeKey);
      if (themes.length > 1 && themes.includes(stored)) chosenTheme = stored;
    } catch {
    }
    const currentTheme = () => themes.length > 1 ? chosenTheme ?? (systemDark.matches ? "dark" : "light") : themes[0] ?? null;
    if (theme = currentTheme()) document.documentElement.dataset.gruntTheme = theme;
    await validatePackage(pkg, runtime, adapters);
    const nodes = /* @__PURE__ */ new Map(), interactions = /* @__PURE__ */ new Map();
    assert2(document.querySelectorAll("[data-grunt-placement]").length === Object.keys(pkg.placements).length, "Fallback placement mismatch");
    for (const id of Object.keys(pkg.placements)) {
      const node = document.querySelector(`[data-grunt-placement="${id}"]`), expected = element(placementMarkup(pkg, id, adapters));
      assert2(node && node.isEqualNode(expected), "The displayed chart differs from its report package. Re-import the report before saving.");
      nodes.set(id, node);
    }
    function mount(pid) {
      const p = pkg.placements[pid], node = nodes.get(pid), container = p.snapshots ? node.querySelector(`:scope > [data-grunt-theme-render="${theme}"]`) : node;
      const s = pkg.snapshots[p.snapshots ? p.snapshots[theme] : p.snapshotId];
      if (!s.interaction) return;
      try {
        interactions.set(pid, mountInteraction({ container, svg: container.querySelector(":scope > svg"), interaction: s.interaction, interactionOptions: p.interactionOptions, label: `Interactive chart: ${p.alt}` }));
      } catch {
      }
    }
    function unmount(pid) {
      interactions.get(pid)?.destroy();
      interactions.delete(pid);
    }
    const styles = document.createElement("style");
    styles.id = "grunt-ui-style";
    styles.textContent = style;
    document.head.append(styles);
    const toolbar = document.createElement("div");
    toolbar.className = "grunt-report-tools";
    toolbar.id = "grunt-ui-toolbar";
    document.body.prepend(toolbar);
    let generation = 0, exportGeneration = 0, exporting = false, busy = false, stopped = false, activeJob = null;
    const queued = /* @__PURE__ */ new Map(), epochs = /* @__PURE__ */ new Map(), ui = /* @__PURE__ */ new Map(), sessions = /* @__PURE__ */ new Map(), latest = /* @__PURE__ */ new Map(), saveButtons = [], discovery = /* @__PURE__ */ new Map();
    const adopted = new Map(Object.entries(pkg.bindings).map(([id, b]) => [id, /* @__PURE__ */ new Set([b.commit])]));
    const budgetFetch = rateLimitedFetch(fetch, { active: () => !stopped });
    const reportStatus = message(toolbar, "Charts are saved in this report.");
    reportStatus.className = "grunt-report-status";
    const editorPending = () => activeJob?.job.kind === "adopt" || [...queued.values()].some((j) => j.kind === "adopt") || [...sessions.values()].some((s) => s.pending);
    const pending = () => activeJob && activeJob.job.kind !== "check" || [...queued.values()].some((j) => j.kind !== "check") || editorPending();
    function updateStatus() {
      for (const b of saveButtons) b.disabled = exporting || pending();
      displayedButton.hidden = !editorPending();
      displayedButton.disabled = exporting;
      if (editorPending()) reportStatus.textContent = "Waiting for chart changes\u2026";
      else reportStatus.textContent = pkg.reviewState.analysis === "review-required" ? "Check that the report text matches the updated chart." : generation !== exportGeneration ? "Download the report to keep your changes." : "Charts are saved in this report.";
    }
    async function download(mode = pkg.mode, displayed = false) {
      if (exporting || !displayed && pending()) return;
      const frozen = clone(pkg), frozenGeneration = generation;
      exporting = true;
      updateStatus();
      try {
        const output = await exportMode(frozen, mode, adapters, budgetFetch);
        output.parentRevision = frozen.reportRevision;
        output.reportRevision = "revision-" + crypto.randomUUID();
        const html = await serializeReport(output, runtime, adapters);
        if (mode !== "draft") assertNoEditTokens(html, frozen);
        const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" })), a = document.createElement("a");
        a.href = url;
        a.download = `${output.reportId}-${output.reportRevision.slice(-8)}.html`;
        a.hidden = true;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 6e4);
        if (mode === pkg.mode) {
          exportGeneration = frozenGeneration;
          pkg.parentRevision = output.parentRevision;
          pkg.reportRevision = output.reportRevision;
        }
        reportStatus.textContent = generation !== frozenGeneration ? "Download started. More changes need saving." : "Download started. Open the file to check it.";
      } catch {
        reportStatus.textContent = "Could not download. Your charts are unchanged.";
      } finally {
        exporting = false;
        for (const b of saveButtons) b.disabled = pending();
        displayedButton.disabled = false;
      }
    }
    saveButtons.push(button("Save updated HTML", toolbar, () => download()));
    if (pkg.mode === "draft") saveButtons.push(button("Download view copy", toolbar, () => download("linked-view")));
    if (pkg.mode !== "detached") saveButtons.push(button("Download detached copy", toolbar, () => download("detached")));
    const displayedButton = button("Download current report", toolbar, () => download(pkg.mode, true));
    displayedButton.hidden = true;
    if (themes.length > 1) {
      let showTheme = function() {
        const next = currentTheme(), changed = next !== theme;
        theme = next;
        document.documentElement.dataset.gruntTheme = theme;
        themeButton.setAttribute("aria-pressed", String(theme === "dark"));
        if (changed) for (const pid of nodes.keys()) {
          unmount(pid);
          mount(pid);
        }
      };
      const themeButton = button("Dark mode", toolbar, () => {
        chosenTheme = theme === "dark" ? "light" : "dark";
        try {
          localStorage.setItem(themeKey, chosenTheme);
        } catch {
        }
        showTheme();
      });
      systemDark.addEventListener("change", showTheme);
      showTheme();
    }
    const allowsUpdate = (p) => p.controls?.refresh ?? p.controls?.checkForUpdates ?? true;
    const updating = (id) => activeJob?.id === id && activeJob.job.kind !== "check" || queued.has(id) && queued.get(id).kind !== "check";
    function syncControls(id) {
      for (const u of ui.get(id) ?? []) {
        const p = pkg.placements[u.pid], canEdit = p.controls?.edit !== false && pkg.bindings[id].editorAvailable === true;
        const canUpdate = allowsUpdate(p), available = latest.has(id) && canUpdate, working = updating(id) && canUpdate;
        if (!canEdit && document.activeElement === u.edit || !available && !working && document.activeElement === u.refresh) {
          const frame = nodes.get(u.pid).closest(".grunt-chart-frame");
          if (!frame.hasAttribute("tabindex")) frame.tabIndex = -1;
          frame.focus({ preventScroll: true });
        }
        u.edit.hidden = !canEdit;
        u.slot.hidden = !canUpdate;
        u.slot.dataset.available = String(available || working);
        u.refresh.setAttribute("aria-hidden", String(!available && !working));
        u.refresh.tabIndex = available || working ? 0 : -1;
        u.refresh.setAttribute("aria-busy", String(working));
        u.refresh.setAttribute("aria-disabled", String(working));
        u.stop.hidden = !sessions.has(id) || !canEdit && !canUpdate;
        u.tools.hidden = !canEdit && !available && !working && u.stop.hidden && !u.status.textContent;
      }
    }
    function clearFeedback(u) {
      clearTimeout(u.timer);
      u.status.textContent = "";
      u.tools.dataset.feedback = "false";
    }
    function setBindingStatus(id, text2, pid, duration = 0) {
      const entries = ui.get(id) ?? [], target = entries.find((u) => u.pid === pid) ?? entries[0];
      if (!target) return;
      clearFeedback(target);
      target.status.textContent = text2;
      target.tools.dataset.feedback = String(!!text2);
      if (duration) target.timer = setTimeout(() => {
        clearFeedback(target);
        syncControls(id);
      }, duration);
      syncControls(id);
    }
    function stopSession(id) {
      const s = sessions.get(id);
      if (s) clearTimeout(s.timer);
      sessions.delete(id);
      syncControls(id);
    }
    function schedule(id, kind, commit, pid) {
      if (stopped || pkg.mode === "detached") return;
      if (kind === "check" && (updating(id) || queued.has(id))) return;
      if (kind === "refresh" && (updating(id) || [...sessions.values()].some((s) => s.pending))) return;
      if (kind === "adopt") epochs.set(id, (epochs.get(id) ?? 0) + 1);
      queued.set(id, { kind, commit, pid, epoch: epochs.get(id) ?? 0 });
      syncControls(id);
      updateStatus();
      void drain();
    }
    async function drain() {
      if (busy || stopped) return;
      busy = true;
      while (queued.size && !stopped) {
        const [id, job] = queued.entries().next().value;
        queued.delete(id);
        activeJob = { id, job };
        syncControls(id);
        updateStatus();
        try {
          if (job.kind === "check" || job.kind === "refresh") {
            if (job.kind === "refresh") setBindingStatus(id, "Updating chart\u2026", job.pid);
            const m = await manifest(pkg.bindings[id], pkg.config, { fetcher: budgetFetch });
            const b = pkg.bindings[id], editorAvailable = await bindingEditorAvailable(b, pkg.config, m, budgetFetch);
            if (job.epoch !== (epochs.get(id) ?? 0)) continue;
            b.editorAvailable = editorAvailable;
            if (sessions.has(id)) sessions.get(id).failures = 0;
            if (m.latestCommit !== pkg.bindings[id].commit && !adopted.get(id).has(m.latestCommit) && !sessions.get(id)?.seen.has(m.latestCommit)) {
              latest.set(id, m.latestCommit);
            } else {
              latest.delete(id);
            }
            syncControls(id);
            if (job.kind === "check") continue;
            if (!latest.has(id)) {
              setBindingStatus(id, "Already up to date", job.pid, 3500);
              continue;
            }
            job.commit = latest.get(id);
          }
          {
            if (job.commit === pkg.bindings[id].commit) continue;
            setBindingStatus(id, "Updating chart\u2026", job.pid);
            const next = await refreshBinding(pkg, id, job.commit, adapters, budgetFetch);
            await validatePackage(next, runtime, adapters);
            if (job.epoch !== (epochs.get(id) ?? 0)) continue;
            assert2(adopted.get(id).size < 1e3, "Session revision limit reached; save and reopen the report");
            const replacements = Object.entries(next.placements).filter(([, p]) => p.bindingId === id).map(([pid]) => [pid, element(placementMarkup(next, pid, adapters))]);
            for (const [pid] of replacements) assert2(nodes.get(pid)?.isConnected, "Report placement removed");
            next.reportRevision = pkg.reportRevision;
            next.parentRevision = pkg.parentRevision;
            for (const [pid, node] of replacements) {
              unmount(pid);
              nodes.get(pid).replaceWith(node);
              nodes.set(pid, node);
            }
            pkg = next;
            adopted.get(id).add(job.commit);
            generation++;
            latest.delete(id);
            for (const [pid] of replacements) mount(pid);
            syncControls(id);
            setBindingStatus(id, "Chart updated", job.pid, 3500);
          }
        } catch {
          if (sessions.has(id)) sessions.get(id).failures++;
          if (job.kind !== "check") setBindingStatus(id, "Couldn\u2019t update. Try again.", job.pid);
        } finally {
          if (job.kind !== "check") discovery.set(id, Date.now());
          activeJob = null;
          syncControls(id);
        }
      }
      busy = false;
      updateStatus();
    }
    function poll(id) {
      const s = sessions.get(id);
      if (!s) return;
      if (Date.now() > s.expires) {
        stopSession(id);
        updateStatus();
        return;
      }
      schedule(id, "check");
      s.timer = setTimeout(() => poll(id), Math.max(document.hidden ? 3e4 : 1e4, Math.min(6e4, 1e4 * 2 ** s.failures)));
    }
    function launch(id, pid) {
      if (sessions.has(id)) {
        sessions.get(id).window?.focus();
        return;
      }
      const popup = window.open("about:blank", "_blank"), sessionId = randomId();
      const s = { window: popup, pid, sessionId, expires: Date.now() + 30 * 6e4, pending: false, failures: 0, seen: /* @__PURE__ */ new Set() };
      sessions.set(id, s);
      setBindingStatus(id, popup ? "Opening editor\u2026" : "Allow popups to open the chart editor.", pid);
      void (async () => {
        try {
          const b = pkg.bindings[id], m = await manifest(b, pkg.config, { edit: !!b.edit, fetcher: budgetFetch });
          if (!popup) {
            stopSession(id);
            return;
          }
          popup.location.href = editorUrl(m, pkg.config, sessionId, location.protocol === "file:" ? "file:null" : location.origin);
          setBindingStatus(id, "Editor opened in a new tab.", pid, 3500);
          syncControls(id);
          s.timer = setTimeout(() => poll(id), 1e4);
        } catch {
          popup?.close();
          stopSession(id);
          setBindingStatus(id, "Could not open the editor. Try again.", pid);
        }
      })();
    }
    for (const [pid, p] of Object.entries(pkg.placements)) {
      if (pkg.mode === "detached") continue;
      const frame = document.createElement("div");
      frame.className = "grunt-chart-frame";
      nodes.get(pid).before(frame);
      frame.append(nodes.get(pid));
      if (allowsUpdate(p)) {
        frame.tabIndex = 0;
        frame.setAttribute("role", "group");
        frame.setAttribute("aria-label", p.alt);
      }
      const tools = document.createElement("div");
      tools.className = "grunt-chart-tools";
      tools.dataset.gruntUi = pid;
      tools.setAttribute("role", "group");
      tools.setAttribute("aria-label", `Chart controls: ${p.alt}`);
      frame.append(tools);
      const edit = button("Edit chart", tools, () => launch(p.bindingId, pid));
      const slot = document.createElement("span");
      slot.className = "grunt-update-slot";
      tools.append(slot);
      const refresh = button("", slot, () => {
        if (latest.has(p.bindingId)) schedule(p.bindingId, "refresh", null, pid);
      });
      refresh.className = "grunt-update-button";
      refresh.setAttribute("aria-label", "Update chart to latest version");
      refresh.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 6.1A8 8 0 0 1 20 12M4 12a8 8 0 0 0 13.9 5.9"/></svg>';
      const tooltip = document.createElement("span");
      tooltip.className = "grunt-update-tooltip";
      tooltip.id = `grunt-ui-update-${pid}`;
      tooltip.setAttribute("role", "tooltip");
      tooltip.textContent = "Update chart to latest version";
      slot.append(tooltip);
      refresh.setAttribute("aria-describedby", tooltip.id);
      const stop = button("Stop checking", tools, () => {
        stopSession(p.bindingId);
        setBindingStatus(p.bindingId, "Automatic checks stopped.", pid, 3500);
        updateStatus();
      });
      stop.hidden = true;
      const status = message(tools, "");
      status.className = "grunt-chart-status";
      status.setAttribute("aria-atomic", "true");
      const u = { pid, tools, edit, slot, refresh, status, stop, timer: null };
      if (!ui.has(p.bindingId)) ui.set(p.bindingId, []);
      ui.get(p.bindingId).push(u);
      const discover = () => {
        if (!allowsUpdate(p) || updating(p.bindingId) || queued.has(p.bindingId) || Date.now() - (discovery.get(p.bindingId) ?? 0) < 3e4) return;
        discovery.set(p.bindingId, Date.now());
        schedule(p.bindingId, "check");
      };
      frame.addEventListener("pointerenter", discover);
      frame.addEventListener("focusin", discover);
      frame.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          clearFeedback(u);
          syncControls(p.bindingId);
        }
      });
      syncControls(p.bindingId);
    }
    window.addEventListener("message", (event) => {
      if (event.origin !== pkg.config.editorOrigin) return;
      const m = event.data;
      if (!m || m.version !== 1 || !/^[0-9a-f]{32}$/.test(m.sessionId ?? "")) return;
      for (const [id, s] of sessions) {
        if (s.window !== event.source || s.sessionId !== m.sessionId || m.assetId !== pkg.bindings[id].assetId) continue;
        if (m.type === "grunt:asset-updated" && isCommit(m.commit)) {
          if (s.seen.has(m.commit)) continue;
          if (s.seen.size >= 1e3) {
            stopSession(id);
            continue;
          }
          s.seen.add(m.commit);
          s.pending = false;
          schedule(id, "adopt", m.commit, s.pid);
        } else if (m.type === "grunt:editor-ready" && isCommit(m.commit)) setBindingStatus(id, "Editor connected.", s.pid, 3500);
        else if (m.type === "grunt:editor-state" && typeof m.pendingSave === "boolean") {
          s.pending = m.pendingSave;
          updateStatus();
        } else if (m.type === "grunt:editor-closing") {
          stopSession(id);
          schedule(id, "check");
        }
      }
    });
    document.addEventListener("pointerdown", (event) => {
      for (const [id, entries] of ui) for (const u of entries) if (!u.tools.contains(event.target)) {
        clearFeedback(u);
        syncControls(id);
      }
    });
    window.addEventListener("pagehide", () => {
      stopped = true;
      queued.clear();
      for (const entries of ui.values()) for (const u of entries) clearFeedback(u);
      for (const id of sessions.keys()) stopSession(id);
      for (const pid of [...interactions.keys()]) unmount(pid);
    });
    window.addEventListener("beforeunload", (event) => {
      if (generation !== exportGeneration || pending()) {
        event.preventDefault();
        event.returnValue = "";
      }
    });
    for (const pid of Object.keys(pkg.placements)) mount(pid);
    document.documentElement.dataset.gruntReportReady = "true";
    updateStatus();
    for (const [id, b] of Object.entries(pkg.bindings)) if (pkg.mode !== "detached" && b.policy === "notify") {
      discovery.set(id, Date.now());
      schedule(id, "check");
    }
  }
  start().catch(() => {
    const notice2 = document.createElement("p");
    notice2.id = "grunt-ui-error";
    notice2.setAttribute("role", "alert");
    notice2.textContent = "Managed chart editing and saving are unavailable: the report package or displayed snapshots failed validation. The saved page remains viewable. Re-import the author source to repair it.";
    document.body.prepend(notice2);
  });
})();
