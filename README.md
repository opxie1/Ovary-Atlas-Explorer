# Ovary Atlas Explorer

An interactive, static web page for exploring the healthy human ovary across the lifespan: cell-type mix by age, a gene explorer, hormone production and response scores, donor outlier flags, and GTEx slide notes.

## Folders

`site/` is the page itself (HTML, CSS, JavaScript and the data files under `site/data/`). It needs no server code, so it can be hosted on any static host, such as a Hugging Face static Space.

`pipeline/` holds the build script. `build_data.py` reads the AnnData (`.h5ad`) files and GTEx files listed in `config.json` and writes everything in `site/data/`.

## Run it locally

```
python -m http.server 8765 --directory site
```

Then open http://localhost:8765. Opening `index.html` straight from disk does not work, because browsers block the page's scripts and data requests from `file://` addresses.

## Rebuild the data

```
python -I pipeline/build_data.py --raw <folder with the downloads> --config pipeline/config.json --out site/data
```

To use a different atlas, list its `.h5ad` files in `config.json`, with the column names for donor, age and cell type and a map from its cell-type labels to the eight lineages. The page reads whatever the build writes, so nothing in `site/` has to change.

## Data

Six public single-cell and single-nucleus RNA studies from CZ CELLxGENE Discover, and GTEx v10 open-access bulk RNA with pathology notes. Full citations are in the page's About view and in `pipeline/config.json`.
