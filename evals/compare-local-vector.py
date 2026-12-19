"""Offline retrieval experiment. No model download and no production dependency."""

import argparse
import json
import math
from pathlib import Path
import subprocess
import time

import numpy as np
import psutil
from sklearn.decomposition import TruncatedSVD
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.preprocessing import normalize


def percentile(values, fraction):
    return sorted(values)[math.ceil(len(values) * fraction) - 1]


def score(cases, field):
    scored = {"count": len(cases), "top1": 0, "top5": 0}
    for case in cases:
        hits, expected = case[field], set(case["expected"])
        scored["top1"] += int(bool(hits) and hits[0] in expected)
        scored["top5"] += int(bool(expected.intersection(hits[:5])))
    return scored


def compare(export):
    documents, cases = export["documents"], export["cases"]
    ids = [doc["id"] for doc in documents]
    processes = psutil.Process()
    initial_rss = processes.memory_info().rss
    started = time.perf_counter()
    vectorizer = TfidfVectorizer(analyzer="char", ngram_range=(2, 4), max_features=30000,
                                 sublinear_tf=True, min_df=2)
    matrix = vectorizer.fit_transform(doc["text"] for doc in documents)
    model = TruncatedSVD(n_components=min(64, matrix.shape[0] - 1, matrix.shape[1] - 1),
                         n_iter=6, random_state=0)
    index = normalize(model.fit_transform(matrix))
    build_ms = (time.perf_counter() - started) * 1000
    scorer_samples, base_samples, hybrid_samples = [], [], []
    for case in cases:
        base = case["base"]
        for elapsed in case["samples"]:
            started = time.perf_counter()
            if case["exact"]:
                hybrid = base
            else:
                query_vector = normalize(model.transform(vectorizer.transform([case["query"]])))
                similarity = (index @ query_vector.T).ravel()
                vector = [ids[int(i)] for i in np.argsort(-similarity, kind="stable")[:10]
                          if similarity[int(i)] > 0]
                blend = {}
                for group, weight in ((base, 1), (vector, 0.9)):
                    for position, item in enumerate(group, start=1):
                        blend[item] = blend.get(item, 0) + weight / (15 + position)
                hybrid = sorted(blend, key=lambda item: (-blend[item], item))
            vector_ms = (time.perf_counter() - started) * 1000
            scorer_samples.append(vector_ms)
            base_samples.append(elapsed)
            hybrid_samples.append(elapsed + vector_ms)
        case["hybrid"] = hybrid
    exact = [case for case in cases if case["exact"]]
    paraphrases = [case for case in cases if not case["exact"]]
    return {
        "documents": len(documents), "cases": len(cases),
        "paraphrases": {"baseline": score(paraphrases, "base"), "hybrid": score(paraphrases, "hybrid")},
        "exact_sql": {"baseline": score(exact, "base"), "hybrid": score(exact, "hybrid")},
        "vector_build_ms": round(build_ms, 2),
        "p95_ms": {key: round(percentile(samples, .95), 2) for key, samples in
                   (("baseline", base_samples), ("hybrid", hybrid_samples), ("vector_extra", scorer_samples))},
        "samples_per_mode": len(base_samples),
        "node_peak_rss_kib": export["node_peak_rss_kib"],
        "vector_process_rss_increase_kib": max(0, processes.memory_info().rss - initial_rss) // 1024,
        "model_network_calls": 0,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("copy_path", type=Path)
    parser.add_argument("cases_path", type=Path)
    args = parser.parse_args()
    script = Path(__file__).with_name("export-local-vector-input.mjs")
    measured = subprocess.run(["node", str(script), str(args.copy_path), str(args.cases_path)],
                              check=True, capture_output=True, encoding="utf-8")
    print(json.dumps(compare(json.loads(measured.stdout)), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
