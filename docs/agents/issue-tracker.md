# 工单跟踪：GitHub Issues

需求、规格、缺陷和实现任务均在 `onlyleeCode/ol-tianzige` 的 GitHub Issues 中跟踪。使用 GitHub CLI（`gh`），并显式指定此仓库。

## 常用操作

- 创建：`gh issue create --repo onlyleeCode/ol-tianzige`
- 查看：`gh issue view <编号> --repo onlyleeCode/ol-tianzige`
- 列出：`gh issue list --repo onlyleeCode/ol-tianzige --state open`
- 评论：`gh issue comment <编号> --repo onlyleeCode/ol-tianzige --body "<内容>"`
- 更新标签：`gh issue edit <编号> --repo onlyleeCode/ol-tianzige --add-label "<标签>"`
- 关闭：先说明处理结果，再关闭 issue。

## 关联与阻塞

优先使用 GitHub 原生子 issue 和 issue 依赖记录父子关系与阻塞关系。若当前 CLI 或仓库功能不可用，则在 issue 描述中注明父 issue 或阻塞 issue。

## Pull request

Pull request 不是本仓库的需求收集入口；默认只对 GitHub Issues 做需求分流。
