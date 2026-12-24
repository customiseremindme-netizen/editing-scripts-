// Adds nine sample tools with real files and three packs made from them, so the store can be tried end to end.
// They are marked as samples and can be removed in one click from Admin > Packs.
import path from 'node:path';
import { bootstrap } from '../src/bootstrap.js';
import { ROOT } from '../src/config.js';
import { db } from '../src/db.js';
import { addFile, addImage, setPackItems } from '../src/services/catalog.js';
import { now } from '../src/util.js';

const SCRIPT_NEEDS = (app) => `Adobe ${app} CC 2020 or later, on Windows or Mac\nNo plugins and no coding`;

const tools = [
  {
    slug: 'invoice-creator', title: 'Invoice Creator', category: 'business-tools', works: 'Chrome, Edge, Safari or Firefox',
    subtitle: 'Make GST invoices and quotations in your browser and save them as PDF. No monthly fee.',
    included: 'Invoice, proforma and quotation layouts\nCGST, SGST and IGST worked out from the two states\nYour logo, bank details and amount in words\nSaved invoices with backup and restore\nWorks without an internet connection',
    needs: 'A computer, tablet or phone with a modern browser\nNothing to install and no account to create',
    demo: '/demo/invoice-creator', files: ['invoice-creator/InvoiceCreator.html'],
    text: `Open one file, type the details and print a clean invoice. Everything stays on your own computer, so your customer list and prices never leave it.

## What it does for you

- Splits GST into **CGST and SGST** or **IGST** by comparing your state with your customer's
- Handles rates that already include GST, and rates that do not
- Writes the total in words, in lakh and crore
- Numbers the next invoice for you
- Tracks the discount, the amount already paid and the balance due

## Good for

Freelancers, small studios and shops that send a handful of invoices a week and do not want another subscription.

It is not accounting software. It does not file returns or create e-invoices.`,
  },
  {
    slug: 'artboard-exporter', title: 'Artboard Exporter', category: 'illustrator', works: 'Illustrator CC 2020+',
    subtitle: 'Export every artboard as PNG, SVG and PDF in one run, already named.',
    included: 'One script file for Windows and Mac\nPNG at 1x, 2x and 3x, SVG and single-page PDF\nChoose all artboards or a range such as 1-4\nFile names taken from your artboard names',
    needs: SCRIPT_NEEDS('Illustrator'), files: ['artboard-exporter/ArtboardExporter.jsx'],
    text: `Tick the formats you need, choose a folder and let it run. Each file is named after its artboard, so there is nothing to rename afterwards.

## How to use it

1. Save your document as an .ai file
2. In Illustrator, open **File > Scripts > Other Script** and choose the file
3. Pick the artboards and formats, then choose where to save

Your working file is not changed. PDFs are made from a temporary copy.`,
  },
  {
    slug: 'sales-dashboard', title: 'Sales Dashboard', category: 'excel', works: 'Excel 2016+ and Microsoft 365',
    subtitle: 'Paste your orders in. See revenue by month, product and city.',
    included: 'Excel workbook with sample data to learn from\nTotals for revenue, orders, units and average order\nMonthly, product and city tables with two charts\nDate range you can change in two cells',
    needs: 'Microsoft Excel 2016 or later, or Microsoft 365\nNo macros, so it opens without security warnings', files: ['sales-dashboard/SalesDashboard.xlsx'],
    text: `Copy your order rows into one sheet and the dashboard fills itself in. It uses plain Excel formulas, so you can see how each number is made and change it.

## How to use it

1. Open the **Sales** sheet and replace the sample rows with your own
2. On the **Dashboard** sheet, set the From and To dates
3. Type your product and city names in the yellow cells

It reads up to 5,000 rows.`,
  },
  {
    slug: 'batch-resize-watermark', title: 'Batch Resize and Watermark', category: 'photoshop', works: 'Photoshop CC 2020+',
    subtitle: 'Turn a folder of photos into every social and marketplace size, with your name on them.',
    included: 'One script file for Windows and Mac\nInstagram, story, square, marketplace and web sizes\nCrop to fill, or fit with white space\nText watermark with three positions and adjustable strength',
    needs: SCRIPT_NEEDS('Photoshop'), files: ['batch-resize-watermark/BatchResizeWatermark.jsx'],
    text: `Choose a folder, tick the sizes and go and make tea. The script opens each photo, resizes it, adds your watermark and saves a JPG for every size.

## How to use it

1. In Photoshop, open **File > Scripts > Browse** and choose the file
2. Pick the folder with your images and a different folder to save to
3. Tick the sizes, type your watermark and press **Run**

Your originals are never changed.`,
  },
  {
    slug: 'sheet-combiner', title: 'Sheet Combiner', category: 'excel', works: 'Excel for Windows, 2016+',
    subtitle: 'Merge every workbook in a folder into one sheet, matched by column heading.',
    included: 'Excel macro file (.bas)\nMatches columns by name, even in a different order\nAdds the source file and sheet to every row\nReports any workbook it could not open',
    needs: 'Microsoft Excel 2016 or later on Windows\nPermission to run macros on your computer', files: ['sheet-combiner/SheetCombiner.bas'],
    text: `Point it at a folder of monthly or branch files and get one clean table. If a column has moved in some files, it still lands in the right place.

## How to use it

1. Press **Alt+F11**, choose **File > Import File** and pick the macro
2. Press **Alt+F8** and run **CombineFolder**
3. Choose the folder and wait for the new workbook

Your source files are opened as read-only.`,
  },
  {
    slug: 'colour-swap', title: 'Colour Swap', category: 'illustrator', works: 'Illustrator CC 2020+',
    subtitle: 'Change one colour everywhere: fills, strokes, gradients and text.',
    included: 'One script file for Windows and Mac\nWorks on a selection or the whole document\nTolerance slider to catch near matches\nWorks in RGB and CMYK documents',
    needs: SCRIPT_NEEDS('Illustrator'), files: ['colour-swap/ColourSwap.jsx'],
    text: `Type the old colour and the new one. The script finds it in fills, strokes, gradient stops and text, and changes them together.

## How to use it

1. Select an object with the colour you want to replace, if you like. Its colour is filled in for you
2. Open **File > Scripts > Other Script** and choose the file
3. Enter the new colour and press **Swap**

Locked and hidden items are left alone.`,
  },
  {
    slug: 'product-copy-skill', title: 'Product Copy skill', category: 'ai-skills', works: 'Claude and other assistants that read SKILL.md',
    subtitle: 'Teach your AI assistant to write product listings from facts, not filler.',
    included: 'SKILL.md file ready to upload\nTitle, bullets, description and search text in one go\nChecks that stop made-up sizes and claims\nShort setup note',
    needs: 'An AI assistant that supports skill files\nA photo, spec sheet or notes about your product', files: ['product-copy-skill/product-copy/SKILL.md', 'product-copy-skill/README.txt'],
    text: `A skill is a set of written instructions your AI assistant follows whenever a task matches. This one covers product pages and marketplace listings.

It asks for missing facts instead of guessing, writes in a fixed order and checks every number before it hands over.

## How to use it

1. Put SKILL.md in a folder called **product-copy** and zip the folder
2. Upload it in your assistant's skills settings
3. Ask for a product description and attach a photo or notes`,
  },
  {
    slug: 'layer-exporter', title: 'Layer Exporter', category: 'photoshop', works: 'Photoshop CC 2020+',
    subtitle: 'Save every layer or group as its own transparent PNG.',
    included: 'One script file for Windows and Mac\nTransparent PNG for each top-level layer or group\nTrims empty space if you want it\nFiles named after your layers',
    needs: SCRIPT_NEEDS('Photoshop'), files: ['layer-exporter/LayerExporter.jsx'],
    text: `Handing over assets for a website, a video or a game? Run this once and every layer becomes its own file.

## How to use it

1. Open your document and name the layers
2. Open **File > Scripts > Browse** and choose the file
3. Pick the options and a folder

It works on a copy, so your document stays as it was.`,
  },
  {
    slug: 'gst-calculator', title: 'GST Calculator', category: 'business-tools', alone: 1, works: 'Excel 2016+, Google Sheets',
    subtitle: 'A free sheet that adds GST or takes it out, split into CGST, SGST and IGST.',
    included: 'One-page Excel sheet\nAdd GST to an amount or work backwards from a total\nSame-state and other-state split',
    needs: 'Microsoft Excel, or a free Google account to open it in Sheets', files: ['gst-calculator/GSTCalculator.xlsx'],
    text: `Type an amount, choose the rate and read the answer. Change **Amount already includes GST?** to Yes to work backwards from a final price.

Always check the current rate for your product or service before you use it on an invoice.`,
  },
];

const packs = [
  {
    slug: 'design-pack', title: 'Design Pack', price: 999, tools: ['artboard-exporter', 'colour-swap', 'batch-resize-watermark', 'layer-exporter'],
    subtitle: 'Four scripts for Illustrator and Photoshop that export, recolour, resize and watermark for you.',
    needs: `${SCRIPT_NEEDS('Illustrator')}\nAdobe Photoshop CC 2020 or later for the two Photoshop scripts`,
    text: `If you spend your afternoons saving artboards one by one, this is for you. Each script does one boring job from start to finish while you get on with the design.

## Good for

Freelance designers, print shops and studios that hand over the same kinds of files every week.`,
  },
  {
    slug: 'office-pack', title: 'Office Pack', price: 999, tools: ['sheet-combiner', 'sales-dashboard', 'invoice-creator', 'gst-calculator'],
    subtitle: 'An invoice creator, a sales dashboard, a sheet combiner and a GST calculator for small businesses.',
    needs: 'Microsoft Excel 2016 or later\nThe Sheet Combiner needs Excel for Windows\nAny modern browser for the Invoice Creator',
    text: `Bill your customers, see what sold and join up the monthly files, without paying for another subscription. Everything runs on your own computer, so your numbers stay with you.

## Good for

Shops, freelancers and small teams that run on Excel.`,
  },
  {
    slug: 'complete-pack', title: 'Complete Pack', price: 1499, main: 1, tools: tools.map((t) => t.slug),
    subtitle: 'Everything in the Design Pack and the Office Pack, plus the Product Copy skill.',
    needs: 'Illustrator and Photoshop CC 2020 or later for the scripts\nMicrosoft Excel 2016 or later for the workbooks\nAny modern browser for the Invoice Creator',
    text: `The whole box. Pick it if you design **and** run the business side, or if you want every new tool we add without buying again.

## Good for

- Freelancers who make the artwork, then the quotation, then the invoice
- Small shops that shoot, resize and list their own products
- Studios that want one person set up with everything

## How it arrives

One ZIP with a folder for each tool. Open the folder you need, follow the steps on that tool's page and leave the rest for later.`,
  },
];

await bootstrap();
let added = 0;
const idOf = (slug) => db.get('SELECT id FROM products WHERE slug = ?', slug)?.id;
const add = (row) => {
  const at = now();
  added++;
  return db.insert('products', { ...row, sample: 1, status: 'published', created_at: at, updated_at: at });
};
for (const t of tools) {
  if (idOf(t.slug)) continue;
  const id = add({
    slug: t.slug, title: t.title, subtitle: t.subtitle, description: t.text, included: t.included, requirements: t.needs, works_with: t.works,
    category_id: db.get('SELECT id FROM categories WHERE slug = ?', t.category)?.id ?? null, price: 0, sell_alone: t.alone || 0, demo_url: t.demo || '',
  });
  for (const f of t.files) await addFile(id, path.join(ROOT, 'samples', f), path.basename(f), { copy: true });
  await addImage(id, path.join(ROOT, 'samples/covers', `${t.slug}.webp`), t.title);
}
for (const p of packs) {
  if (idOf(p.slug)) continue;
  const packId = add({ kind: 'pack', sell_alone: 1, slug: p.slug, title: p.title, subtitle: p.subtitle, description: p.text, requirements: p.needs, price: p.price * 100, featured: p.main || 0 });
  setPackItems({ packId }, p.tools.map(idOf));
}
console.log(added ? `${added} samples added: ${tools.length} tools and ${packs.length} packs.` : 'The samples are already there.');
