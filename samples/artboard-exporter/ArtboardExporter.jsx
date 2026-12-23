/*
  Artboard Exporter for Adobe Illustrator
  Exports every artboard (or a range) as PNG, SVG or PDF, named after the artboard.
  Run it from File > Scripts > Other Script.
*/
#target illustrator

(function () {
  if (app.documents.length === 0) { alert("Open a document first."); return; }
  var doc = app.activeDocument;

  function safeName(s) {
    return String(s).replace(/[\\\/:*?"<>|]+/g, "-").replace(/^\s+|\s+$/g, "") || "artboard";
  }

  function parseRange(text, total) {
    var out = [], seen = {}, parts = String(text).split(",");
    for (var i = 0; i < parts.length; i++) {
      var m = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(parts[i]);
      if (!m) { return null; }
      var a = parseInt(m[1], 10), b = m[2] ? parseInt(m[2], 10) : a;
      for (var n = a; n <= b; n++) {
        if (n >= 1 && n <= total && !seen[n]) { seen[n] = true; out.push(n - 1); }
      }
    }
    return out.length ? out : null;
  }

  var total = doc.artboards.length;
  var w = new Window("dialog", "Artboard Exporter");
  w.alignChildren = "fill";

  var pBoards = w.add("panel", undefined, "Artboards");
  pBoards.alignChildren = "left"; pBoards.margins = 16;
  var rangeRow = pBoards.add("group");
  rangeRow.add("statictext", undefined, "Which ones:");
  var rangeBox = rangeRow.add("edittext", undefined, "1-" + total);
  rangeBox.characters = 14;

  var pType = w.add("panel", undefined, "Formats");
  pType.alignChildren = "left"; pType.margins = 16;
  var png1 = pType.add("checkbox", undefined, "PNG at 1x");
  var png2 = pType.add("checkbox", undefined, "PNG at 2x");
  var png3 = pType.add("checkbox", undefined, "PNG at 3x");
  var svg = pType.add("checkbox", undefined, "SVG");
  var pdf = pType.add("checkbox", undefined, "PDF, one file per artboard");
  var clear = pType.add("checkbox", undefined, "Transparent background for PNG");
  png2.value = true; clear.value = true;

  var pName = w.add("panel", undefined, "File names");
  pName.alignChildren = "left"; pName.margins = 16;
  var nameRow = pName.add("group");
  nameRow.add("statictext", undefined, "Start with:");
  var prefix = nameRow.add("edittext", undefined, "");
  prefix.characters = 18;

  var buttons = w.add("group");
  buttons.alignment = "right";
  buttons.add("button", undefined, "Cancel", { name: "cancel" });
  buttons.add("button", undefined, "Export", { name: "ok" });
  if (w.show() !== 1) { return; }

  var boards = parseRange(rangeBox.text, total);
  if (!boards) { alert("Type artboard numbers like 1-4 or 1,3,5."); return; }
  if (!png1.value && !png2.value && !png3.value && !svg.value && !pdf.value) { alert("Choose at least one format."); return; }

  var folder = Folder.selectDialog("Where should the files go?");
  if (!folder) { return; }

  function exportPng(base, scale, suffix) {
    var o = new ExportOptionsPNG24();
    o.artBoardClipping = true;
    o.antiAliasing = true;
    o.transparency = clear.value;
    o.horizontalScale = 100 * scale;
    o.verticalScale = 100 * scale;
    doc.exportFile(new File(folder.fsName + "/" + base + suffix + ".png"), ExportType.PNG24, o);
  }

  var original = doc.artboards.getActiveArtboardIndex();
  var used = {}, count = 0, failed = [];

  // PDF is saved from the open document, so keep its real path to return to afterwards.
  var pdfBoards = [];

  for (var i = 0; i < boards.length; i++) {
    var index = boards[i];
    var base = safeName(prefix.text + doc.artboards[index].name);
    var key = base.toLowerCase();
    used[key] = (used[key] || 0) + 1;
    if (used[key] > 1) { base += "-" + used[key]; }
    doc.artboards.setActiveArtboardIndex(index);
    try {
      if (png1.value) { exportPng(base, 1, ""); count++; }
      if (png2.value) { exportPng(base, 2, "@2x"); count++; }
      if (png3.value) { exportPng(base, 3, "@3x"); count++; }
      if (svg.value) {
        var s = new ExportOptionsSVG();
        s.embedRasterImages = true;
        s.fontType = SVGFontType.OUTLINEFONT;
        s.saveMultipleArtboards = true;
        s.artboardRange = String(index + 1);
        doc.exportFile(new File(folder.fsName + "/" + base + ".svg"), ExportType.SVG, s);
        count++;
      }
      if (pdf.value) { pdfBoards.push({ index: index, base: base }); }
    } catch (e) {
      failed.push(doc.artboards[index].name + ": " + e.message);
    }
  }
  doc.artboards.setActiveArtboardIndex(original);

  // PDFs go last, from a temporary copy, so your working file is never re-saved as a PDF.
  if (pdfBoards.length) {
    if (!doc.saved || !doc.path || String(doc.path) === "") {
      alert("PDFs were skipped. Save the document as an .ai file first, then run the script again.");
    } else {
      var source = doc.fullName;
      for (var p = 0; p < pdfBoards.length; p++) {
        try {
          var copy = new File(Folder.temp.fsName + "/ae-" + new Date().getTime() + "-" + p + ".ai");
          source.copy(copy.fsName);
          var d = app.open(copy);
          var o = new PDFSaveOptions();
          o.artboardRange = String(pdfBoards[p].index + 1);
          o.preserveEditability = false;
          d.saveAs(new File(folder.fsName + "/" + pdfBoards[p].base + ".pdf"), o);
          d.close(SaveOptions.DONOTSAVECHANGES);
          copy.remove();
          count++;
        } catch (e2) {
          failed.push(pdfBoards[p].base + ".pdf: " + e2.message);
        }
      }
      app.activeDocument = doc;
    }
  }

  alert(count + " files exported." + (failed.length ? "\n\nThese did not work:\n" + failed.join("\n") : ""));
})();
