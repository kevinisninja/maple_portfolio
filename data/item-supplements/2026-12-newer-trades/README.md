# Items newer than the Nov 23, 2026 client dump

Seen trading on mesos.watch on Dec 9, 2026. Icons extracted from the client; the
records (dump format, see `tools/extract_items.py`) were written by hand from
mesos.watch data, so only the essentials are filled in:

- Weapons: 7 upgrade slots (every clean copy sold has 7) and the most common clean
  ATT (and Accuracy) roll as the base stat. Level/job requirements are unknown.
- Black Sacks: summoning sacks (Use tab).

`npm run items:build` merges every folder under `data/item-supplements/` over the
dump. Once a newer full dump includes these, delete this folder.
