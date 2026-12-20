"""仅本机副本使用。经过管道读取当前范围，不生成向量或原文文件。"""

import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
from time import perf_counter

os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["OMP_NUM_THREADS"] = "1"
import numpy as np
from sklearn.decomposition import TruncatedSVD
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.preprocessing import normalize


def compare(directory, labels):
    payload = json.loads(subprocess.check_output([
        "node", str(Path(__file__).with_name("universal-recall.mjs")),
        directory, labels, "candidate", "1", "--offline-pipe",
    ]))
    docs, cases = payload["documents"], payload["results"]
    started = perf_counter()
    vectorizer = TfidfVectorizer(analyzer="char", ngram_range=(2, 4), max_features=30000,
                                 sublinear_tf=True, min_df=2)
    matrix = vectorizer.fit_transform(doc["text"] for doc in docs)
    svd = TruncatedSVD(n_components=min(64, min(matrix.shape)-1), random_state=0, n_iter=6)
    vectors = normalize(svd.fit_transform(matrix))
    print("documents", len(docs), "build_ms", round(1000*(perf_counter()-started), 2))
    for weak in (False, True):
        times = []
        added = errors = restored = precise = 0
        for item in cases:
            query = item["query"]
            if re.search(r"[a-z0-9]+[._+#/-][a-z0-9]+|\bs\d{6}\b", query, re.I):
                precise += 1
                continue
            if item["ids"] and not (weak and item["weak"]):
                continue
            start = perf_counter()
            scores = (vectors @ normalize(svd.transform(vectorizer.transform([query]))).T).ravel()
            extra = [docs[int(i)]["id"] for i in np.argsort(-scores, kind="stable")
                     if scores[i] >= .35 and docs[int(i)]["id"] not in item["ids"]]
            times.append((perf_counter()-start)*1000)
            # Protect the first lexical hit and reserve up to two positions for alternate sources.
            combined = list(dict.fromkeys(item["ids"][:3]+extra[:2]+item["ids"]))[:5]
            added += len(set(combined)-set(item["ids"]))
            if item["expected"] is None:
                errors += int(bool(combined) and not item["ids"])
            else:
                restored += int(item["expected"] not in item["ids"] and item["expected"] in combined)
        print("weak" if weak else "zero", dict(triggered=len(times), protected=precise,
              added=added, recovered=restored, new_false_positive_queries=errors,
              p95_ms=round(sorted(times)[math.ceil(len(times)*.95)-1], 2) if times else None))


if __name__ == "__main__":
    compare(*sys.argv[1:])
