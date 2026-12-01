# Black Friday 2026 crate items

Item records (in `tools/extract_items.py` dump format) and icons for the Black Friday
Mystery Fashion Crate and the 13 crate rewards that were added after the Nov 23, 2026
client dump. `npm run items:build` merges every folder under `data/item-supplements/`
over the main dump, so these survive rebuilds. Once a newer full dump includes them,
this folder can be deleted.
