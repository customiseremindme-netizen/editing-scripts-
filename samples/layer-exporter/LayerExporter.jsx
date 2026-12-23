/*
  Layer Exporter for Adobe Photoshop
  Saves each top-level layer or group as its own transparent PNG, named after the layer.
  Works on a duplicate, so your document is never changed. Run it from File > Scripts > Browse.
*/
#target photoshop

(function () {
  if (app.documents.length === 0) { alert("Open a document first."); return; }
  var original = app.activeDocument;

  var w = new Window("dialog", "Layer Exporter");
  w.alignChildren = "left";
  var visibleOnly = w.add("checkbox", undefined, "Skip hidden layers"); visibleOnly.value = true;
  var trim = w.add("checkbox", undefined, "Trim empty space around each layer"); trim.value = true;
  var number = w.add("checkbox", undefined, "Number the files in layer order");
  var b = w.add("group"); b.alignment = "right";
  b.add("button", undefined, "Cancel", { name: "cancel" }); b.add("button", undefined, "Export", { name: "ok" });
  if (w.show() !== 1) { return; }
  var folder = Folder.selectDialog("Where should the files go?");
  if (!folder) { return; }

  function safe(s) { return String(s).replace(/[\\\/:*?"<>|]+/g, "-").replace(/^\s+|\s+$/g, "").substr(0, 80) || "layer"; }

  var png = new PNGSaveOptions(); png.compression = 6; png.interlaced = false;
  var wasVisible = [], i;
  for (i = 0; i < original.layers.length; i++) { wasVisible.push(original.layers[i].visible); }

  var used = {}, saved = 0, failed = [], total = original.layers.length;
  for (i = 0; i < total; i++) {
    if (visibleOnly.value && !wasVisible[i]) { continue; }
    var name = safe(original.layers[i].name), copy = null;
    try {
      app.activeDocument = original;
      copy = original.duplicate("export", false);
      if (copy.layers[total - 1].isBackgroundLayer) { copy.layers[total - 1].isBackgroundLayer = false; }
      for (var j = 0; j < copy.layers.length; j++) { copy.layers[j].visible = j === i; }
      if (trim.value) { copy.trim(TrimType.TRANSPARENT, true, true, true, true); }
      var key = name.toLowerCase();
      used[key] = (used[key] || 0) + 1;
      var file = (number.value ? ("0" + (total - i)).slice(-2) + "-" : "") + name + (used[key] > 1 ? "-" + used[key] : "");
      copy.saveAs(new File(folder.fsName + "/" + file + ".png"), png, true, Extension.LOWERCASE);
      saved++;
    } catch (e) {
      failed.push(name + ": " + e.message);
    }
    if (copy) { copy.close(SaveOptions.DONOTSAVECHANGES); }
  }
  app.activeDocument = original;
  alert(saved + " layers exported." + (failed.length ? "\n\nThese did not work (empty layers cannot be exported):\n" + failed.join("\n") : ""));
})();
