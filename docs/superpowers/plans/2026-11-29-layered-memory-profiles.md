# 三级画像实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox syntax for tracking.

**Goal:** 使正式项目分析加载个人、空间和项目的全部适用画像，同时保持普通检索和原文归档行为。

**Architecture:** 星域统一校验画像来源和适用范围。网页配置与 MCP 读取使用同一服务。data-agent 在首个已登记任务检索前读取并记录画像快照。

**Tech Stack:** Node.js ESM、星域现有文件存储和原生网页、Python CLI、node:test、pytest。

- [x] 星域服务与接口。先增加范围、全部加载和冲突回归测试，再实现个人及空间选择、项目标记、汇总读取和搜索标记。覆盖路由、原件关联和旧项目标记。
- [x] data-agent 自动加载。正式任务首个已校验的 search 先读 /api/project-contexts/analysis-profile，保存 planning/memory-profile.json，返回 analysis_profile。重用同范围快照，画像失败时继续关键词搜索。
- [x] 网页与 MCP。设置提供三级配置和预览，记忆总览只读区显示画像，命中标注；MCP 按相同 HTTP 读取。同步当前 README、接口、平台编排和证据模板的术语。
- [x] 跑通隔离 API、回归测试、当前 8898 的只读验证以及浏览器实际使用。
