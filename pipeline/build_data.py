#!/usr/bin/env python
"""Build the static data bundle for Ovary Atlas Explorer.

    python -I build_data.py --raw <folder with the downloads> [--config config.json] [--out ../site/data]

Inputs are listed in config.json: single-cell or single-nucleus RNA studies saved as
AnnData (.h5ad, raw counts in raw/X or X) and GTEx open-access ovary files. To show a
different atlas, add its .h5ad files to config.json; nothing in the web app changes.

Method, in the order it runs:
  1. Keep cells from normal female ovary. Drop the cell types a study marks as coming
     from neighbouring tissue. Map every remaining label to one of eight lineages.
  2. Normalize each cell to counts per 10,000 (CP10k) and take log1p.
  3. For every donor and lineage, average log1p(CP10k) and count the share of cells
     with at least one read. The donor is the unit: age groups are summarized in the
     browser as the average of donor averages.
  4. Hormone producer scores: the geometric mean of the donor-lineage average CP10k of
     the enzymes that make the hormone (zero if any enzyme is absent), then log1p.
  5. GTEx: log2(TPM + 1) per sample, Spearman correlation with age (decade midpoint),
     Benjamini-Hochberg FDR across genes with median TPM >= 1, pathology features, and
     a steroidogenic-gene score compared with samples of similar age.
A gene a study did not measure is stored as missing, never as zero.
"""
from __future__ import annotations

import argparse
import gzip
import json
import math
import re
import struct
import sys
from collections import Counter, OrderedDict, defaultdict
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

import h5py
import numpy as np
import pandas as pd
from scipy import sparse, stats

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

BUILD_VERSION = "1.0.0"
MIN_CELLS = 10            # donor-lineage groups with fewer cells are not used for expression
MIN_DONORS_FOR_FLAGS = 6  # a study needs this many donors before one can be called unusual
MIN_CELLS_FOR_FLAG = 500  # a donor needs this many cells before its composition is judged
U16_MISSING = 65535
U16_MAX = 65534
U8_MISSING = 255
U8_MAX = 254

AGE_GROUPS = [
    {"id": "fetal", "label": "Fetal", "short": "Fetal"},
    {"id": "lt12", "label": "Under 12 years", "short": "<12"},
    {"id": "12-39", "label": "12 to 39 years", "short": "12–39"},
    {"id": "40-49", "label": "40 to 49 years", "short": "40–49"},
    {"id": "50plus", "label": "50 years and over", "short": "≥50"},
    {"id": "na", "label": "Adult, age not reported", "short": "Adult, age n/a"},
]
AGE_INDEX = {g["id"]: i for i, g in enumerate(AGE_GROUPS)}

LINEAGES = [
    {"id": "germ", "label": "Germ cells", "note": "Oocytes and fetal germ cells"},
    {"id": "granulosa", "label": "Granulosa", "note": "Granulosa cells, including fetal pre-granulosa cells"},
    {"id": "theca", "label": "Theca", "note": "Theca cells of growing follicles"},
    {"id": "stroma", "label": "Stroma", "note": "Ovarian stromal cells, including cycling stroma"},
    {"id": "perivascular", "label": "Perivascular", "note": "Pericytes and smooth muscle cells"},
    {"id": "endothelial", "label": "Endothelial", "note": "Blood and lymphatic vessel endothelium"},
    {"id": "immune", "label": "Immune", "note": "All leukocytes; studies split them at different depths"},
    {"id": "epithelial", "label": "Epithelium", "note": "Ovarian surface and other epithelial cells"},
]
LINEAGE_INDEX = {l["id"]: i for i, l in enumerate(LINEAGES)}

# Cell Ontology labels as CELLxGENE writes them -> lineage. A study can override any
# label in config.json; "other" is counted but not analysed, "exclude" is dropped.
LINEAGE_MAP = {
    "germ cell": "germ", "oocyte": "germ", "oogonial cell": "germ", "primordial germ cell": "germ",
    "granulosa cell": "granulosa", "pre-granulosa cell": "granulosa", "cumulus cell": "granulosa",
    "theca cell": "theca", "theca interna cell": "theca", "theca externa cell": "theca",
    "stromal cell": "stroma", "stromal cell of ovary": "stroma", "cycling stromal cell": "stroma",
    "fibroblast": "stroma", "mesenchymal cell": "stroma",
    "smooth muscle cell": "perivascular", "vascular associated smooth muscle cell": "perivascular",
    "blood vessel smooth muscle cell": "perivascular", "pericyte": "perivascular",
    "endothelial cell": "endothelial", "blood vessel endothelial cell": "endothelial",
    "vein endothelial cell": "endothelial", "capillary endothelial cell": "endothelial",
    "endothelial cell of artery": "endothelial", "endothelial cell of lymphatic vessel": "endothelial",
    "leukocyte": "immune", "hematopoietic cell": "immune", "immune cell": "immune", "T cell": "immune",
    "natural killer cell": "immune", "innate lymphoid cell": "immune", "B cell": "immune",
    "macrophage": "immune", "monocyte": "immune", "classical monocyte": "immune", "dendritic cell": "immune",
    "myeloid dendritic cell": "immune", "plasmacytoid dendritic cell": "immune", "mast cell": "immune",
    "neutrophil": "immune", "plasma cell": "immune", "mature NK T cell": "immune",
    "hematopoietic precursor cell": "immune",
    "CD4-positive, alpha-beta T cell": "immune", "CD8-positive, alpha-beta T cell": "immune",
    "epithelial cell": "epithelial", "ovarian surface epithelial cell": "epithelial",
    "mesothelial cell": "epithelial", "glandular secretory epithelial cell": "epithelial",
}

HORMONES = [
    {"id": "estradiol", "name": "Estradiol", "kind": "Steroid", "genes": ["CYP19A1", "HSD17B1"],
     "receptors": ["ESR1", "ESR2", "GPER1"],
     "note": "Aromatase (CYP19A1) turns androgens into estrogens; HSD17B1 turns estrone into estradiol."},
    {"id": "progesterone", "name": "Progesterone", "kind": "Steroid", "genes": ["STAR", "CYP11A1", "HSD3B2"],
     "receptors": ["PGR", "PGRMC1"],
     "note": "Cholesterol enters the mitochondrion (STAR), is cut to pregnenolone (CYP11A1), then made into progesterone (HSD3B2)."},
    {"id": "androstenedione", "name": "Androstenedione", "kind": "Steroid", "genes": ["STAR", "CYP11A1", "CYP17A1", "HSD3B2"],
     "receptors": ["AR"],
     "note": "The theca-cell androgen that granulosa cells convert to estrogen. CYP17A1 is the step only theca cells take."},
    {"id": "testosterone", "name": "Testosterone", "kind": "Steroid", "genes": ["CYP11A1", "CYP17A1", "HSD3B2", "AKR1C3"],
     "receptors": ["AR"],
     "note": "Androstenedione reduced by AKR1C3 (17-beta-HSD type 5)."},
    {"id": "amh", "name": "Anti-Müllerian hormone", "kind": "Peptide", "genes": ["AMH"],
     "receptors": ["AMHR2"],
     "note": "Made by granulosa cells of small growing follicles; the blood test used to estimate ovarian reserve."},
    {"id": "inhibin_a", "name": "Inhibin A", "kind": "Peptide", "genes": ["INHA", "INHBA"],
     "receptors": ["ACVR2A", "ACVR2B", "TGFBR3"],
     "note": "Alpha and beta-A subunits. Inhibins act through activin type II receptors with betaglycan (TGFBR3)."},
    {"id": "inhibin_b", "name": "Inhibin B", "kind": "Peptide", "genes": ["INHA", "INHBB"],
     "receptors": ["ACVR2A", "ACVR2B", "TGFBR3"],
     "note": "Alpha and beta-B subunits; falls as the follicle pool shrinks."},
]
FEATURED_GENES = ["AMH", "FOXL2", "CYP19A1", "CYP17A1", "STAR", "INHA", "FSHR", "LHCGR", "NR5A1",
                  "ESR1", "PGR", "AR", "FIGLA", "ZP3", "DDX4", "KITLG", "GDF9", "BMP15", "DCN", "PECAM1",
                  "ACTA2", "PTPRC", "KRT19", "LHX9", "ARX", "TCF21", "CDKN2A", "CDKN1A"]
STEROIDOGENIC_GENES = ["CYP17A1", "STAR", "CYP11A1", "HSD3B2", "INSL3", "LHCGR"]
STEROID_REF_BINS = [("20-29", "30-39"), ("40-49",), ("50-59",), ("60-69", "70-79")]

# GTEx pathology features. Four come from GTEx's own curated categories (portal API);
# three are keyword rules on the free-text notes, with a simple negation check.
PATHOLOGY_FEATURES = [
    {"id": "post_menopausal", "label": "Post-menopausal appearance", "source": "gtex", "gtex_key": "post_menopausal",
     "pattern": r"post.?menopaus"},
    {"id": "atrophy", "label": "Atrophy", "source": "gtex", "gtex_key": "atrophy", "pattern": r"atroph"},
    {"id": "corpora_albicantia", "label": "Corpora albicantia", "source": "gtex", "gtex_key": "corpora_albicantia",
     "pattern": r"albican"},
    {"id": "cysts", "label": "Cysts", "source": "gtex", "gtex_key": "cyst", "pattern": r"cyst"},
    {"id": "follicles", "label": "Follicles or oocytes", "source": "keyword",
     "pattern": r"follic(?!ular cysts?)|oocyte|\bova\b|\bovum\b|\beggs?\b|oophor"},
    {"id": "corpus_luteum", "label": "Corpus luteum", "source": "keyword", "pattern": r"lute(um|a|al)\b"},
    {"id": "hilum_vessels", "label": "Hilum or prominent vessels", "source": "keyword",
     "pattern": r"hil(um|ar|us)\b|vessel|vascul"},
]
NEGATION = r"\b(no|not|without|absent|negative for|lacks?|lacking)\b[^.;,]{0,40}$"


def fnv1a(text: str) -> int:
    """32-bit FNV-1a of the upper-cased symbol. The web app uses the same function."""
    h = 0x811C9DC5
    for b in text.upper().encode("utf-8"):
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


# ---------------------------------------------------------------------------
# Ages
# ---------------------------------------------------------------------------
CARNEGIE_WEEKS = {13: 4.5, 14: 4.8, 15: 5.1, 16: 5.5, 17: 5.8, 18: 6.2, 19: 6.5, 20: 6.8, 21: 7.1, 22: 7.4, 23: 7.8}


def parse_stage(label: str) -> dict:
    s = (label or "").strip()
    m = re.match(r"(\d+)-year-old", s)
    if m:
        y = int(m.group(1))
        group = "lt12" if y < 12 else "12-39" if y < 40 else "40-49" if y < 50 else "50plus"
        return {"years": y, "weeks": None, "group": group, "detail": f"{y} years"}
    m = re.match(r"(\d+)(?:st|nd|rd|th) week post-fertilization", s)
    if m:
        w = int(m.group(1))
        return {"years": None, "weeks": float(w), "group": "fetal", "detail": f"{w} weeks post-fertilization"}
    m = re.match(r"Carnegie stage (\d+)", s)
    if m:
        cs = int(m.group(1))
        w = CARNEGIE_WEEKS.get(cs)
        return {"years": None, "weeks": w, "group": "fetal",
                "detail": f"Carnegie stage {cs}" + (f" (about {w:g} weeks)" if w else "")}
    m = re.match(r"(\d+)-month-old", s)
    if m:
        mo = int(m.group(1))
        return {"years": round(mo / 12, 2), "weeks": None, "group": "lt12", "detail": f"{mo} months"}
    return {"years": None, "weeks": None, "group": "na",
            "detail": "Adult, age not reported" if "adult" in s.lower() else (s or "Not reported")}


def gtex_age_group(decade: str) -> str:
    lo = int(decade.split("-")[0])
    return "12-39" if lo < 40 else "40-49" if lo < 50 else "50plus"


# ---------------------------------------------------------------------------
# AnnData reading (h5py, never loads a whole matrix)
# ---------------------------------------------------------------------------
def _decode(vals):
    return np.array([v.decode() if isinstance(v, bytes) else str(v) for v in vals], dtype=object)


def read_column(f: h5py.File, base: str, name: str) -> np.ndarray:
    node = f[base][name]
    if isinstance(node, h5py.Group):  # categorical
        cats = _decode(node["categories"][...])
        codes = node["codes"][...]
        out = np.empty(codes.shape[0], dtype=object)
        ok = codes >= 0
        out[ok] = cats[codes[ok]]
        out[~ok] = ""
        return out
    vals = node[...]
    return _decode(vals) if vals.dtype.kind in ("S", "O") else vals


def read_index(f: h5py.File, base: str) -> np.ndarray:
    name = f[base].attrs.get("_index", "_index")
    name = name.decode() if isinstance(name, bytes) else name
    return _decode(f[base][name][...])


def read_obs_column(f: h5py.File, name: str) -> np.ndarray:
    return read_column(f, "obs", name)


def read_var_column(f: h5py.File, base: str, name: str) -> np.ndarray:
    return read_column(f, base, name)


def var_index(f: h5py.File, base: str) -> np.ndarray:
    return read_index(f, base)


@dataclass
class Part:
    key: str
    study: str
    genes: list
    symbols: list
    groups: list                 # [(donor_id, lineage)]
    n_cells: np.ndarray
    mean_log: np.ndarray         # groups x genes
    frac: np.ndarray             # groups x genes
    lin_means: dict              # symbol -> per-group mean CP10k
    coexp: dict                  # hormone -> per-group share of cells expressing every gene
    donors: dict
    label_counts: Counter = field(default_factory=Counter)


def aggregate_part(entry: dict, raw_dir: Path) -> Part:
    path = raw_dir / entry["path"]
    print(f"\n[{entry['key']}] {entry['path']} ({path.stat().st_size / 1e9:.2f} GB)")
    cols = {"donor": "donor_id", "cell_type": "cell_type", "stage": "development_stage", "tissue": "tissue",
            "assay": "assay", "disease": "disease", "sex": "sex", "suspension": "suspension_type"}
    cols.update(entry.get("columns", {}))
    lmap = dict(LINEAGE_MAP)
    lmap.update(entry.get("lineage_map", {}))

    with h5py.File(path, "r") as f:
        donor = read_column(f, "obs", cols["donor"])
        n_obs = donor.shape[0]

        def get(key: str, default: str) -> np.ndarray:
            if cols[key] in f["obs"]:
                return read_column(f, "obs", cols[key])
            return np.full(n_obs, default, dtype=object)

        ctype = read_column(f, "obs", cols["cell_type"])
        stage = read_column(f, "obs", cols["stage"])
        tissue, assay = get("tissue", "ovary"), get("assay", "")
        disease, sex, susp = get("disease", "normal"), get("sex", "female"), get("suspension", "")

        lineage = np.array([lmap.get(str(t), "other") for t in ctype], dtype=object)
        keep = np.array(["ovary" in str(t).lower() for t in tissue])
        keep &= (disease == "normal") & (sex == "female")
        prefix = entry.get("assay_prefix", "10x")
        if prefix:
            keep &= np.array([str(a).startswith(prefix) for a in assay])
        n_tissue_ok = int(keep.sum())
        keep &= lineage != "exclude"
        print(f"  kept {keep.sum():,} of {n_obs:,} cells (ovary, normal, female, assay {prefix or 'any'};"
              f" {n_tissue_ok - int(keep.sum()):,} cells of neighbouring tissue dropped)")
        label_counts = Counter(f"{t} -> {l}" for t, l, k in zip(ctype, lineage, keep) if k)

        donor_id = np.array([f"{entry['study']}:{d}" for d in donor], dtype=object)
        donors = {}
        for did in sorted(set(donor_id[keep])):
            m = keep & (donor_id == did)
            st = Counter(stage[m]).most_common(1)[0][0]
            age = parse_stage(st)
            donors[did] = {
                "id": did, "label": did.split(":", 1)[1], "study": entry["study"],
                "age_years": age["years"], "age_weeks": age["weeks"], "age_group": age["group"],
                "age_detail": age["detail"],
                "profile": "nuclei" if all("nucleus" in str(s) for s in set(susp[m])) else "cells",
                "assay": ", ".join(sorted(set(assay[m]))),
                "n_cells": int((m & (lineage != "other")).sum()),
                "n_other": int((m & (lineage == "other")).sum()),
                "composition": {l["id"]: int(((lineage == l["id"]) & m).sum()) for l in LINEAGES},
            }

        analysed = keep & (lineage != "other")
        groups = sorted({(d, l) for d, l, k in zip(donor_id, lineage, analysed) if k},
                        key=lambda g: (g[0], LINEAGE_INDEX[g[1]]))
        gidx = {g: i for i, g in enumerate(groups)}
        row_group = np.full(n_obs, -1, dtype=np.int64)
        for i in np.where(analysed)[0]:
            row_group[i] = gidx[(donor_id[i], lineage[i])]

        counts_path = entry.get("counts", "raw/X" if "raw" in f and "X" in f["raw"] else "X")
        var_base = "raw/var" if counts_path.startswith("raw") else "var"
        genes = np.array([g.split(".")[0] for g in read_index(f, var_base)], dtype=object)
        if "feature_name" in f[var_base]:
            symbols = read_column(f, var_base, "feature_name")
        else:
            symbols = read_column(f, "var", "feature_name")
        n_genes = genes.shape[0]
        sym_col = {}
        for j, s in enumerate(symbols):
            sym_col.setdefault(str(s), j)

        g = f[counts_path]
        indptr = g["indptr"][...]
        data_ds, idx_ds = g["data"], g["indices"]
        n_groups = len(groups)
        sum_log = np.zeros((n_groups, n_genes))
        nnz = np.zeros((n_groups, n_genes))
        n_cells = np.bincount(row_group[row_group >= 0], minlength=n_groups).astype(np.int64)

        tracked = sorted({s for h in HORMONES for s in h["genes"]} | set(STEROIDOGENIC_GENES))
        tcol = {s: sym_col[s] for s in tracked if s in sym_col}
        tnames = list(tcol)
        lin_sum = {s: np.zeros(n_groups) for s in tcol}
        coexp_cnt = {h["id"]: np.zeros(n_groups) for h in HORMONES if all(s in tcol for s in h["genes"])}

        block = 6000
        for r0 in range(0, n_obs, block):
            r1 = min(n_obs, r0 + block)
            rg = row_group[r0:r1]
            sel = np.where(rg >= 0)[0]
            if sel.size == 0:
                continue
            p0, p1 = int(indptr[r0]), int(indptr[r1])
            X = sparse.csr_matrix((data_ds[p0:p1].astype(np.float64), idx_ds[p0:p1], indptr[r0:r1 + 1] - p0),
                                  shape=(r1 - r0, n_genes))[sel]
            totals = np.asarray(X.sum(axis=1)).ravel()
            totals[totals <= 0] = 1.0
            Xn = sparse.diags(1e4 / totals) @ X
            Xl = Xn.copy()
            Xl.data = np.log1p(Xl.data)
            Xb = X.copy()
            Xb.data = (Xb.data > 0).astype(np.float64)
            G = sparse.csr_matrix((np.ones(sel.size), (rg[sel], np.arange(sel.size))), shape=(n_groups, sel.size))
            sum_log += (G @ Xl).toarray()
            nnz += (G @ Xb).toarray()
            if tnames:
                sub = Xn[:, [tcol[s] for s in tnames]].toarray()
                for k, s in enumerate(tnames):
                    lin_sum[s] += G @ sub[:, k]
                for h in HORMONES:
                    if h["id"] in coexp_cnt:
                        allpos = np.ones(sel.size, dtype=bool)
                        for s in h["genes"]:
                            allpos &= sub[:, tnames.index(s)] > 0
                        coexp_cnt[h["id"]] += G @ allpos.astype(np.float64)
            print(f"  rows {r1:,} / {n_obs:,}", end="\r")
        print()

    denom = np.maximum(n_cells, 1)
    part = Part(
        key=entry["key"], study=entry["study"], genes=list(genes), symbols=[str(s) for s in symbols],
        groups=groups, n_cells=n_cells, mean_log=sum_log / denom[:, None], frac=nnz / denom[:, None],
        lin_means={s: v / denom for s, v in lin_sum.items()},
        coexp={h: v / denom for h, v in coexp_cnt.items()},
        donors=donors, label_counts=label_counts,
    )
    print(f"  donors {len(donors)}, donor-lineage groups {n_groups}, genes {n_genes:,}")
    for k, v in label_counts.most_common():
        print(f"    {v:>7,}  {k}")
    return part


# ---------------------------------------------------------------------------
# GTEx
# ---------------------------------------------------------------------------
def keyword_flag(text: str, pattern: str) -> bool:
    if not isinstance(text, str) or not text.strip():
        return False
    for m in re.finditer(pattern, text, flags=re.I):
        if re.search(NEGATION, text[max(0, m.start() - 48):m.start()], flags=re.I):
            continue
        return True
    return False


def process_gtex(cfg: dict, raw_dir: Path) -> dict:
    print("\n[gtex]")
    subj = pd.read_csv(raw_dir / cfg["subjects"], sep="\t", dtype=str).set_index("SUBJID")
    samp = pd.read_csv(raw_dir / cfg["samples"], sep="\t", dtype=str,
                       usecols=lambda c: c in {"SAMPID", "SMPTHNTS", "SMRIN", "SMTSISCH"}).set_index("SAMPID")
    portal = {}
    if cfg.get("portal"):
        for r in json.loads((raw_dir / cfg["portal"]).read_text(encoding="utf-8"))["data"]:
            portal[r["sampleId"]] = r
    with gzip.open(raw_dir / cfg["tpm"], "rt") as fh:
        fh.readline()
        fh.readline()
        tpm = pd.read_csv(fh, sep="\t")
    name_col, desc_col = tpm.columns[0], tpm.columns[1]
    sample_cols = [c for c in tpm.columns[2:] if c.startswith("GTEX-")]
    tpm = tpm[~tpm[name_col].str.endswith("_PAR_Y")]
    ens = tpm[name_col].str.split(".").str[0].to_numpy()
    sym = tpm[desc_col].astype(str).to_numpy()
    values = np.log2(tpm[sample_cols].to_numpy(dtype=np.float64) + 1.0)
    print(f"  genes {values.shape[0]:,}, samples {len(sample_cols)}, portal records {len(portal)}")

    rows = []
    agree = Counter()
    for s in sample_cols:
        sid = "-".join(s.split("-")[:2])
        decade = subj.loc[sid, "AGE"] if sid in subj.index else None
        raw_notes = samp.loc[s, "SMPTHNTS"] if s in samp.index else None
        notes = re.sub(r"\s+", " ", raw_notes).strip() if isinstance(raw_notes, str) else ""
        pr = portal.get(s, {})
        cats = pr.get("pathologyNotesCategories", {})
        flags = {}
        for p in PATHOLOGY_FEATURES:
            kw = keyword_flag(notes, p["pattern"])
            if p["source"] == "gtex" and cats:
                flags[p["id"]] = bool(cats.get(p["gtex_key"], False))
                agree[(p["id"], "n")] += 1
                agree[(p["id"], "same")] += int(kw == flags[p["id"]])
            else:
                flags[p["id"]] = kw
        rin = samp.loc[s, "SMRIN"] if s in samp.index else None
        isch = samp.loc[s, "SMTSISCH"] if s in samp.index else None
        rows.append({
            "sample": s, "tissue_sample": "-".join(s.split("-")[:3]), "subject": sid, "decade": decade,
            "age_group": gtex_age_group(decade) if decade else "na",
            "rin": None if rin is None or pd.isna(rin) else round(float(rin), 1),
            "ischemic_min": None if isch is None or pd.isna(isch) else int(float(isch)),
            "autolysis": pr.get("autolysisScore"),
            "notes": notes, "flags": flags,
        })
    agreement = {p["id"]: round(agree[(p["id"], "same")] / agree[(p["id"], "n")], 3)
                 for p in PATHOLOGY_FEATURES if agree[(p["id"], "n")]}
    print("  keyword rules vs GTEx categories, share of samples that agree:", agreement)
    decades = sorted({r["decade"] for r in rows if r["decade"]})
    print("  decades:", {d: sum(r["decade"] == d for r in rows) for d in decades})
    return {"ens": ens, "sym": sym, "values": values, "samples": rows, "decades": decades, "agreement": agreement}


def steroidogenic_scores(gtex: dict) -> None:
    where = {}
    for i, s in enumerate(gtex["sym"]):
        where.setdefault(s, i)
    idx = [where[s] for s in STEROIDOGENIC_GENES if s in where]
    V = gtex["values"][idx]
    z = (V - V.mean(axis=1, keepdims=True)) / V.std(axis=1, ddof=1, keepdims=True)
    score = z.mean(axis=0)
    samples = gtex["samples"]
    for b in STEROID_REF_BINS:
        ii = [i for i, r in enumerate(samples) if r["decade"] in b]
        if not ii:
            continue
        vals = score[ii]
        med = float(np.median(vals))
        mad = max(1.4826 * float(np.median(np.abs(vals - med))), 0.25)
        for i in ii:
            rz = (score[i] - med) / mad
            samples[i]["steroid_score"] = round(float(score[i]), 3)
            samples[i]["steroid_z"] = round(float(rz), 2)
            samples[i]["steroid_ref"] = f"{b[0].split('-')[0]}–{b[-1].split('-')[1]}"
            samples[i]["steroid_high"] = bool(rz >= 3.0)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def bh(p: np.ndarray) -> np.ndarray:
    p = np.asarray(p, dtype=float)
    out = np.full(p.shape, np.nan)
    ok = ~np.isnan(p)
    pv = p[ok]
    if pv.size:
        order = np.argsort(pv)
        ranked = pv[order] * pv.size / (np.arange(pv.size) + 1)
        q = np.minimum.accumulate(ranked[::-1])[::-1]
        res = np.empty_like(pv)
        res[order] = np.minimum(q, 1.0)
        out[ok] = res
    return out


def sig(x, n=3):
    if x is None:
        return None
    x = float(x)
    if math.isnan(x) or math.isinf(x):
        return None
    return 0 if x == 0 else float(f"{x:.{n}g}")


def spearman_rows(M: np.ndarray, x: np.ndarray):
    """Spearman rho and two-sided p of every row of M against x (t approximation)."""
    rx = stats.rankdata(x)
    rx = rx - rx.mean()
    R = stats.rankdata(M, axis=1)
    R = R - R.mean(axis=1, keepdims=True)
    den = np.sqrt((R ** 2).sum(axis=1)) * np.sqrt((rx ** 2).sum())
    with np.errstate(invalid="ignore", divide="ignore"):
        rho = (R @ rx) / den
        t = rho * np.sqrt((x.size - 2) / np.maximum(1 - rho ** 2, 1e-12))
    p = 2 * stats.t.sf(np.abs(t), x.size - 2)
    rho[den == 0] = np.nan
    p[den == 0] = np.nan
    return rho, p


def pack_genes(records: list, C: int, S: int) -> bytes:
    """Header JSON, then per gene five byte planes: mean high[C], mean low[C], bulk high[S],
    bulk low[S], frac[C]. Splitting 16-bit values into high and low bytes lets gzip find the
    long runs in the high bytes. Values are u16 (65535 = not measured); frac is u8 (255 = not measured)."""
    header = {"v": 3, "C": C, "S": S, "genes": []}
    payload = bytearray()

    def q16(v, scale):
        out = np.full(v.shape, U16_MISSING, dtype=np.uint16)
        ok = np.isfinite(v)
        if scale and scale > 0:
            out[ok] = np.clip(np.rint(v[ok] / scale * U16_MAX), 0, U16_MAX)
        else:
            out[ok] = 0
        return out

    for r in records:
        meta = {k: v for k, v in r.items() if k not in ("mean", "frac", "bulk")}
        meta["o"] = len(payload)
        header["genes"].append(meta)
        for arr in (q16(r["mean"], r["m"]), q16(r["bulk"], r["b"])):
            payload += (arr >> 8).astype(np.uint8).tobytes()
            payload += (arr & 0xFF).astype(np.uint8).tobytes()
        f8 = np.full(C, U8_MISSING, dtype=np.uint8)
        ok = np.isfinite(r["frac"])
        f8[ok] = np.clip(np.rint(r["frac"][ok] * U8_MAX), 0, U8_MAX)
        payload += f8.tobytes()
    hb = json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return gzip.compress(struct.pack("<I", len(hb)) + hb + bytes(payload), compresslevel=9, mtime=0)


# ---------------------------------------------------------------------------
# Build
# ---------------------------------------------------------------------------
def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--config", default=str(Path(__file__).with_name("config.json")))
    ap.add_argument("--raw", required=True, help="folder that holds the downloaded inputs")
    ap.add_argument("--out", default=str(Path(__file__).resolve().parent.parent / "site" / "data"))
    args = ap.parse_args()

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    raw_dir, out = Path(args.raw), Path(args.out)
    n_shards = int(cfg.get("n_shards", 64))
    gene_dir = out / "genes"
    gene_dir.mkdir(parents=True, exist_ok=True)
    for old in gene_dir.glob("*.bin"):
        old.unlink()

    parts = [aggregate_part(e, raw_dir) for e in cfg["single_cell"]]
    gtex = process_gtex(cfg["gtex"], raw_dir)
    steroidogenic_scores(gtex)

    combos = [(pi, gi) for pi, p in enumerate(parts) for gi in range(len(p.groups))]
    C, S = len(combos), len(gtex["samples"])

    # ---- gene universe: expressed somewhere, plus every gene the app names ----
    info = {}
    for p in parts:
        ok = p.n_cells >= 20
        fmax = p.frac[ok].max(axis=0) if ok.any() else np.zeros(len(p.genes))
        for j, e in enumerate(p.genes):
            rec = info.setdefault(e, {"symbol": p.symbols[j], "sc": 0.0, "bulk": 0.0})
            rec["sc"] = max(rec["sc"], float(fmax[j]))
    dec_cols = defaultdict(list)
    for i, r in enumerate(gtex["samples"]):
        dec_cols[r["decade"]].append(i)
    med_max = np.zeros(gtex["values"].shape[0])
    for ii in dec_cols.values():
        med_max = np.maximum(med_max, np.median(gtex["values"][:, ii], axis=1))
    gtex_row = {}
    for i, e in enumerate(gtex["ens"]):
        if e in gtex_row:
            continue
        gtex_row[e] = i
        rec = info.setdefault(e, {"symbol": gtex["sym"][i], "sc": 0.0, "bulk": 0.0})
        rec["bulk"] = max(rec["bulk"], float(2 ** med_max[i] - 1))
    must = {s for h in HORMONES for s in h["genes"] + h["receptors"]} | set(FEATURED_GENES) | set(STEROIDOGENIC_GENES)
    by_sym = {}
    for e, r in info.items():
        sym = r["symbol"]
        if not sym or sym == "nan" or not (r["sc"] >= 0.02 or r["bulk"] >= 1.0 or sym in must):
            continue
        score = r["sc"] * 100 + math.log1p(r["bulk"])
        if sym not in by_sym or score > by_sym[sym][1]:
            by_sym[sym] = (e, score)
    universe = sorted(((s, e) for s, (e, _) in by_sym.items()), key=lambda t: t[0].upper())
    print(f"\ngene universe: {len(universe):,} symbols (of {len(info):,} measured)")

    # ---- GTEx age association for every gene in the universe ----
    mid = np.array([int(r["decade"].split("-")[0]) + 4.5 if r["decade"] else np.nan for r in gtex["samples"]])
    okm = np.isfinite(mid)
    rows_u = [gtex_row.get(e) for _, e in universe]
    has = [r is not None for r in rows_u]
    M = gtex["values"][[r for r in rows_u if r is not None]][:, okm]
    rho_all, p_all = spearman_rows(M, mid[okm])
    med_tpm_all = 2 ** np.median(M, axis=1) - 1
    tested = med_tpm_all >= 1.0
    q_all = np.full(rho_all.shape, np.nan)
    q_all[tested] = bh(p_all[tested])
    gstat = {}
    k = 0
    for (s, e), h in zip(universe, has):
        if h:
            gstat[s] = (rho_all[k], p_all[k], q_all[k], med_tpm_all[k])
            k += 1
    n_tested = int(tested.sum())
    n_sig = int(np.nansum(q_all < 0.05))
    print(f"GTEx age test: {n_tested:,} genes with median TPM >= 1, {n_sig:,} at FDR < 0.05")

    col_of = [{e: j for j, e in enumerate(p.genes)} for p in parts]

    def gene_record(sym: str, e: str) -> dict:
        mean = np.full(C, np.nan)
        frac = np.full(C, np.nan)
        for ci, (pi, gi) in enumerate(combos):
            j = col_of[pi].get(e)
            if j is not None:
                mean[ci] = parts[pi].mean_log[gi, j]
                frac[ci] = parts[pi].frac[gi, j]
        r = gtex_row.get(e)
        bulk = gtex["values"][r] if r is not None else np.full(S, np.nan)
        st = gstat.get(sym)
        return {
            "s": sym, "e": e,
            "m": sig(np.nanmax(mean), 6) if np.isfinite(mean).any() else 0,
            "b": sig(np.nanmax(bulk), 6) if np.isfinite(bulk).any() else 0,
            "r": sig(st[0]) if st else None, "p": sig(st[1]) if st else None,
            "q": sig(st[2]) if st and not math.isnan(st[2]) else None,
            "t": sig(st[3]) if st else None,
            "mean": mean, "frac": frac, "bulk": bulk,
        }

    shard_members = defaultdict(list)
    for s, e in universe:
        shard_members[fnv1a(s) % n_shards].append((s, e))
    sizes = []
    for sh in range(n_shards):
        blob = pack_genes([gene_record(s, e) for s, e in shard_members.get(sh, [])], C, S)
        (gene_dir / f"{sh:03d}.bin").write_bytes(blob)
        sizes.append(len(blob))
    print(f"gene shards: {n_shards} files, {sum(sizes) / 1e6:.1f} MB gzip, largest {max(sizes) / 1e3:.0f} KB")

    # ---- top age-associated genes (GTEx) ----
    tab = [(s, *gstat[s]) for s, _ in universe if s in gstat]
    sig_rows = [t for t in tab if not math.isnan(t[3]) and t[3] < 0.05]
    up = sorted(sig_rows, key=lambda t: -t[1])[:30]
    down = sorted(sig_rows, key=lambda t: t[1])[:30]
    age_genes = {
        "n_samples": int(okm.sum()), "n_tested": n_tested, "n_significant": n_sig,
        "up": [{"s": t[0], "rho": sig(t[1]), "q": sig(t[3]), "tpm": sig(t[4])} for t in up],
        "down": [{"s": t[0], "rho": sig(t[1]), "q": sig(t[3]), "tpm": sig(t[4])} for t in down],
    }

    present = dict(universe)
    featured_syms = list(dict.fromkeys(
        FEATURED_GENES + [g for h in HORMONES for g in h["genes"] + h["receptors"]] + STEROIDOGENIC_GENES
        + [g["s"] for g in age_genes["up"][:15] + age_genes["down"][:15]]))
    featured_syms = [s for s in featured_syms if s in present]
    featured_blob = pack_genes([gene_record(s, present[s]) for s in featured_syms], C, S)
    (gene_dir / "featured.bin").write_bytes(featured_blob)
    print(f"featured bundle: {len(featured_syms)} genes, {len(featured_blob) / 1e3:.0f} KB")
    (out / "gene_list.json").write_text(json.dumps([s for s, _ in universe], separators=(",", ":")), encoding="utf-8")

    # ---- donors: composition compared with the rest of the same study ----
    donors = [d for p in parts for d in p.donors.values()]
    for study in sorted({d["study"] for d in donors}):
        ds = [d for d in donors if d["study"] == study]
        if len(ds) < MIN_DONORS_FOR_FLAGS:
            for d in ds:
                d["deviation"] = {"assessed": False, "reason": f"Only {len(ds)} donors in this study"}
            continue
        P = np.array([[d["composition"][l["id"]] / max(d["n_cells"], 1) for l in LINEAGES] for d in ds])
        med = np.median(P, axis=0)
        mad = np.maximum(1.4826 * np.median(np.abs(P - med), axis=0), 0.02)
        for i, d in enumerate(ds):
            if d["n_cells"] < MIN_CELLS_FOR_FLAG:
                d["deviation"] = {"assessed": False, "reason": f"Fewer than {MIN_CELLS_FOR_FLAG} cells"}
                continue
            z = (P[i] - med) / mad
            diff = P[i] - med
            eligible = np.abs(diff) >= 0.05
            if eligible.any():
                j = int(np.argmax(np.where(eligible, np.abs(z), -1.0)))
                flag = bool(abs(z[j]) >= 3.5)
            else:
                j, flag = int(np.argmax(np.abs(diff))), False
            d["deviation"] = {"assessed": True, "flag": flag, "lineage": LINEAGES[j]["id"],
                              "z": sig(z[j], 3), "diff_pp": round(float(diff[j]) * 100, 1),
                              "share": round(float(P[i, j]) * 100, 1),
                              "study_median": round(float(med[j]) * 100, 1)}

    # ---- hormone producer scores per donor-lineage group ----
    hormones_out = []
    for h in HORMONES:
        score, coexp = [], []
        for pi, gi in combos:
            p = parts[pi]
            vals = [p.lin_means.get(s) for s in h["genes"]]
            if any(v is None for v in vals):
                score.append(None)
                coexp.append(None)
                continue
            x = np.array([v[gi] for v in vals])
            gm = float(np.exp(np.mean(np.log(x)))) if np.all(x > 0) else 0.0
            score.append(sig(math.log1p(gm), 4))
            cv = p.coexp.get(h["id"])
            coexp.append(sig(float(cv[gi]), 3) if cv is not None else None)
        hormones_out.append({"id": h["id"], "score": score, "coexp": coexp})

    # ---- manifest ----
    studies = []
    for st in cfg["studies"]:
        ds = [d for d in donors if d["study"] == st["id"]]
        studies.append({**st,
                        "n_donors": len(ds), "n_cells": int(sum(d["n_cells"] for d in ds)),
                        "profile": "nuclei" if ds and all(d["profile"] == "nuclei" for d in ds) else "cells",
                        "assays": sorted({a.strip() for d in ds for a in d["assay"].split(",") if a.strip()}),
                        "age_groups": sorted({d["age_group"] for d in ds}, key=lambda g: AGE_INDEX[g])})
    combo_rows = [[parts[pi].groups[gi][0], parts[pi].groups[gi][1], int(parts[pi].n_cells[gi])] for pi, gi in combos]
    coverage = {k: {g["id"]: 0 for g in AGE_GROUPS} for k in ("cells", "nuclei", "gtex")}
    for d in donors:
        coverage[d["profile"]][d["age_group"]] += 1
    for r in gtex["samples"]:
        coverage["gtex"][r["age_group"]] += 1

    manifest = OrderedDict(
        version=BUILD_VERSION, built=date.today().isoformat(),
        dataset_name=cfg.get("dataset_name", ""), dataset_note=cfg.get("dataset_note", ""),
        age_groups=AGE_GROUPS, lineages=LINEAGES, studies=studies,
        n_shards=n_shards, min_cells=MIN_CELLS, min_donors_for_flags=MIN_DONORS_FOR_FLAGS, min_cells_for_flag=MIN_CELLS_FOR_FLAG,
        combos=combo_rows, gtex_decades=gtex["decades"],
        gtex_samples=[[r["sample"], r["decade"]] for r in gtex["samples"]],
        coverage=coverage, featured=[s for s in FEATURED_GENES if s in present],
        hormones=HORMONES,
        totals={"donors": len(donors), "cells": int(sum(d["n_cells"] for d in donors)), "studies": len(studies),
                "gtex_samples": S, "gtex_donors": len({r["subject"] for r in gtex["samples"]}),
                "genes": len(universe)},
        gtex=OrderedDict(label=cfg["gtex"].get("label", "GTEx"), url=cfg["gtex"].get("url"),
                         citation=cfg["gtex"].get("citation"), doi=cfg["gtex"].get("doi"),
                         n_tested=n_tested, n_significant=n_sig,
                         pathology_features=[{k: v for k, v in p.items() if k not in ("pattern", "gtex_key")}
                                             for p in PATHOLOGY_FEATURES],
                         keyword_agreement=gtex["agreement"], steroidogenic_genes=STEROIDOGENIC_GENES),
    )

    def dump(name: str, obj) -> None:
        (out / name).write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    dump("manifest.json", manifest)
    dump("donors.json", donors)
    dump("hormones.json", hormones_out)
    dump("gtex.json", gtex["samples"])
    dump("age_genes.json", age_genes)
    print("\nwrote:", ", ".join(sorted(p.name for p in out.iterdir())))
    print(json.dumps(manifest["totals"]))
    for d in donors:
        dv = d.get("deviation", {})
        if dv.get("flag"):
            print("  composition flag:", d["id"], d["age_detail"], dv)
    print("  steroidogenic flags:", [(r["sample"], r["decade"], r["steroid_z"]) for r in gtex["samples"] if r.get("steroid_high")])


if __name__ == "__main__":
    main()
