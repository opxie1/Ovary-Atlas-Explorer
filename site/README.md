---
title: Ovary Atlas Explorer
emoji: 🔬
colorFrom: blue
colorTo: indigo
sdk: static
app_file: index.html
pinned: false
short_description: Cell types, genes and hormones of the ovary across life
---

# Ovary Atlas Explorer

An interactive explorer for the healthy human ovary from fetal life to after menopause. It shows how the mix of cell types changes with age, where and when any gene is expressed, which cells can make or respond to each hormone, which donors look unusual, and what pathologists noted on GTEx ovary slides.

This version is a public data preview. It is built from six public single-cell and single-nucleus RNA studies (downloaded from CZ CELLxGENE Discover) and from GTEx v10 bulk RNA with slide notes. Studies, citations and methods are listed in the About view.

The page is static: plain HTML, CSS and JavaScript, with the data stored as JSON and compressed binary files under `data/`. The build script that makes those files reads AnnData (`.h5ad`) files listed in a config file, so a new atlas replaces the inputs without any change to the page.
