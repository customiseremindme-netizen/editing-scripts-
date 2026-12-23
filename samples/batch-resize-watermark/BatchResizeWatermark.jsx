/*
  Batch Resize and Watermark for Adobe Photoshop
  Takes a folder of images and saves social, web or custom sizes, with an optional text watermark.
  Your originals are never changed. Run it from File > Scripts > Browse.
*/
#target photoshop

(function () {
  var SIZES = [
    { name: "Instagram portrait 1080 x 1350", w: 1080, h: 1350, tag: "ig-portrait" },
    { name: "Square 1080 x 1080", w: 1080, h: 1080, tag: "square" },
    { name: "Story 1080 x 1920", w: 1080, h: 1920, tag: "story" },
    { name: "Marketplace 2000 x 2000", w: 2000, h: 2000, tag: "marketplace" },
    { name: "Web, 1600 on the long side", long: 1600, tag: "web" }
  ];

  var w = new Window("dialog", "Batch Resize and Watermark");
  w.alignChildren = "fill";
  var inRow = w.add("group"), inBtn = inRow.add("button", undefined, "Images folder"), inText = inRow.add("statictext", undefined, "Not chosen", { truncate: "middle" });
  var outRow = w.add("group"), outBtn = outRow.add("button", undefined, "Save to folder"), outText = outRow.add("statictext", undefined, "Not chosen", { truncate: "middle" });
  inText.preferredSize.width = outText.preferredSize.width = 260;
  var from = null, to = null;
  inBtn.onClick = function () { var f = Folder.selectDialog("Folder with your images"); if (f) { from = f; inText.text = f.fsName; } };
  outBtn.onClick = function () { var f = Folder.selectDialog("Where to save"); if (f) { to = f; outText.text = f.fsName; } };

  var pSize = w.add("panel", undefined, "Sizes"); pSize.alignChildren = "left"; pSize.margins = 16;
  var boxes = [];
  for (var i = 0; i < SIZES.length; i++) { boxes.push(pSize.add("checkbox", undefined, SIZES[i].name)); }
  boxes[0].value = true;
  var fitRow = pSize.add("group");
  var crop = fitRow.add("radiobutton", undefined, "Crop to fill"), pad = fitRow.add("radiobutton", undefined, "Fit with white space");
  crop.value = true;

  var pMark = w.add("panel", undefined, "Watermark"); pMark.alignChildren = "left"; pMark.margins = 16;
  var markRow = pMark.add("group"); markRow.add("statictext", undefined, "Text:");
  var mark = markRow.add("edittext", undefined, ""); mark.characters = 24;
  var opRow = pMark.add("group"); opRow.add("statictext", undefined, "Opacity:");
  var opacity = opRow.add("slider", undefined, 45, 5, 100); opacity.preferredSize.width = 160;
  var pos = pMark.add("dropdownlist", undefined, ["Bottom right", "Bottom left", "Centre"]); pos.selection = 0;

  var qRow = w.add("group"); qRow.add("statictext", undefined, "JPG quality (1-12):");
  var quality = qRow.add("edittext", undefined, "10"); quality.characters = 4;

  var b = w.add("group"); b.alignment = "right";
  b.add("button", undefined, "Cancel", { name: "cancel" });
  var ok = b.add("button", undefined, "Run");
  ok.onClick = function () {
    var any = false;
    for (var n = 0; n < boxes.length; n++) { any = any || boxes[n].value; }
    if (!from || !to) { alert("Choose both folders."); return; }
    if (from.fsName === to.fsName) { alert("Save to a different folder, so your originals stay safe."); return; }
    if (!any) { alert("Choose at least one size."); return; }
    w.close(1);
  };
  if (w.show() !== 1) { return; }

  var files = from.getFiles(function (f) { return f instanceof File && /\.(jpe?g|png|tiff?|psd|webp)$/i.test(f.name); });
  if (!files.length) { alert("No images found in that folder."); return; }

  var units = app.preferences.rulerUnits, dialogs = app.displayDialogs;
  app.preferences.rulerUnits = Units.PIXELS;
  app.displayDialogs = DialogModes.NO;
  var jpg = new JPEGSaveOptions();
  jpg.quality = Math.max(1, Math.min(12, parseInt(quality.text, 10) || 10));
  jpg.embedColorProfile = true;

  function resize(doc, s) {
    var dw = doc.width.as("px"), dh = doc.height.as("px"), scale;
    if (s.long) {
      scale = Math.min(1, s.long / Math.max(dw, dh));
      doc.resizeImage(UnitValue(Math.round(dw * scale), "px"), UnitValue(Math.round(dh * scale), "px"), 72, ResampleMethod.BICUBICAUTOMATIC);
      return;
    }
    scale = crop.value ? Math.max(s.w / dw, s.h / dh) : Math.min(s.w / dw, s.h / dh);
    doc.resizeImage(UnitValue(Math.round(dw * scale), "px"), UnitValue(Math.round(dh * scale), "px"), 72, ResampleMethod.BICUBICAUTOMATIC);
    var white = new SolidColor(); white.rgb.red = white.rgb.green = white.rgb.blue = 255;
    app.backgroundColor = white;
    doc.resizeCanvas(UnitValue(s.w, "px"), UnitValue(s.h, "px"), AnchorPosition.MIDDLECENTER);
  }

  function watermark(doc) {
    if (!mark.text.replace(/\s/g, "")) { return; }
    var dw = doc.width.as("px"), dh = doc.height.as("px"), size = Math.round(Math.min(dw, dh) * 0.035), gap = Math.round(Math.min(dw, dh) * 0.04);
    var layer = doc.artLayers.add();
    layer.kind = LayerKind.TEXT;
    var t = layer.textItem;
    t.contents = mark.text;
    t.size = UnitValue(size, "px");
    var c = new SolidColor(); c.rgb.red = c.rgb.green = c.rgb.blue = 255; t.color = c;
    layer.opacity = Math.round(opacity.value);
    var box = layer.bounds, bw = box[2].as("px") - box[0].as("px"), bh = box[3].as("px") - box[1].as("px");
    var x = pos.selection.index === 0 ? dw - gap - bw : pos.selection.index === 1 ? gap : (dw - bw) / 2;
    var y = pos.selection.index === 2 ? (dh - bh) / 2 : dh - gap - bh;
    layer.translate(UnitValue(x - box[0].as("px"), "px"), UnitValue(y - box[1].as("px"), "px"));
  }

  var saved = 0, failed = [];
  for (var f = 0; f < files.length; f++) {
    for (var z = 0; z < SIZES.length; z++) {
      if (!boxes[z].value) { continue; }
      var doc = null;
      try {
        doc = app.open(files[f]);
        if (doc.mode !== DocumentMode.RGB) { doc.changeMode(ChangeMode.RGB); }
        if (doc.bitsPerChannel !== BitsPerChannelType.EIGHT) { doc.bitsPerChannel = BitsPerChannelType.EIGHT; }
        doc.flatten();
        resize(doc, SIZES[z]);
        watermark(doc);
        var base = decodeURI(files[f].name).replace(/\.[^.]+$/, "");
        doc.saveAs(new File(to.fsName + "/" + base + "-" + SIZES[z].tag + ".jpg"), jpg, true, Extension.LOWERCASE);
        saved++;
      } catch (e) {
        failed.push(decodeURI(files[f].name) + ": " + e.message);
      }
      if (doc) { doc.close(SaveOptions.DONOTSAVECHANGES); }
    }
  }
  app.preferences.rulerUnits = units;
  app.displayDialogs = dialogs;
  alert(saved + " images saved." + (failed.length ? "\n\nThese did not work:\n" + failed.join("\n") : ""));
})();
