/*
  Colour Swap for Adobe Illustrator
  Replaces one colour with another in fills, strokes, gradients and text.
  Works on the selection, or on the whole document when nothing is selected.
  Run it from File > Scripts > Other Script. Undo once per item type to go back.
*/
#target illustrator

(function () {
  if (app.documents.length === 0) { alert("Open a document first."); return; }
  var doc = app.activeDocument;
  var cmyk = doc.documentColorSpace === DocumentColorSpace.CMYK;

  function hexToColour(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex).replace(/\s/g, ""));
    if (!m) { return null; }
    var n = parseInt(m[1], 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    if (!cmyk) {
      var c = new RGBColor(); c.red = r; c.green = g; c.blue = b; return c;
    }
    var v = app.convertSampleColor(ImageColorSpace.RGB, [r, g, b], ImageColorSpace.CMYK, ColorConvertPurpose.defaultpurpose);
    var k = new CMYKColor(); k.cyan = v[0]; k.magenta = v[1]; k.yellow = v[2]; k.black = v[3]; return k;
  }

  function toRgb(c) {
    if (!c) { return null; }
    if (c.typename === "RGBColor") { return [c.red, c.green, c.blue]; }
    if (c.typename === "CMYKColor") { return app.convertSampleColor(ImageColorSpace.CMYK, [c.cyan, c.magenta, c.yellow, c.black], ImageColorSpace.RGB, ColorConvertPurpose.defaultpurpose); }
    if (c.typename === "GrayColor") { return app.convertSampleColor(ImageColorSpace.GrayScale, [c.gray], ImageColorSpace.RGB, ColorConvertPurpose.defaultpurpose); }
    if (c.typename === "SpotColor") { return toRgb(c.spot.color); }
    return null;
  }

  function toHex(rgb) {
    var out = "";
    for (var i = 0; i < 3; i++) { var h = Math.round(rgb[i]).toString(16); out += h.length < 2 ? "0" + h : h; }
    return "#" + out.toUpperCase();
  }

  var start = "#000000";
  if (doc.selection.length && doc.selection[0].typename === "PathItem" && doc.selection[0].filled) {
    var picked = toRgb(doc.selection[0].fillColor);
    if (picked) { start = toHex(picked); }
  }

  var w = new Window("dialog", "Colour Swap");
  w.alignChildren = "fill";
  function row(label, value) {
    var g = w.add("group"); var t = g.add("statictext", undefined, label); t.preferredSize.width = 90;
    var e = g.add("edittext", undefined, value); e.characters = 12; return e;
  }
  var from = row("Find:", start);
  var to = row("Change to:", "#");
  var tolRow = w.add("group");
  var tolText = tolRow.add("statictext", undefined, "Tolerance:"); tolText.preferredSize.width = 90;
  var tol = tolRow.add("slider", undefined, 4, 0, 60); tol.preferredSize.width = 140;
  var fills = w.add("checkbox", undefined, "Fills"), strokes = w.add("checkbox", undefined, "Strokes");
  var grads = w.add("checkbox", undefined, "Gradient stops"), text = w.add("checkbox", undefined, "Text");
  fills.value = strokes.value = grads.value = text.value = true;
  w.add("statictext", undefined, doc.selection.length ? "Changes the selection only." : "Changes the whole document.");
  var b = w.add("group"); b.alignment = "right";
  b.add("button", undefined, "Cancel", { name: "cancel" }); b.add("button", undefined, "Swap", { name: "ok" });
  if (w.show() !== 1) { return; }

  var target = hexToColour(to.text), source = /^#?[0-9a-f]{6}$/i.test(from.text) ? from.text.replace("#", "") : null;
  if (!target || !source) { alert("Use 6-digit colour codes like #1A73E8."); return; }
  var sr = parseInt(source.substr(0, 2), 16), sg = parseInt(source.substr(2, 2), 16), sb = parseInt(source.substr(4, 2), 16);
  var limit = Math.round(tol.value), changed = 0, doneGradients = {};

  function same(c) {
    var v = toRgb(c);
    return v && Math.abs(v[0] - sr) <= limit && Math.abs(v[1] - sg) <= limit && Math.abs(v[2] - sb) <= limit;
  }

  function gradient(c) {
    if (!grads.value || !c || c.typename !== "GradientColor") { return; }
    var g = c.gradient;
    if (doneGradients[g.name]) { return; }
    doneGradients[g.name] = true;
    for (var i = 0; i < g.gradientStops.length; i++) {
      if (same(g.gradientStops[i].color)) { g.gradientStops[i].color = target; changed++; }
    }
  }

  function visit(item) {
    var i;
    if (item.locked || item.hidden) { return; }
    if (item.typename === "GroupItem") { for (i = 0; i < item.pageItems.length; i++) { visit(item.pageItems[i]); } return; }
    if (item.typename === "CompoundPathItem") { if (item.pathItems.length) { visit(item.pathItems[0]); } return; }
    if (item.typename === "PathItem") {
      if (item.filled) { gradient(item.fillColor); if (fills.value && same(item.fillColor)) { item.fillColor = target; changed++; } }
      if (item.stroked) { gradient(item.strokeColor); if (strokes.value && same(item.strokeColor)) { item.strokeColor = target; changed++; } }
      return;
    }
    if (item.typename === "TextFrame" && text.value) {
      for (i = 0; i < item.textRanges.length; i++) {
        var a = item.textRanges[i].characterAttributes;
        if (same(a.fillColor)) { a.fillColor = target; changed++; }
        if (same(a.strokeColor)) { a.strokeColor = target; changed++; }
      }
    }
  }

  var list = [], i;
  if (doc.selection.length) { for (i = 0; i < doc.selection.length; i++) { list.push(doc.selection[i]); } }
  else {
    for (i = 0; i < doc.layers.length; i++) {
      if (doc.layers[i].locked || !doc.layers[i].visible) { continue; }
      (function each(layer) {
        var j;
        for (j = 0; j < layer.pageItems.length; j++) { list.push(layer.pageItems[j]); }
        for (j = 0; j < layer.layers.length; j++) { if (!layer.layers[j].locked && layer.layers[j].visible) { each(layer.layers[j]); } }
      })(doc.layers[i]);
    }
  }
  for (i = 0; i < list.length; i++) { visit(list[i]); }
  app.redraw();
  alert(changed ? changed + " colours changed." : "That colour was not found. Try a higher tolerance. Locked and hidden items are skipped.");
})();
