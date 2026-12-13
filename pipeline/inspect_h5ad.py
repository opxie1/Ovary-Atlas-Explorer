"""Print a compact summary of CELLxGENE h5ad files (obs columns, labels, matrix type)."""
import sys, glob, os
import numpy as np
import h5py
import anndata as ad

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

def matrix_info(f, path):
    if path not in f:
        return None
    g = f[path]
    if isinstance(g, h5py.Dataset):
        sample = g[: min(50, g.shape[0])]
        return ("dense", g.shape, g.dtype, bool(np.allclose(sample, np.round(sample))))
    data = g["data"]
    sample = data[: min(200000, data.shape[0])]
    shape = tuple(g.attrs.get("shape", ()))
    return (g.attrs.get("encoding-type", "?"), shape, data.dtype, bool(np.allclose(sample, np.round(sample))), int(data.shape[0]))

for path in sys.argv[1:]:
    print("=" * 100)
    print(path, round(os.path.getsize(path) / 1e9, 2), "GB")
    with h5py.File(path, "r") as f:
        print("  X:", matrix_info(f, "X"))
        print("  raw/X:", matrix_info(f, "raw/X"))
        print("  layers:", list(f["layers"].keys()) if "layers" in f else None)
    a = ad.read_h5ad(path, backed="r")
    obs = a.obs
    print("  n_obs", a.n_obs, "n_vars", a.n_vars)
    print("  obs cols:", list(obs.columns))
    print("  var cols:", list(a.var.columns)[:20], "| var index sample:", list(a.var.index[:3]))
    for col in ["tissue", "assay", "disease", "sex", "suspension_type", "development_stage", "donor_id", "self_reported_ethnicity"]:
        if col in obs:
            vc = obs[col].value_counts()
            print(f"  {col} ({len(vc)}):", "; ".join(f"{k}={v}" for k, v in vc.items())[:900])
    if "cell_type" in obs:
        vc = obs["cell_type"].value_counts()
        print(f"  cell_type ({len(vc)}):", "; ".join(f"{k}={v}" for k, v in vc.items()))
    # author annotations that may be finer
    extra = [c for c in obs.columns if any(s in c.lower() for s in ["annot", "celltype", "cell_type_", "cluster", "author"]) and c != "cell_type"]
    for c in extra[:4]:
        vc = obs[c].value_counts()
        print(f"  [{c}] ({len(vc)}):", "; ".join(f"{k}={v}" for k, v in list(vc.items())[:40])[:1200])
    a.file.close()
