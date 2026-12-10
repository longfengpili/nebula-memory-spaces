# Wiki 召回回归评估

在执行检索前整理题目和原文依据。每轮问题、授权范围和原文读取预算一致。按轮单独保存执行记录。

```ps1
node evals/wiki-regression.mjs <预标问题.json> <执行记录.jsonl>
```

题库输入是包含 `cases` 的 JSON 对象。可在顶层或单题标注 `scope`。已知原文的题配置 `kind=positive`、`source_id` 和 `expected_quotes`。`expected_quotes` 的每项包含非空段落序号 `paragraph` 和原句 `quote`。缺依据题使用 `kind=negative`。`expected_terms` 记录可以接受的缺口表述，`forbidden_terms` 可以登记已知的无依据断言。两类都填写唯一 `id` 和原始 `question`。

执行记录每行保存 `id`、`query`、`scope` 和星域返回的 `evidence`。每份文件只保存同一轮的一次结果。`evidence.trace` 有读取明细、模型尝试次数和证据处理耗时。旧记录可提供 `calls` 或 `seconds`。提供了独立读取记录 `accesses` 时会核对两者是否一致。

报告分别计算已知原文的首篇命中、三篇内命中和完整引文覆盖，以及缺依据题是否说明缺口。结果失败时返回非零退出码。费用统计包含现有记录的读篇数、模型尝试次数和平均耗时，未测量的费用单独计数。样例运行的出处、业务材料和原文段落留在受授权的本地题库。
